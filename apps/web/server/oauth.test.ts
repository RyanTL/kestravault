import { createHash, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { getCookie, setCookie } from "hono/cookie";
import { SESSION_COOKIE, createSession, createUser, userForSession } from "./auth.ts";
import { listGrants, resetLoginLimits, revokeGrant, userForAccessToken } from "./oauth.ts";
import { oauthRoutes } from "./oauth-http.ts";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const email = `oa${stamp}@t.local`;
const user = createUser({ email, name: "Owner", password: "password1", role: "owner" });

const ISSUER = "https://kv.test:8443";
const app = oauthRoutes({
  issuer: () => ISSUER,
  currentUser: (c) => userForSession(getCookie(c, SESSION_COOKIE)),
  startSession: (c, u) => setCookie(c, SESSION_COOKIE, createSession(u.id).token, { path: "/" }),
});
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

const form = (body: Record<string, string>, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
  body: new URLSearchParams(body).toString(),
});

async function register(extra: Record<string, unknown> = {}) {
  const res = await app.request("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", ...extra }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { client_id: string; client_secret?: string };
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

const authorizeUrl = (clientId: string, challenge: string, extra: Record<string, string> = {}) =>
  `/oauth/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st4te",
    resource: `${ISSUER}/mcp`,
    ...extra,
  })}`;

const rid = (html: string) => /name="rid" value="([^"]+)"/.exec(html)![1]!;

/** Sign in and allow; returns the redirect back to the app. */
async function authorize(clientId: string, challenge: string): Promise<URL> {
  const start = await app.request(authorizeUrl(clientId, challenge));
  const id = rid(await start.text());
  const signedIn = await app.request("/oauth/authorize", form({ rid: id, action: "login", email, password: "password1" }));
  expect(signedIn.status).toBe(200);
  expect(await signedIn.text()).toContain("Connect Claude to Kestra?");
  const cookie = signedIn.headers.get("set-cookie")!.split(";")[0]!;
  const allowed = await app.request("/oauth/authorize", form({ rid: id, action: "allow" }, { cookie }));
  expect(allowed.status).toBe(302);
  return new URL(allowed.headers.get("location")!);
}

async function token(body: Record<string, string>, headers: Record<string, string> = {}) {
  const res = await app.request("/oauth/token", form(body, headers));
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}

beforeEach(resetLoginLimits);

describe("discovery", () => {
  it("serves resource and authorization server metadata", async () => {
    const resource = await (await app.request("/.well-known/oauth-protected-resource/mcp")).json();
    expect(resource).toMatchObject({ resource: `${ISSUER}/mcp`, authorization_servers: [ISSUER] });
    const res = await app.request("/.well-known/oauth-authorization-server");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.json()).toMatchObject({
      issuer: ISSUER,
      registration_endpoint: `${ISSUER}/oauth/register`,
      code_challenge_methods_supported: ["S256"],
    });
  });

  it("rejects registrations with unsafe redirect URIs", async () => {
    for (const uris of [[], ["http://evil.example/cb"], ["javascript:alert(1)"], ["https://a.example/cb#frag"]]) {
      const res = await app.request("/oauth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: uris }),
      });
      expect(res.status).toBe(400);
    }
  });
});

