import { useState } from "react";
import { CalendarSync, Check } from "lucide-react";
import { api } from "../api";
import { copyText } from "../copyText";

/** Copies the address another calendar app subscribes to for this view (server/calendarFeed.ts), and can stop it. */
export function FeedButton({ databaseId, viewId }: { databaseId: string; viewId: string }) {
  const [said, setSaid] = useState<{ text: string; on?: boolean } | null>(null);
  const url = `/api/databases/${databaseId}/views/${viewId}/feed`;
  const run = (fn: () => Promise<{ text: string; on?: boolean }>) => void fn().then(setSaid, (err: Error) => setSaid({ text: err.message }));
  return (
    <>
      <button
        className="menu-item"
        onClick={() =>
          run(async () => {
            const feed = await api.post<{ url: string }>(url);
            copyText(feed.url);
            return { text: "Copied. Add it in Apple Calendar as a new subscription, on a device that can reach your server. Anyone with this address can read these pages' titles and dates.", on: true };
          })
        }
      >
        <CalendarSync size={15} /> Copy calendar feed {said?.on && <Check size={14} className="menu-check" />}
      </button>
      {said && <div className="db-picker-hint db-feed-note">{said.text}</div>}
      {said?.on && (
        <button className="menu-item" onClick={() => run(() => api.del(url).then(() => ({ text: "Stopped. The old address no longer works." })))}>
          Stop this feed
        </button>
      )}
    </>
  );
}
