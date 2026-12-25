import { useEffect, useSyncExternalStore } from "react";
import { CloudOff, RefreshCw, X } from "lucide-react";
import { dismissFailed, offlineState, subscribeOffline } from "../offline/net";

/** The offline layer's state (offline/net.ts): no answer from the server, writes waiting, writes refused. */
export const useOffline = () => useSyncExternalStore(subscribeOffline, offlineState);

/**
 * A corner pill while the server is out of reach or changes made without it
 * are still on their way: the app keeps working from this device's copy, and
 * this says so.
 */
export function OfflinePill() {
  const { offline, pending, unsyncedDocs } = useOffline();
  const total = pending + unsyncedDocs;
  if (!offline && !total) return null;
  const changes = `${total} change${total === 1 ? "" : "s"}`;
  return (
    <div
      className={`offline-pill${offline ? "" : " is-syncing"}`}
      role="status"
      title={
        offline
          ? "Your server can't be reached. You can keep reading and writing: everything is saved on this device and syncs when the server is back."
          : "Sending what you changed while offline."
      }
    >
      {offline ? <CloudOff size={13} /> : <RefreshCw size={13} className="spin" />}
      {offline ? (total ? `Offline · ${changes} to sync` : "Offline · saved on this device") : `Syncing ${changes}…`}
    </div>
  );
}

/** A change made offline that the server then refused (its page was deleted, say). */
export function OfflineFailedToast() {
  const { failed } = useOffline();
  const last = failed[failed.length - 1];
  useEffect(() => {
    if (!last) return;
    const t = setTimeout(dismissFailed, 12_000);
    return () => clearTimeout(t);
  }, [last]);
  if (!last) return null;
  return (
    <div className="toast" role="alert">
      <span>
        {failed.length === 1
          ? `${last.what} made offline couldn't be saved: ${last.error}`
          : `${failed.length} changes made offline couldn't be saved. Last: ${last.error}`}
      </span>
      <button className="toast-close" title="Dismiss" onClick={dismissFailed}>
        <X size={14} />
      </button>
    </div>
  );
}

/** True while a toast from this file is showing, so other toasts wait their turn. */
export const useOfflineToast = (): boolean => useOffline().failed.length > 0;
