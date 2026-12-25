import { api, followReply, type ReplyChanges, type ThreadMessage } from "./api";

// ── Replies that finish while nobody's looking ───────────────────────────────
// Closing the chat (or switching chats) only stops reading a reply; the server
// keeps writing it. The panel hands the reply to watchReply(), which follows it
// to the end without its text and then fires AI_REPLY_DONE, so the app can show
// a "Kestra AI finished" toast (and a system notification if the tab is hidden).

/** Fired on window when a reply ends. detail: ReplyDone. */
export const AI_REPLY_DONE = "kv-ai-reply-done";

export interface ReplyDone {
  threadId: string;
  messageId: string;
  status: ThreadMessage["status"];
  changes: ReplyChanges | null;
  /** The chat panel wasn't showing it: the app should say it finished. */
  background: boolean;
  /** The routine it was a run of. */
  title?: string;
}

/** Fired on window to open a chat in the side panel. detail: the thread id. */
export const OPEN_CHAT = "kv-open-chat";
export const openChat = (threadId: string) => dispatchEvent(new CustomEvent<string>(OPEN_CHAT, { detail: threadId }));

const watching = new Set<string>();

export function announceDone(done: ReplyDone): void {
  dispatchEvent(new CustomEvent<ReplyDone>(AI_REPLY_DONE, { detail: done }));
  if (document.visibilityState === "hidden") notifySystem(done);
}

/** Follow a reply the panel let go of, and announce it when it ends. */
export function watchReply(threadId: string, messageId: string, offset: number): void {
  if (watching.has(messageId)) return;
  watching.add(messageId);
  const ctrl = new AbortController();
  void followReply(threadId, messageId, offset, () => {}, ctrl.signal)
    .then(async (end) => {
      if (!end) return;
      const got = await api.get<{ messages: ThreadMessage[] }>(`/api/ai/threads/${threadId}`);
      const m = got.messages.find((x) => x.id === messageId);
      announceDone({ threadId, messageId, status: end.status, changes: m?.changes ?? null, background: true });
    })
    .catch(() => {})
    .finally(() => watching.delete(messageId));
}

/** "Edited 2 pages", "Created 1 page", "Edited 1 page, created 3 pages". */
export function changesSummary(c: ReplyChanges): string {
  const made = c.pages.filter((p) => p.created).length;
  const edited = c.pages.length - made;
  const n = (k: number) => `${k} page${k === 1 ? "" : "s"}`;
  if (made && edited) return `Edited ${n(edited)}, created ${n(made)}`;
  return made ? `Created ${n(made)}` : `Edited ${n(edited)}`;
}

/** Ask once, from a click, whether Kestra may notify when a long reply finishes in a background tab. */
export function askForNotifications(): void {
  try {
    if (!("Notification" in window) || Notification.permission !== "default") return;
    if (localStorage.getItem("kv-notify-asked")) return;
    localStorage.setItem("kv-notify-asked", "1");
    void Notification.requestPermission();
  } catch {
    /* unsupported (iOS web view) or storage blocked */
  }
}

function notifySystem(done: ReplyDone): void {
  try {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const body =
      done.status === "error"
        ? "The reply hit an error."
        : done.changes
          ? `${changesSummary(done.changes)}. Review the changes.`
          : "Your answer is ready.";
    const n = new Notification(done.title ?? "Kestra AI finished", { body, tag: done.messageId });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    /* some browsers only allow notifications from a service worker */
  }
}
