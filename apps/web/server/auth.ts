import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { db } from "./db.ts";

// ── Accounts & sessions ──────────────────────────────────────────────────────
// A self-hosted server is one workspace. The first person to open it creates
// the owner account; everyone else joins through an invite link the owner
// mints (open sign-up stays off so a server on the internet isn't a free-for-all).

export interface User {
  id: string;
  email: string;
  name: string;
  color: string;
  role: "owner" | "member";
}

export const SESSION_COOKIE = "kv_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// Cursor colours for collaborators — readable on both light and dark themes.
const COLORS = ["#e16259", "#d9730d", "#cb912f", "#448361", "#337ea9", "#9065b0", "#c14c8a", "#4d9e9e"];

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return timingSafeEqual(expected, actual);
}

export function userCount(): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
}

export function createUser(input: {
  email: string;
  name: string;
  password: string;
  role: User["role"];
}): User {
  const id = randomUUID();
  const color = COLORS[userCount() % COLORS.length] ?? COLORS[0]!;
  db.prepare(
    "INSERT INTO users (id, email, name, password_hash, color, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(id, input.email.trim(), input.name.trim(), hashPassword(input.password), color, input.role, Date.now());
  return { id, email: input.email.trim(), name: input.name.trim(), color, role: input.role };
}

export function findUserByEmail(email: string): (User & { password_hash: string }) | undefined {
  return db
    .prepare("SELECT id, email, name, color, role, password_hash FROM users WHERE email = ?")
    .get(email.trim()) as (User & { password_hash: string }) | undefined;
}

export function listUsers(): User[] {
  return db.prepare("SELECT id, email, name, color, role FROM users ORDER BY created_at").all() as unknown as User[];
}

export function createSession(userId: string): { token: string; expiresAt: number } {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + SESSION_TTL_MS;
  db.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)").run(token, userId, expiresAt);
  return { token, expiresAt };
}

export function deleteSession(token: string): void {
  db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
}

/** Look up the session's user, renewing the session when less than half its TTL remains. */
export function sessionUser(token: string | undefined): { user: User; renewedExpiresAt?: number } | undefined {
  if (!token) return undefined;
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.color, u.role, s.expires_at FROM sessions s
       JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
    )
    .get(token) as (User & { expires_at: number }) | undefined;
  if (!row) return undefined;
  const now = Date.now();
  if (row.expires_at < now) {
    deleteSession(token);
    return undefined;
  }
  const { expires_at, ...user } = row;
  if (expires_at - now < SESSION_TTL_MS / 2) {
    const renewedExpiresAt = now + SESSION_TTL_MS;
    db.prepare("UPDATE sessions SET expires_at = ? WHERE token = ?").run(renewedExpiresAt, token);
    return { user, renewedExpiresAt };
  }
  return { user };
}

export function userForSession(token: string | undefined): User | undefined {
  return sessionUser(token)?.user;
}

