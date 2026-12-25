import { describe, expect, it } from "vitest";
import { syncStatus, type SyncState } from "./syncStatus";

const base: SyncState = {
  connected: false,
  serverSynced: false,
  unsyncedChanges: 0,
  dirty: false,
  everSynced: false,
  cached: false,
  disconnected: false,
};
const st = (patch: Partial<SyncState>) => syncStatus({ ...base, ...patch });

describe("syncStatus", () => {
  it("is connecting while the first connection is being made", () => {
    expect(st({})).toBe("connecting");
    // A cached copy alone doesn't mean offline: the socket may just be opening.
    expect(st({ cached: true })).toBe("connecting");
  });

  it("is saved / saving once the server has synced", () => {
    expect(st({ connected: true, serverSynced: true })).toBe("saved");
    expect(st({ connected: true, serverSynced: true, unsyncedChanges: 2 })).toBe("saving");
  });

  it("never says saved for local edits made while disconnected", () => {
    expect(st({ dirty: true })).toBe("offline");
    expect(st({ dirty: true, everSynced: true, disconnected: true })).toBe("offline");
    expect(st({ dirty: true, cached: true })).toBe("offline");
  });

  it("is offline when the connection drops after syncing", () => {
    expect(st({ everSynced: true, disconnected: true })).toBe("offline");
  });

  it("is offline when showing the cached copy and the server can't be reached", () => {
    expect(st({ cached: true, disconnected: true })).toBe("offline");
    expect(st({ disconnected: true })).toBe("connecting");
  });

  it("is saving while offline edits upload after reconnecting", () => {
    expect(st({ connected: true, dirty: true })).toBe("saving");
    expect(st({ connected: true, serverSynced: true, dirty: true, unsyncedChanges: 1 })).toBe("saving");
    expect(st({ connected: true, serverSynced: true, dirty: true, unsyncedChanges: 0 })).toBe("saved");
  });
});
