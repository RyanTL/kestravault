import { randomBytes } from "node:crypto";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { findUserByEmail, verifyPassword, type User } from "./auth.ts";
import {
  OAuthError,
  SCOPE,
  approve,
  authenticateClient,
  exchangeCode,
  loginBlocked,
  parseAuthorizeRequest,
  recordLoginFailure,
  redirectSite,
  redirectWith,
  refreshTokens,
  registerClient,
  revokeToken,
  type AuthorizeRequest,
} from "./oauth.ts";

// ── OAuth endpoints + discovery ──────────────────────────────────────────────
// Served at the root (/.well-known/…, /oauth/…), next to /mcp, so that one
// public address carries everything a connector needs.

export interface OAuthDeps {
  /** The public base URL of this server (KV_PUBLIC_URL, else the request's). */
  issuer: (c: Context) => string;
  /** The person signed in to the app in this browser, if any. */
  currentUser: (c: Context) => User | undefined;
  startSession: (c: Context, user: User) => void;
}

// Sign-in + consent happen across two requests; the request waits here.
interface Pending {
  req: AuthorizeRequest;
  /** Set once the consent screen was shown to this person. */
  userId?: string;
  expires: number;
}
const pending = new Map<string, Pending>();
const PENDING_TTL_MS = 10 * 60 * 1000;

function remember(req: AuthorizeRequest): string {
  const now = Date.now();
  for (const [id, p] of pending) if (p.expires < now) pending.delete(id);
  const id = randomBytes(24).toString("base64url");
  pending.set(id, { req, expires: now + PENDING_TTL_MS });
  return id;
}

const clientIp = (c: Context) => c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "local";

async function params(c: Context): Promise<Record<string, string | undefined>> {
  const type = c.req.header("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(body).map(([k, v]) => [k, typeof v === "string" ? v : undefined]));
  }
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  return Object.fromEntries(Object.entries(form).map(([k, v]) => [k, typeof v === "string" ? v : undefined]));
}

