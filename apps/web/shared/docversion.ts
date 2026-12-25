// ── Which blocks a page's body can hold ──────────────────────────────────────
// An editor deletes blocks it doesn't know from the shared document, for
// everyone (y-prosemirror does it on load). A tab left open since before an
// update would do that to a page using a new block, so the server only opens
// pages for apps whose editor has them all. An older one keeps its edits on the
// device and offers its restart (src/appUpdate.ts); they're sent after it.

/** Raise it whenever a page's body can hold something new: a block, inline content, a style, or a kind of nesting. */
export const DOC_VERSION = 12; // 2: columns, 3: equations, 4: synced blocks, 5: suggested edits, 6: reminders on dates, 7: tables of contents, 8: bookmarks, embeds and link mentions, 9: tabs, 10: buttons, 11: HTML blocks, 12: breadcrumbs

/** What the app sends as its collaboration token; apps from before versions sent "session". */
export const docToken = (): string => `session:${DOC_VERSION}`;

export const knowsEveryBlock = (token: unknown): boolean => {
  const version = typeof token === "string" ? Number(/^session:(\d+)$/.exec(token)?.[1] ?? 0) : 0;
  return version >= DOC_VERSION;
};
