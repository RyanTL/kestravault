import { Server } from "@hocuspocus/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { openCollab } from "./collabConnection";

// Against a real Hocuspocus server: what matters is that edits arrive there.
const server = new Server({ port: 0, address: "127.0.0.1", quiet: true });
let url = "";

beforeAll(async () => {
  await server.listen();
  url = `ws://127.0.0.1:${server.address.port}`;
});
afterAll(() => server.destroy());

const onServer = (name: string) => server.hocuspocus.documents.get(name)?.getText("t").toString();

describe("openCollab", () => {
  it("sends edits made before and after connecting, and has them confirmed", async () => {
    const doc = new Y.Doc();
    doc.getText("t").insert(0, "offline");
    const c = openCollab({ url, name: "page:a", doc, maxDelay: 5_000 });
    try {
      await vi.waitFor(() => expect(onServer("page:a")).toBe("offline"), 4_000);
      doc.getText("t").insert(7, " and live");
      await vi.waitFor(() => {
        expect(onServer("page:a")).toBe("offline and live");
        expect(c.provider.isSynced).toBe(true);
        expect(c.provider.unsyncedChanges).toBe(0);
      }, 4_000);
    } finally {
      c.destroy();
      doc.destroy();
    }
  });

  it("stays off the network for a page the server doesn't have yet", async () => {
    const doc = new Y.Doc();
    const c = openCollab({ url, name: "page:b", doc, maxDelay: 5_000, connect: false });
    doc.getText("t").insert(0, "x");
    await new Promise((r) => setTimeout(r, 300));
    expect(onServer("page:b")).toBeUndefined();
    c.destroy();
    doc.destroy();
  });
});