/** Pull one cookie out of a raw Cookie header (used by the WebSocket upgrade). */
export function readCookie(header: string | null | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

export function createInvite(createdBy: string): { token: string; expiresAt: number } {
  const token = randomBytes(18).toString("base64url");
  const expiresAt = Date.now() + INVITE_TTL_MS;
  db.prepare("INSERT INTO invites (token, created_by, created_at, expires_at) VALUES (?, ?, ?, ?)").run(
    token,
    createdBy,
    Date.now(),
    expiresAt,
  );
  return { token, expiresAt };
}

export function inviteIsValid(token: string): boolean {
  const row = db.prepare("SELECT expires_at, used_by FROM invites WHERE token = ?").get(token) as
    | { expires_at: number; used_by: string | null }
    | undefined;
  return !!row && !row.used_by && row.expires_at > Date.now();
}

export function consumeInvite(token: string, userId: string): void {
  db.prepare("UPDATE invites SET used_by = ? WHERE token = ?").run(userId, token);
}

// ── Passwords: reset links and changing your own ─────────────────────────────
// A self-hosted server usually has no email, so a reset works like an invite:
// the owner makes a one-time link for a member (Settings → Members) and sends
// it however they like. A locked-out owner gets one from the server itself
// (`./kv reset-password <email>`). Only a hash of the token is stored; a link
// works once, expires in a day, and replaces any earlier link for that person.
// Setting the new password signs that person out everywhere else.

const RESET_TTL_MS = 24 * 60 * 60 * 1000;
export const MIN_PASSWORD_LENGTH = 8;

export function createPasswordReset(userId: string, createdBy: string | null): { token: string; expiresAt: number } {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  const expiresAt = now + RESET_TTL_MS;
  db.prepare("DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL").run(userId);
  db.prepare(
    "INSERT INTO password_resets (token_hash, user_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
  ).run(hashToken(token), userId, createdBy, now, expiresAt);
  return { token, expiresAt };
}

/** Who a reset link is for, while it still works. */
export function passwordResetUser(token: string | undefined): User | undefined {
  if (!token) return undefined;
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.color, u.role FROM password_resets r
       JOIN users u ON u.id = r.user_id
       WHERE r.token_hash = ? AND r.used_at IS NULL AND r.expires_at > ?`,
    )
    .get(hashToken(token), Date.now()) as User | undefined;
  return row ? { ...row } : undefined;
}

/** Use a reset link: set the password, spend the link, end every session. */
export function resetPassword(token: string, password: string): User | undefined {
  db.exec("BEGIN IMMEDIATE");
  try {
    const user = passwordResetUser(token);
    if (!user) {
      db.exec("ROLLBACK");
      return undefined;
    }
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(password), user.id);
    db.prepare("UPDATE password_resets SET used_at = ? WHERE token_hash = ?").run(Date.now(), hashToken(token));
    db.prepare("DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL").run(user.id);
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
    db.exec("COMMIT");
    return user;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** Change your own password. Other devices are signed out; `keepSession` (this one) stays. */
export function changePassword(userId: string, current: string, next: string, keepSession?: string): boolean {
  const row = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(userId) as
    | { password_hash: string }
    | undefined;
  if (!row || !verifyPassword(current, row.password_hash)) return false;
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(next), userId);
  db.prepare("DELETE FROM sessions WHERE user_id = ? AND token != ?").run(userId, keepSession ?? "");
  db.prepare("DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL").run(userId);
  return true;
}

// ── Personal access tokens (AI agents over MCP) ──────────────────────────────
// An agent acts as the person who made its token: same page permissions, same
// private pages. Tokens don't expire; revoking one deletes it.

export interface ApiTokenDto {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}

const TOKEN_PREFIX = "kv_pat_";
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function createApiToken(userId: string, name: string): { token: string; apiToken: ApiTokenDto } {
  const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
  const id = randomUUID();
  const now = Date.now();
  const clean = name.trim().slice(0, 80) || "AI agent";
  db.prepare("INSERT INTO api_tokens (id, user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(
    id,
    userId,
    clean,
    hashToken(token),
    now,
  );
  return { token, apiToken: { id, name: clean, createdAt: now, lastUsedAt: null } };
}

export function listApiTokens(userId: string): ApiTokenDto[] {
  return db
    .prepare(
      `SELECT id, name, created_at AS createdAt, last_used_at AS lastUsedAt FROM api_tokens
       WHERE user_id = ? ORDER BY created_at DESC`,
    )
    .all(userId) as unknown as ApiTokenDto[];
}

export function deleteApiToken(userId: string, id: string): boolean {
  return db.prepare("DELETE FROM api_tokens WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
}

/** The name its person gave an access token ("Grok bot"), to say which agent changed something. */
export function apiTokenName(token: string | undefined): string | undefined {
  if (!token?.startsWith(TOKEN_PREFIX)) return undefined;
  const row = db.prepare("SELECT name FROM api_tokens WHERE token_hash = ?").get(hashToken(token)) as
    | { name: string }
    | undefined;
  return row?.name;
}

export function userForApiToken(token: string | undefined): User | undefined {
  if (!token?.startsWith(TOKEN_PREFIX)) return undefined;
  const hash = hashToken(token);
  const user = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.color, u.role FROM api_tokens t
       JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?`,
    )
    .get(hash) as User | undefined;
  if (user) db.prepare("UPDATE api_tokens SET last_used_at = ? WHERE token_hash = ?").run(Date.now(), hash);
  return user ? { ...user } : undefined;
}
