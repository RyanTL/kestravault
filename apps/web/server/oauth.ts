import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { db } from "./db.ts";
import type { User } from "./auth.ts";

// ── OAuth 2.1 for MCP connectors ─────────────────────────────────────────────
// claude.ai and ChatGPT connect to MCP servers with OAuth (the MCP
// authorization spec): they discover this server from its metadata, register
// themselves (RFC 7591 dynamic registration), send the person here to sign in
// and approve, then trade the code (with PKCE) for tokens. A grant is one
// person's approval of one app; revoking it ends all of that app's tokens.

const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const CODE_TTL_MS = 5 * 60 * 1000;
const MAX_CLIENTS = 200;

export const SCOPE = "workspace";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const secret = (prefix: string) => prefix + randomBytes(32).toString("base64url");

export class OAuthError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

// ── Clients ──────────────────────────────────────────────────────────────────

export interface OAuthClient {
  id: string;
  name: string;
  redirectUris: string[];
  authMethod: "none" | "client_secret_post" | "client_secret_basic";
}

const AUTH_METHODS = ["none", "client_secret_post", "client_secret_basic"] as const;

/** https anywhere, or http only back to this machine (local apps). */
function validRedirect(uri: unknown): uri is string {
  if (typeof uri !== "string" || uri.length > 2000) return false;
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

/** RFC 7591 dynamic client registration. */
export function registerClient(meta: Record<string, unknown>): Record<string, unknown> {
  const uris = meta.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every(validRedirect))
    throw new OAuthError("invalid_redirect_uri", "redirect_uris must be https URLs (or http on localhost)");
  const method = (meta.token_endpoint_auth_method ?? "client_secret_basic") as OAuthClient["authMethod"];
  if (!AUTH_METHODS.includes(method)) throw new OAuthError("invalid_client_metadata", "unsupported token_endpoint_auth_method");
  const grantTypes = (meta.grant_types as unknown[] | undefined) ?? ["authorization_code"];
  if (!Array.isArray(grantTypes) || grantTypes.some((g) => g !== "authorization_code" && g !== "refresh_token"))
    throw new OAuthError("invalid_client_metadata", "only authorization_code and refresh_token are supported");

  // Registration is open (that's how connectors work), so keep the table from
  // growing without bound: drop the oldest clients nobody ever approved.
  const count = (db.prepare("SELECT COUNT(*) AS n FROM oauth_clients").get() as { n: number }).n;
  if (count >= MAX_CLIENTS)
    db.prepare(
      `DELETE FROM oauth_clients WHERE id IN (SELECT id FROM oauth_clients c WHERE NOT EXISTS
       (SELECT 1 FROM oauth_grants g WHERE g.client_id = c.id) ORDER BY created_at LIMIT ?)`,
    ).run(count - MAX_CLIENTS + 1);

  const id = randomUUID();
  const clientSecret = method === "none" ? undefined : secret("kv_cs_");
  const name = typeof meta.client_name === "string" && meta.client_name.trim() ? meta.client_name.trim().slice(0, 100) : "An app";
  const now = Date.now();
  db.prepare(
    "INSERT INTO oauth_clients (id, name, redirect_uris, auth_method, secret_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(id, name, JSON.stringify(uris), method, clientSecret ? hash(clientSecret) : null, now);
  return {
    client_id: id,
    ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
    client_id_issued_at: Math.floor(now / 1000),
    client_name: name,
    redirect_uris: uris,
    token_endpoint_auth_method: method,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    scope: SCOPE,
  };
}

export function getClient(id: unknown): OAuthClient | undefined {
  if (typeof id !== "string") return undefined;
  const row = db.prepare("SELECT id, name, redirect_uris, auth_method FROM oauth_clients WHERE id = ?").get(id) as
    | { id: string; name: string; redirect_uris: string; auth_method: OAuthClient["authMethod"] }
    | undefined;
  return row && { id: row.id, name: row.name, redirectUris: JSON.parse(row.redirect_uris) as string[], authMethod: row.auth_method };
}

/** Check a client's credentials at the token endpoint. */
export function authenticateClient(clientId: unknown, clientSecret: unknown): OAuthClient {
  const client = getClient(clientId);
  if (!client) throw new OAuthError("invalid_client", "unknown client", 401);
  if (client.authMethod === "none") return client;
  const row = db.prepare("SELECT secret_hash FROM oauth_clients WHERE id = ?").get(client.id) as { secret_hash: string };
  const given = typeof clientSecret === "string" ? Buffer.from(hash(clientSecret)) : Buffer.alloc(0);
  const want = Buffer.from(row.secret_hash);
  if (given.length !== want.length || !timingSafeEqual(given, want)) throw new OAuthError("invalid_client", "bad client secret", 401);
  return client;
}

// ── Authorization requests ───────────────────────────────────────────────────

export interface AuthorizeRequest {
  client: OAuthClient;
  redirectUri: string;
  state: string | undefined;
  codeChallenge: string;
}

/**
 * Validate /authorize parameters. Problems with the client or redirect URI
 * can't be sent back to the app (we can't trust where it would go), so they
 * throw `redirect: false`; everything else is reported to the redirect URI.
 */
export function parseAuthorizeRequest(q: Record<string, string | undefined>): AuthorizeRequest {
  const client = getClient(q.client_id);
  if (!client) throw Object.assign(new OAuthError("invalid_client", "This app isn't registered with this server."), { redirect: false });
  const redirectUri = q.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
  if (!redirectUri || !client.redirectUris.includes(redirectUri))
    throw Object.assign(new OAuthError("invalid_request", "The app sent a return address it didn't register."), { redirect: false });
  const fail = (code: string, message: string) => Object.assign(new OAuthError(code, message), { redirectUri, state: q.state });
  if (q.response_type !== "code") throw fail("unsupported_response_type", "response_type must be code");
  if (!q.code_challenge || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge) || (q.code_challenge_method ?? "plain") !== "S256")
    throw fail("invalid_request", "PKCE with S256 is required");
  if (q.resource !== undefined && !isOurResource(q.resource)) throw fail("invalid_target", "unknown resource");
  return { client, redirectUri, state: q.state, codeChallenge: q.code_challenge };
}

