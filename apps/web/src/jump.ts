// "Go to the line": an Inbox entry for an @-mention opens its page and scrolls
// to the line it's in. The page isn't open yet when the entry is clicked, so
// the line waits here until that page's editor has loaded (PageView).

let pending: { pageId: string; text: string; at: number } | null = null;

// A link to one block ("Copy link to block") is the page's address with the
// block's id after a #: /p/<page>#<block>.

/** The block the address points at, when it's on this page. */
function linkedBlock(pageId: string): string | null {
  if (!new RegExp(`^/p/${pageId}(?:/|$)`).test(location.pathname)) return null;
  return /^#(?!comment-)([\w-]+)$/.exec(location.hash)?.[1] ?? null;
}

/** The comment a link to this page points at (/p/<page>#comment-<id>), taken once like a block's. */
export function takeLinkedComment(pageId: string): string | null {
  if (!new RegExp(`^/p/${pageId}(?:/|$)`).test(location.pathname)) return null;
  const id = /^#comment-([\w-]+)$/.exec(location.hash)?.[1] ?? null;
  if (id) history.replaceState(history.state, "", location.pathname + location.search);
  return id;
}

/** The block a link to this page points at, taken once: the address goes back to the page's own. */
export function takeLinkedBlock(pageId: string): string | null {
  const id = linkedBlock(pageId);
  if (id) history.replaceState(history.state, "", location.pathname + location.search);
  return id;
}

/** Scroll to the line with this text once `pageId` is showing. */
export function requestJump(pageId: string, text: string): void {
  pending = { pageId, text, at: Date.now() };
}

/** True when a jump to a line on `pageId` is waiting (without consuming it). */
export function hasJump(pageId: string): boolean {
  if (linkedBlock(pageId)) return true;
  return !!pending && pending.pageId === pageId && Date.now() - pending.at <= 15_000;
}

/** The line waiting for this page, if one was asked for in the last few seconds; taken once. */
export function takeJump(pageId: string): string | null {
  if (!pending || pending.pageId !== pageId || Date.now() - pending.at > 15_000) return null;
  const { text } = pending;
  pending = null;
  return text;
}
