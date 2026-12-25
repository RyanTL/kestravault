import { useEffect, useState } from "react";
import { api, type InboxItem, type InboxRun } from "./api";
import { requestJump } from "./jump";
import { inNativeShell } from "./nativeShell";

// ── Reminders going off ──────────────────────────────────────────────────────
// The server keeps the clock (server/reminders.ts) and puts a reminder in its
// person's Inbox. An app that's open shows it at once: a toast that stays until
// it's dealt with, and a notification from the system when you're in another
// window. The iPhone app plans its own, so it does without these.

/** Fired on window when a reminder went off for someone (store.ts, from the live channel). */
export const REMINDER_DUE = "kv-reminder-due";

/** Ask the browser to let us notify, once there's something to be reminded of. */
export function askToNotify(): void {
  if (typeof Notification === "undefined" || inNativeShell() || Notification.permission !== "default") return;
  void Notification.requestPermission().catch(() => {});
}

/** Open what a reminder is about, at its line. */
export function openReminder(item: InboxItem, navigate: (path: string) => void): void {
  if (item.quote && item.blockId) requestJump(item.pageId, item.quote);
  navigate(`/p/${item.pageId}`);
}

/** The reminders that went off since the app opened and haven't been dismissed, the oldest first. */
export function useDueReminders(navigate: (path: string) => void): { due: InboxItem | undefined; dismiss: () => void } {
  const [due, setDue] = useState<InboxItem[]>([]);
  useEffect(() => {
    if (inNativeShell()) return;
    const known = new Set<string>();
    const load = async (tell: boolean) => {
      const got = await api.get<{ items: (InboxItem | InboxRun)[] }>("/api/inbox?routines=1").catch(() => null);
      const fresh = (got?.items ?? []).filter((i): i is InboxItem => i.kind === "reminder" && !known.has(i.id));
      for (const i of fresh) known.add(i.id);
      if (!tell || !fresh.length) return;
      setDue((d) => [...d, ...fresh.reverse()]);
      if (document.hasFocus() || typeof Notification === "undefined" || Notification.permission !== "granted") return;
      for (const item of fresh) {
        // Same tag, one notification, however many windows are open.
        const n = new Notification(item.pageTitle || "New page", { body: item.quote ?? "Reminder", tag: item.id });
        n.onclick = () => {
          window.focus();
          openReminder(item, navigate);
          setDue((d) => d.filter((x) => x.id !== item.id));
          n.close();
        };
      }
    };
    void load(false);
    const onDue = () => void load(true);
    addEventListener(REMINDER_DUE, onDue);
    return () => removeEventListener(REMINDER_DUE, onDue);
  }, [navigate]);
  return { due: due[0], dismiss: () => setDue((d) => d.slice(1)) };
}