/** This server has one protected resource: its MCP endpoint. */
function isOurResource(resource: string): boolean {
  try {
    return new URL(resource).pathname.replace(/\/$/, "") === "/mcp";
  } catch {
    return false;
  }
}

export function redirectWith(redirectUri: string, params: Record<string, string | undefined>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
  return u.toString();
}

/** The person approved: record the grant and mint a one-time code. */
export function approve(req: AuthorizeRequest, userId: string): string {
  const existing = db.prepare("SELECT id FROM oauth_grants WHERE client_id = ? AND user_id = ?").get(req.client.id, userId) as
    | { id: string }
    | undefined;
  const grantId = existing?.id ?? randomUUID();
  if (!existing)
    db.prepare("INSERT INTO oauth_grants (id, client_id, user_id, created_at) VALUES (?, ?, ?, ?)").run(
      grantId,
      req.client.id,
      userId,
      Date.now(),
    );
  const code = secret("kv_code_");
  db.prepare(
    "INSERT INTO oauth_codes (code_hash, grant_id, redirect_uri, code_challenge, expires_at) VALUES (?, ?, ?, ?, ?)",
  ).run(hash(code), grantId, req.redirectUri, req.codeChallenge, Date.now() + CODE_TTL_MS);
  return code;
}

// ── Tokens ───────────────────────────────────────────────────────────────────

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

function issueTokens(grantId: string): TokenResponse {
  const now = Date.now();
  const access = secret("kv_at_");
  const refresh = secret("kv_rt_");
  const insert = db.prepare("INSERT INTO oauth_tokens (token_hash, grant_id, kind, expires_at) VALUES (?, ?, ?, ?)");
  insert.run(hash(access), grantId, "access", now + ACCESS_TTL_MS);
  insert.run(hash(refresh), grantId, "refresh", now + REFRESH_TTL_MS);
  db.prepare("DELETE FROM oauth_tokens WHERE expires_at < ?").run(now);
  db.prepare("DELETE FROM oauth_codes WHERE expires_at < ?").run(now);
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: SCOPE };
}

export function exchangeCode(client: OAuthClient, p: Record<string, string | undefined>): TokenResponse {
  const row = p.code
    ? (db
        .prepare(
          `SELECT c.code_hash, c.grant_id, c.redirect_uri, c.code_challenge, c.expires_at, g.client_id
           FROM oauth_codes c JOIN oauth_grants g ON g.id = c.grant_id WHERE c.code_hash = ?`,
        )
        .get(hash(p.code)) as
        | { code_hash: string; grant_id: string; redirect_uri: string; code_challenge: string; expires_at: number; client_id: string }
        | undefined)
    : undefined;
  // Codes work once, whatever happens next.
  if (row) db.prepare("DELETE FROM oauth_codes WHERE code_hash = ?").run(row.code_hash);
  if (!row || row.expires_at < Date.now() || row.client_id !== client.id)
    throw new OAuthError("invalid_grant", "the code is invalid or expired");
  if (p.redirect_uri !== undefined && p.redirect_uri !== row.redirect_uri)
    throw new OAuthError("invalid_grant", "redirect_uri doesn't match");
  const verifier = p.code_verifier ?? "";
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || createHash("sha256").update(verifier).digest("base64url") !== row.code_challenge)
    throw new OAuthError("invalid_grant", "PKCE verification failed");
  if (p.resource !== undefined && !isOurResource(p.resource)) throw new OAuthError("invalid_target", "unknown resource");
  return issueTokens(row.grant_id);
}