describe("authorization code flow", () => {
  it("signs in, approves, and trades the code for tokens that rotate", async () => {
    const { client_id } = await register();
    const { verifier, challenge } = pkce();
    const back = await authorize(client_id, challenge);
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("st4te");
    expect(back.searchParams.get("iss")).toBe(ISSUER);
    const code = back.searchParams.get("code")!;

    const bad = await token({ grant_type: "authorization_code", client_id, code, code_verifier: pkce().verifier });
    expect(bad.body.error).toBe("invalid_grant");
    // That failed attempt used up the code too.
    const reused = await token({ grant_type: "authorization_code", client_id, code, code_verifier: verifier });
    expect(reused.body.error).toBe("invalid_grant");

    const fresh = pkce();
    const code2 = (await authorize(client_id, fresh.challenge)).searchParams.get("code")!;
    const issued = await token({
      grant_type: "authorization_code",
      client_id,
      code: code2,
      code_verifier: fresh.verifier,
      redirect_uri: REDIRECT,
      resource: `${ISSUER}/mcp`,
    });
    expect(issued.status).toBe(200);
    expect(issued.body).toMatchObject({ token_type: "Bearer", expires_in: 3600 });
    expect(userForAccessToken(issued.body.access_token)?.id).toBe(user.id);

    const refreshed = await token({ grant_type: "refresh_token", client_id, refresh_token: issued.body.refresh_token! });
    expect(refreshed.status).toBe(200);
    expect(userForAccessToken(refreshed.body.access_token)?.id).toBe(user.id);
    const replay = await token({ grant_type: "refresh_token", client_id, refresh_token: issued.body.refresh_token! });
    expect(replay.body.error).toBe("invalid_grant");

    // Disconnecting the app in Settings ends its tokens.
    const grant = listGrants(user.id).find((g) => g.site === "claude.ai")!;
    expect(grant.name).toBe("Claude");
    expect(revokeGrant(user.id, grant.id)).toBe(true);
    expect(userForAccessToken(refreshed.body.access_token)).toBeUndefined();
  });

  it("returns access_denied when the person cancels", async () => {
    const { client_id } = await register();
    const start = await app.request(authorizeUrl(client_id, pkce().challenge));
    const id = rid(await start.text());
    const signedIn = await app.request("/oauth/authorize", form({ rid: id, action: "login", email, password: "password1" }));
    const cookie = signedIn.headers.get("set-cookie")!.split(";")[0]!;
    const denied = await app.request("/oauth/authorize", form({ rid: id, action: "deny" }, { cookie }));
    expect(new URL(denied.headers.get("location")!).searchParams.get("error")).toBe("access_denied");
  });

  it("won't approve without the signed-in person who saw the consent screen", async () => {
    const { client_id } = await register();
    const start = await app.request(authorizeUrl(client_id, pkce().challenge));
    const res = await app.request("/oauth/authorize", form({ rid: rid(await start.text()), action: "allow" }));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Sign in to connect Claude");
  });

  it("shows an error page instead of redirecting to an unregistered address", async () => {
    const { client_id } = await register();
    const res = await app.request(authorizeUrl(client_id, pkce().challenge, { redirect_uri: "https://evil.example/cb" }));
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  it("requires PKCE, reported back to the app", async () => {
    const { client_id } = await register();
    const res = await app.request(authorizeUrl(client_id, pkce().challenge, { code_challenge_method: "plain" }));
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
  });

  it("rate limits failed sign-ins", async () => {
    const { client_id } = await register();
    const start = await app.request(authorizeUrl(client_id, pkce().challenge));
    const id = rid(await start.text());
    const attempt = (password: string) =>
      app.request("/oauth/authorize", form({ rid: id, action: "login", email, password }, { "x-forwarded-for": "203.0.113.9" }));
    for (let i = 0; i < 5; i++) expect((await attempt("wrong")).status).toBe(401);
    expect((await attempt("password1")).status).toBe(429);
  });

  it("authenticates confidential clients", async () => {
    const { client_id, client_secret } = await register({ token_endpoint_auth_method: "client_secret_basic" });
    expect(client_secret).toMatch(/^kv_cs_/);
    const { verifier, challenge } = pkce();
    const code = (await authorize(client_id, challenge)).searchParams.get("code")!;
    const basic = (secret: string) => ({ authorization: `Basic ${Buffer.from(`${client_id}:${secret}`).toString("base64")}` });
    expect((await token({ grant_type: "authorization_code", code, code_verifier: verifier }, basic("nope"))).status).toBe(401);
    const code2 = (await authorize(client_id, challenge)).searchParams.get("code")!;
    const ok = await token({ grant_type: "authorization_code", code: code2, code_verifier: verifier }, basic(client_secret!));
    expect(ok.status).toBe(200);
  });
});
