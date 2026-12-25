import { useSyncExternalStore } from "react";

// ── What Kestra AI's chat is asked about ─────────────────────────────────────
// text selected in a page is attached to the open chat: a chip
// above the message box that follows the selection. The block menu's Ask AI
// attaches whole blocks the same way. The editor writes here and the chat
// reads, since either can be mounted without the other.

/** The most that's sent with a message; the server cuts at the same length. */
export const MAX_QUOTE = 20_000;

export interface AiSelection {
  pageId: string;
  /** Where the selection starts, for the link back to it from a sent message. */
  blockId: string;
  text: string;
  /** Set when whole blocks were picked from the menu: they stay lit while the chat has them. */
  blockIds?: string[];
}

let current: AiSelection | null = null;
let chats = 0;
const listeners = new Set<() => void>();
const changed = () => {
  for (const fn of [...listeners]) fn();
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

export const getAiSelection = () => current;

export function setAiSelection(next: AiSelection | null): void {
  if (next && !next.text.trim()) next = null;
  if (next === current) return;
  current = next && { ...next, text: next.text.slice(0, MAX_QUOTE) };
  changed();
}

/** The page's cursor moved off its selection, or the page closed. */
export function clearAiSelection(pageId: string): void {
  if (current?.pageId === pageId) setAiSelection(null);
}

/** Called by an open chat; undo by calling what it returns. */
export function chatOpened(): () => void {
  chats++;
  changed();
  return () => {
    chats--;
    changed();
  };
}

export const useAiSelection = () => useSyncExternalStore(subscribe, () => current);
/** The selection on this page while a chat is showing it, for the editor's highlight. */
export const useShownSelection = (pageId: string) =>
  useSyncExternalStore(subscribe, () => (chats && current?.pageId === pageId ? current : null));

/** Fired on window to open the chat, as ⌘J does. */
export const ASK_AI = "kv-ask-ai";
export const askAi = () => dispatchEvent(new Event(ASK_AI));