/** Trade a refresh token for new tokens; the old refresh token stops working. */
export function refreshTokens(client: OAuthClient, refreshToken: string | undefined): TokenResponse {
  const row = refreshToken
    ? (db
        .prepare(
          `SELECT t.token_hash, t.grant_id, t.expires_at, g.client_id FROM oauth_tokens t
           JOIN oauth_grants g ON g.id = t.grant_id WHERE t.token_hash = ? AND t.kind = 'refresh'`,
        )
        .get(hash(refreshToken)) as { token_hash: string; grant_id: string; expires_at: number; client_id: string } | undefined)
    : undefined;
  if (!row || row.expires_at < Date.now() || row.client_id !== client.id)
    throw new OAuthError("invalid_grant", "the refresh token is invalid or expired");
  db.prepare("DELETE FROM oauth_tokens WHERE token_hash = ?").run(row.token_hash);
  return issueTokens(row.grant_id);
}

/** RFC 7009: revoking either token ends the whole grant's tokens. */
export function revokeToken(client: OAuthClient, token: string | undefined): void {
  if (!token) return;
  const row = db
    .prepare("SELECT t.grant_id, g.client_id FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id WHERE t.token_hash = ?")
    .get(hash(token)) as { grant_id: string; client_id: string } | undefined;
  if (row && row.client_id === client.id) db.prepare("DELETE FROM oauth_tokens WHERE grant_id = ?").run(row.grant_id);
}

/** The name of the connected app an access token belongs to ("Claude", "ChatGPT"). */
export function accessTokenApp(token: string | undefined): string | undefined {
  if (!token?.startsWith("kv_at_")) return undefined;
  const row = db
    .prepare(
      `SELECT c.name FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id JOIN oauth_clients c ON c.id = g.client_id
       WHERE t.token_hash = ? AND t.kind = 'access'`,
    )
    .get(hash(token)) as { name: string } | undefined;
  return row?.name;
}

export function userForAccessToken(token: string | undefined): User | undefined {
  if (!token?.startsWith("kv_at_")) return undefined;
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.color, u.role, t.grant_id, t.expires_at FROM oauth_tokens t
       JOIN oauth_grants g ON g.id = t.grant_id JOIN users u ON u.id = g.user_id
       WHERE t.token_hash = ? AND t.kind = 'access'`,
    )
    .get(hash(token)) as (User & { grant_id: string; expires_at: number }) | undefined;
  if (!row || row.expires_at < Date.now()) return undefined;
  db.prepare("UPDATE oauth_grants SET last_used_at = ? WHERE id = ?").run(Date.now(), row.grant_id);
  const { grant_id: _g, expires_at: _e, ...user } = row;
  return user;
}

// ── Connected apps (Settings) ────────────────────────────────────────────────

export interface GrantDto {
  id: string;
  name: string;
  /** Where the app returns after sign-in, so people can tell apps apart. */
  site: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export function listGrants(userId: string): GrantDto[] {
  const rows = db
    .prepare(
      `SELECT g.id, c.name, c.redirect_uris, g.created_at, g.last_used_at FROM oauth_grants g
       JOIN oauth_clients c ON c.id = g.client_id WHERE g.user_id = ? ORDER BY g.created_at DESC`,
    )
    .all(userId) as { id: string; name: string; redirect_uris: string; created_at: number; last_used_at: number | null }[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    site: redirectSite((JSON.parse(r.redirect_uris) as string[])[0] ?? ""),
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
  }));
}

export function revokeGrant(userId: string, id: string): boolean {
  return db.prepare("DELETE FROM oauth_grants WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
}

export function redirectSite(uri: string): string {
  try {
    return new URL(uri).host;
  } catch {
    return uri;
  }
}

// ── Sign-in attempts ─────────────────────────────────────────────────────────
// The consent page's password form is reachable from the internet, so failed
// attempts are rate limited per address and overall.

const failures = new Map<string, number[]>();
const WINDOW_MS = 15 * 60 * 1000;
const PER_IP = 5;
const OVERALL = 30;

function recent(key: string): number[] {
  const cutoff = Date.now() - WINDOW_MS;
  const list = (failures.get(key) ?? []).filter((t) => t > cutoff);
  failures.set(key, list);
  return list;
}

export function loginBlocked(ip: string): boolean {
  return recent(ip).length >= PER_IP || recent("*").length >= OVERALL;
}

export function recordLoginFailure(ip: string): void {
  recent(ip).push(Date.now());
  recent("*").push(Date.now());
}

export function resetLoginLimits(): void {
  failures.clear();
}
