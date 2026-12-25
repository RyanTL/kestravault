import { describe, expect, it } from "vitest";
import {
  changePassword,
  createPasswordReset,
  createSession,
  createUser,
  findUserByEmail,
  passwordResetUser,
  resetPassword,
  userForSession,
  verifyPassword,
} from "./auth.ts";
import { db } from "./db.ts";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
let n = 0;
const newUser = () =>
  createUser({ email: `pr${stamp}-${n++}@t.local`, name: "Pat", password: "old-password", role: "member" });
const passwordOk = (email: string, pw: string) => verifyPassword(pw, findUserByEmail(email)!.password_hash);

describe("password reset links", () => {
  it("sets a new password once, and signs the person out everywhere", () => {
    const u = newUser();
    const session = createSession(u.id).token;
    const { token } = createPasswordReset(u.id, null);
    expect(passwordResetUser(token)?.email).toBe(u.email);

    expect(resetPassword(token, "new-password")?.id).toBe(u.id);
    expect(passwordOk(u.email, "new-password")).toBe(true);
    expect(passwordOk(u.email, "old-password")).toBe(false);
    expect(userForSession(session)).toBeUndefined();

    // Spent: the same link can't be used again.
    expect(passwordResetUser(token)).toBeUndefined();
    expect(resetPassword(token, "third-password")).toBeUndefined();
    expect(passwordOk(u.email, "new-password")).toBe(true);
  });

  it("stores only a hash of the token", () => {
    const u = newUser();
    const { token } = createPasswordReset(u.id, null);
    const rows = db.prepare("SELECT token_hash FROM password_resets WHERE user_id = ?").all(u.id) as {
      token_hash: string;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).not.toContain(token);
  });

  it("a new link replaces the earlier one", () => {
    const u = newUser();
    const first = createPasswordReset(u.id, null).token;
    const second = createPasswordReset(u.id, null).token;
    expect(passwordResetUser(first)).toBeUndefined();
    expect(passwordResetUser(second)?.id).toBe(u.id);
  });

  it("an expired link doesn't work", () => {
    const u = newUser();
    const { token } = createPasswordReset(u.id, null);
    db.prepare("UPDATE password_resets SET expires_at = ? WHERE user_id = ?").run(Date.now() - 1, u.id);
    expect(passwordResetUser(token)).toBeUndefined();
    expect(resetPassword(token, "new-password")).toBeUndefined();
    expect(passwordOk(u.email, "old-password")).toBe(true);
  });

  it("rejects unknown and empty tokens", () => {
    expect(passwordResetUser("nope")).toBeUndefined();
    expect(passwordResetUser(undefined)).toBeUndefined();
    expect(resetPassword("nope", "new-password")).toBeUndefined();
  });
});

describe("changing your own password", () => {
  it("needs the current password, keeps this session and ends the others", () => {
    const u = newUser();
    const here = createSession(u.id).token;
    const elsewhere = createSession(u.id).token;
    const link = createPasswordReset(u.id, null).token;

    expect(changePassword(u.id, "wrong", "new-password", here)).toBe(false);
    expect(passwordOk(u.email, "old-password")).toBe(true);
    expect(userForSession(elsewhere)?.id).toBe(u.id);

    expect(changePassword(u.id, "old-password", "new-password", here)).toBe(true);
    expect(passwordOk(u.email, "new-password")).toBe(true);
    expect(userForSession(here)?.id).toBe(u.id);
    expect(userForSession(elsewhere)).toBeUndefined();
    // An outstanding reset link stops working once the password changes.
    expect(passwordResetUser(link)).toBeUndefined();
  });
});
