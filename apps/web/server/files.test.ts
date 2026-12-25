import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createUser } from "./auth.ts";
import { filesForSync, saveFile } from "./files.ts";
import { createPage, trashPage } from "./pages.ts";

const stamp = randomUUID().slice(0, 8);
const alice = createUser({ email: `fa${stamp}@t.local`, name: "Alice", password: "password1", role: "owner" });
const bob = createUser({ email: `fb${stamp}@t.local`, name: "Bob", password: "password1", role: "member" });
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

const put = (pageId: string, userId: string) =>
  saveFile({ id: randomUUID(), pageId, userId, name: "shot.png", data: PNG }).id;

describe("filesForSync", () => {
  it("lists the files on pages the user can open, never private ones of others or Trash", () => {
    const shared = createPage({ userId: alice.id, title: "Shared" });
    const secret = createPage({ userId: alice.id, title: "Secret", private: true });
    const trashed = createPage({ userId: alice.id, title: "Old" });
    const a = put(shared.id, alice.id);
    const b = put(secret.id, alice.id);
    const c = put(trashed.id, alice.id);
    trashPage(trashed.id, alice.id);

    const forAlice = filesForSync(alice.id).map((f) => f.id);
    expect(forAlice).toEqual(expect.arrayContaining([a, b]));
    expect(forAlice).not.toContain(c);

    const forBob = filesForSync(bob.id).map((f) => f.id);
    expect(forBob).toContain(a);
    expect(forBob).not.toContain(b);
    expect(forBob).not.toContain(c);
    expect(filesForSync(bob.id).find((f) => f.id === a)?.size).toBe(PNG.byteLength);
  });
});
