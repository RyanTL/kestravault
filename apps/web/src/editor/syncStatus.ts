export type SyncStatus = "connecting" | "saving" | "saved" | "offline";

export interface SyncState {
  /** The collaboration socket is open. */
  connected: boolean;
  /** Hocuspocus has finished the handshake with the server on this connection. */
  serverSynced: boolean;
  /** Hocuspocus's count of changes the server hasn't acknowledged yet. */
  unsyncedChanges: number;
  /** There are local edits the server hasn't confirmed (may come from the cache of an earlier session). */
  dirty: boolean;
  /** The server has synced this doc at least once since the page was opened. */
  everSynced: boolean;
  /** The local cache had a copy of this page, so it's readable without the server. */
  cached: boolean;
  /** The socket has dropped or failed to connect at least once. */
  disconnected: boolean;
}

/** What the page header says about saving, kept honest about edits that only exist locally. */
export function syncStatus(s: SyncState): SyncStatus {
  if (s.connected) {
    if (s.serverSynced) return s.unsyncedChanges > 0 ? "saving" : "saved";
    // Reconnected with local edits still to upload.
    return s.dirty ? "saving" : "connecting";
  }
  if (s.dirty || s.everSynced) return "offline";
  // Showing the cached copy and the server can't be reached.
  if (s.cached && s.disconnected) return "offline";
  return "connecting";
}