/** Client credentials from HTTP Basic or the form body. */
function clientCredentials(c: Context, p: Record<string, string | undefined>): { id?: string; secret?: string } {
  const basic = /^Basic\s+(.+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
  if (basic) {
    const [id, secret] = Buffer.from(basic, "base64").toString().split(":").map((s) => decodeURIComponent(s ?? ""));
    return { id, secret };
  }
  return { id: p.client_id, secret: p.client_secret };
}

const oauthError = (c: Context, err: unknown) => {
  if (err instanceof OAuthError)
    return c.json({ error: err.code, error_description: err.message }, err.status as 400 | 401, { "Cache-Control": "no-store" });
  throw err;
};

export function oauthRoutes(deps: OAuthDeps): Hono {
  const app = new Hono();
  // Discovery, registration and tokens are called from apps' servers and
  // sometimes from browsers (MCP inspectors), so they allow any origin.
  const open = cors({ origin: "*", allowHeaders: ["Authorization", "Content-Type", "MCP-Protocol-Version"], maxAge: 86400 });
  app.use("/.well-known/*", open);
  app.use("/oauth/register", open);
  app.use("/oauth/token", open);
  app.use("/oauth/revoke", open);

  const resourceMetadata = (c: Context) =>
    c.json({
      resource: `${deps.issuer(c)}/mcp`,
      authorization_servers: [deps.issuer(c)],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ["header"],
      resource_name: "Kestra",
    });
  app.get("/.well-known/oauth-protected-resource", resourceMetadata);
  app.get("/.well-known/oauth-protected-resource/mcp", resourceMetadata);

  const serverMetadata = (c: Context) => {
    const base = deps.issuer(c);
    return c.json({
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      revocation_endpoint: `${base}/oauth/revoke`,
      scopes_supported: [SCOPE],
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
    });
  };
  app.get("/.well-known/oauth-authorization-server", serverMetadata);
  app.get("/.well-known/openid-configuration", serverMetadata);

  app.post("/oauth/register", async (c) => {
    try {
      const meta = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      if (!meta || typeof meta !== "object") throw new OAuthError("invalid_client_metadata", "expected a JSON body");
      return c.json(registerClient(meta), 201, { "Cache-Control": "no-store" });
    } catch (err) {
      return oauthError(c, err);
    }
  });

  app.post("/oauth/token", async (c) => {
    try {
      const p = await params(c);
      const creds = clientCredentials(c, p);
      const client = authenticateClient(creds.id, creds.secret);
      const tokens =
        p.grant_type === "authorization_code"
          ? exchangeCode(client, p)
          : p.grant_type === "refresh_token"
            ? refreshTokens(client, p.refresh_token)
            : (() => {
                throw new OAuthError("unsupported_grant_type", "use authorization_code or refresh_token");
              })();
      return c.json(tokens, 200, { "Cache-Control": "no-store", Pragma: "no-cache" });
    } catch (err) {
      return oauthError(c, err);
    }
  });

  app.post("/oauth/revoke", async (c) => {
    try {
      const p = await params(c);
      const creds = clientCredentials(c, p);
      revokeToken(authenticateClient(creds.id, creds.secret), p.token);
      return c.body(null, 200);
    } catch (err) {
      return oauthError(c, err);
    }
  });

  // ── The page people see ──

  app.get("/oauth/authorize", (c) => {
    let req: AuthorizeRequest;
    try {
      req = parseAuthorizeRequest(c.req.query());
    } catch (err) {
      const e = err as OAuthError & { redirect?: false; redirectUri?: string; state?: string };
      if (!(err instanceof OAuthError)) throw err;
      if (e.redirect === false || !e.redirectUri) return page(c, { title: "Can't connect this app", message: e.message }, 400);
      return c.redirect(redirectWith(e.redirectUri, { error: e.code, error_description: e.message, state: e.state, iss: deps.issuer(c) }));
    }
    const rid = remember(req);
    const user = deps.currentUser(c);
    return user ? consent(c, rid, user) : login(c, rid);
  });

  app.post("/oauth/authorize", async (c) => {
    const p = await params(c);
    const entry = p.rid ? pending.get(p.rid) : undefined;
    if (!entry || entry.expires < Date.now())
      return page(c, { title: "This sign-in expired", message: "Go back to the app and connect again." }, 400);

    if (p.action === "login") {
      const ip = clientIp(c);
      if (loginBlocked(ip)) return login(c, p.rid!, "Too many tries. Wait 15 minutes and try again.", 429);
      const found = p.email ? findUserByEmail(p.email) : undefined;
      if (!found || !verifyPassword(p.password ?? "", found.password_hash)) {
        recordLoginFailure(ip);
        return login(c, p.rid!, "That email and password don't match.", 401);
      }
      const { password_hash: _h, ...user } = found;
      deps.startSession(c, user);
      return consent(c, p.rid!, user);
    }

    // Allow / Cancel: only from the person the consent screen was shown to.
    const user = deps.currentUser(c);
    if (!user || user.id !== entry.userId) return login(c, p.rid!);
    pending.delete(p.rid!);
    const { req } = entry;
    const iss = deps.issuer(c);
    if (p.action !== "allow")
      return c.redirect(redirectWith(req.redirectUri, { error: "access_denied", state: req.state, iss }));
    return c.redirect(redirectWith(req.redirectUri, { code: approve(req, user.id), state: req.state, iss }));
  });

  function login(c: Context, rid: string, error?: string, status: 200 | 401 | 429 = 200) {
    const req = pending.get(rid)!.req;
    return page(
      c,
      {
        title: `Sign in to connect ${req.client.name}`,
        message: "Use your Kestra account.",
        error,
        form: `<input type="hidden" name="rid" value="${esc(rid)}">
          <input type="hidden" name="action" value="login">
          <label>Email<input name="email" type="email" autocomplete="username" required autofocus></label>
          <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
          <button class="primary" type="submit">Continue</button>`,
      },
      status,
    );
  }

  function consent(c: Context, rid: string, user: User) {
    const entry = pending.get(rid)!;
    entry.userId = user.id;
    const site = redirectSite(entry.req.redirectUri);
    return page(c, {
      title: `Connect ${entry.req.client.name} to Kestra?`,
      message: `It will be able to read, create and change the pages and databases you can see, as <strong>${esc(user.name)}</strong> (${esc(user.email)}). You can disconnect it any time in Settings → AI → MCP server.`,
      note: `After you choose, you'll go back to <strong>${esc(site)}</strong>. Only allow it if that's the app you're connecting.`,
      form: `<input type="hidden" name="rid" value="${esc(rid)}">
        <button class="primary" type="submit" name="action" value="allow">Allow</button>
        <button type="submit" name="action" value="deny">Cancel</button>`,
    });
  }

  return app;
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

/** A small self-contained page (no app bundle: this is served publicly). */
function page(
  c: Context,
  v: { title: string; message: string; note?: string; error?: string; form?: string },
  status: 200 | 400 | 401 | 429 = 200,
) {
  c.header("X-Frame-Options", "DENY");
  c.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https: http:; frame-ancestors 'none'");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Cache-Control", "no-store");
  return c.html(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(v.title)} · Kestra</title>
<style>
:root{--bg:#fff;--fg:#1f1f1f;--dim:#6b6b6b;--line:#e6e6e6;--accent:#2383e2;--bad:#d44c47;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#191919;--fg:#ececec;--dim:#9b9b9b;--line:#2f2f2f;--bad:#ff7369}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;padding:16px}
main{width:100%;max-width:380px}h1{font-size:20px;margin:16px 0 8px}p{margin:0 0 12px;color:var(--dim)}p strong{color:var(--fg)}
.logo{width:32px;height:32px;border-radius:8px;background:var(--fg);color:var(--bg);display:grid;place-items:center;font-weight:700}
form{display:flex;flex-direction:column;gap:10px;margin-top:16px}label{display:flex;flex-direction:column;gap:4px;font-size:13px;color:var(--dim)}
input{font:inherit;padding:9px 10px;border:1px solid var(--line);border-radius:8px;background:transparent;color:var(--fg)}
button{font:inherit;padding:9px 12px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--fg);cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}.error{color:var(--bad)}.note{font-size:13px}
</style></head><body><main><div class="logo">K</div><h1>${esc(v.title)}</h1><p>${v.message}</p>
${v.note ? `<p class="note">${v.note}</p>` : ""}${v.error ? `<p class="error">${esc(v.error)}</p>` : ""}
${v.form ? `<form method="post" action="/oauth/authorize">${v.form}</form>` : ""}</main></body></html>`,
    status,
  );
}
