// Per-page scroll position, kept in localStorage so switching away from a note
// and coming back (on web, desktop, or across iOS native WebViews) returns you
// to where you were reading instead of resetting to the top.
//
// Each entry stores both pixel `top` and (when scrolled into a BlockNote body)
// the topmost visible block's `id` and pixel `offset`. On return, the block
// anchor lands on the exact same paragraph even if images above haven't
// finished loading or the window width changed; `top` is the fallback for
// cover/title regions, databases, or blocks deleted while you were away.

export interface SavedScroll {
  top: number;
  blockId?: string;
  offset?: number;
}

const STORAGE_KEY = "kv-page-scroll";
const MAX_ENTRIES = 200;
/** Trailing debounce while scrolling (keeps 60/120fps scrolling free of DOM queries). */
const SAVE_DEBOUNCE_MS = 120;
/** Max wait between writes during continuous scrolling (covers abrupt WebView dismissal on iOS). */
const SAVE_MAX_WAIT_MS = 280;
/** After restoring the target, keep re-anchoring briefly while images/embeds above finish sizing. */
const SETTLE_MS = 650;
/** Hard cap on restoration in case content was shortened or never reaches the saved offset. */
const RESTORE_CAP_MS = 3000;

/** Fallback storage only used when localStorage itself throws (e.g. restricted storage). */
const memoryFallback = new Map<string, SavedScroll>();

function isSavedScroll(v: unknown): v is SavedScroll {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  if (typeof o.top !== "number" || !Number.isFinite(o.top) || o.top <= 0) return false;
  if (o.blockId !== undefined && typeof o.blockId !== "string") return false;
  if (o.offset !== undefined && (typeof o.offset !== "number" || !Number.isFinite(o.offset))) return false;
  return true;
}

function readEntries(): [string, SavedScroll][] | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: [string, SavedScroll][] = [];
    for (const item of parsed) {
      if (Array.isArray(item) && typeof item[0] === "string" && isSavedScroll(item[1])) {
        out.push([item[0], item[1]]);
      }
    }
    return out;
  } catch {
    return null;
  }
}

function writeEntries(entries: [string, SavedScroll][]): boolean {
  try {
    if (entries.length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)));
    return true;
  } catch {
    return false;
  }
}

/** Read the last saved scroll position for `pageId` (always fresh from localStorage). */
export function readPageScroll(pageId: string): SavedScroll | null {
  const entries = readEntries();
  if (entries === null) return memoryFallback.get(pageId) ?? null;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]![0] === pageId) return entries[i]![1];
  }
  return null;
}

/** True when `pageId` has a non-top scroll position waiting to be restored. */
export const hasSavedScroll = (pageId: string): boolean => readPageScroll(pageId) !== null;

/** Save (or clear, when `pos` is null or at the top) the scroll position for `pageId`. */
export function writePageScroll(pageId: string, pos: SavedScroll | null): void {
  const clean = pos && Number.isFinite(pos.top) && pos.top > 0 ? pos : null;
  const entries = readEntries();
  if (entries === null) {
    if (clean) {
      memoryFallback.delete(pageId);
      memoryFallback.set(pageId, clean);
      while (memoryFallback.size > MAX_ENTRIES) {
        const oldest = memoryFallback.keys().next().value;
        if (oldest !== undefined) memoryFallback.delete(oldest);
      }
    } else {
      memoryFallback.delete(pageId);
    }
    return;
  }
  const next = entries.filter(([id]) => id !== pageId);
  if (clean) next.push([pageId, clean]);
  else if (next.length === entries.length) return; // already absent — avoid redundant storage write
  if (!writeEntries(next)) {
    if (clean) memoryFallback.set(pageId, clean);
    else memoryFallback.delete(pageId);
  }
}

/** Drop all saved scroll positions (called on sign-out). */
export function clearPageScrolls(): void {
  memoryFallback.clear();
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable */
  }
}

function escapeAttr(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return value.replace(/["\\]/g, "\\$&");
}

function findBlockContent(scroller: HTMLElement, blockId: string): HTMLElement | null {
  return scroller.querySelector<HTMLElement>(`.bn-block[data-id="${escapeAttr(blockId)}"] > .bn-block-content`);
}

/** Snapshot the scroller's current scroll position and (if inside a note body) top visible block. */
export function captureScroll(scroller: HTMLElement): SavedScroll | null {
  const top = Math.round(scroller.scrollTop);
  if (top <= 0) return null;
  const scrollerRect = scroller.getBoundingClientRect();
  const blocks = scroller.querySelectorAll<HTMLElement>(".bn-block[data-id] > .bn-block-content");
  for (const content of blocks) {
    const rect = content.getBoundingClientRect();
    if (rect.height <= 0) continue;
    if (rect.bottom <= scrollerRect.top + 4) continue;
    // Anchor to the block once scrolled into the body (allowing for heading top margins);
    // while still looking at the cover/title above the editor, `top` alone is exact.
    if (rect.top <= scrollerRect.top + 60) {
      const blockId = content.parentElement?.dataset.id;
      if (blockId) {
        return { top, blockId, offset: Math.round(rect.top - scrollerRect.top) };
      }
    }
    break;
  }
  return { top };
}

export interface PageScrollHandle {
  /** Stop any in-progress scroll restoration (e.g. before a deliberate jump to a line). */
  cancelRestore: () => void;
  /** Disconnect listeners and flush any unsaved scroll position. */
  dispose: () => void;
}

/**
 * Attach scroll saving and restoration to a page's `.page-scroll` container.
 * Call from `useLayoutEffect` so `dispose()` runs while the DOM is still live.
 */
export function attachPageScroll(
  scroller: HTMLElement,
  pageId: string,
  opts: { skipRestore?: boolean } = {},
): PageScrollHandle {
  const saved = opts.skipRestore ? null : readPageScroll(pageId);
  let restoring = saved !== null;
  let dirty = false;
  let disposed = false;
  let restoreRaf = 0;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let capTimer: ReturnType<typeof setTimeout> | undefined;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let maxWaitTimer: ReturnType<typeof setTimeout> | undefined;
  let mo: MutationObserver | null = null;
  let ro: ResizeObserver | null = null;

  const stopObservers = () => {
    cancelAnimationFrame(restoreRaf);
    restoreRaf = 0;
    clearTimeout(settleTimer);
    settleTimer = undefined;
    clearTimeout(capTimer);
    capTimer = undefined;
    mo?.disconnect();
    mo = null;
    ro?.disconnect();
    ro = null;
    scroller.removeEventListener("load", scheduleRestore, true);
  };

  const finishRestore = () => {
    if (!restoring) return;
    restoring = false;
    stopObservers();
  };

  const cancelRestore = () => {
    if (!restoring) return;
    restoring = false;
    stopObservers();
  };

  const applyRestore = () => {
    if (disposed || !restoring || !saved) return;
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (maxScroll <= 0) return;

    let desired: number | null = null;
    let matchedBlock = false;
    if (saved.blockId) {
      const content = findBlockContent(scroller, saved.blockId);
      if (content) {
        const rect = content.getBoundingClientRect();
        if (rect.height > 0) {
          const scrollerRect = scroller.getBoundingClientRect();
          desired = scroller.scrollTop + (rect.top - scrollerRect.top) - (saved.offset ?? 0);
          matchedBlock = true;
        }
      }
    }
    if (desired === null) desired = saved.top;

    const target = Math.max(0, Math.min(Math.round(desired), maxScroll));
    if (Math.abs(scroller.scrollTop - target) > 1) {
      scroller.scrollTop = target;
    }

    if (matchedBlock || maxScroll >= saved.top - 2) {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(finishRestore, SETTLE_MS);
    }
  };

  function scheduleRestore() {
    if (disposed || !restoring || restoreRaf) return;
    restoreRaf = requestAnimationFrame(() => {
      restoreRaf = 0;
      applyRestore();
    });
  }

  const flushSave = () => {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    clearTimeout(maxWaitTimer);
    maxWaitTimer = undefined;
    if (!dirty) return;
    dirty = false;
    writePageScroll(pageId, captureScroll(scroller));
  };

  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
    if (!maxWaitTimer) {
      maxWaitTimer = setTimeout(flushSave, SAVE_MAX_WAIT_MS);
    }
  };

  const onUserInteract = () => cancelRestore();
  const onKeyDown = (e: KeyboardEvent) => {
    if (
      e.key === "ArrowUp" ||
      e.key === "ArrowDown" ||
      e.key === "PageUp" ||
      e.key === "PageDown" ||
      e.key === "Home" ||
      e.key === "End" ||
      e.key === " "
    ) {
      cancelRestore();
    }
  };

  const onScroll = () => {
    if (restoring) return;
    dirty = true;
    scheduleSave();
  };

  const onPageHide = () => flushSave();
  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") flushSave();
  };

  scroller.addEventListener("scroll", onScroll, { passive: true });
  scroller.addEventListener("wheel", onUserInteract, { passive: true });
  scroller.addEventListener("touchstart", onUserInteract, { passive: true });
  scroller.addEventListener("pointerdown", onUserInteract, { passive: true });
  scroller.addEventListener("keydown", onKeyDown);
  window.addEventListener("pagehide", onPageHide);
  document.addEventListener("visibilitychange", onVisibilityChange);

  if (restoring) {
    scroller.addEventListener("load", scheduleRestore, true);
    if (typeof MutationObserver !== "undefined") {
      mo = new MutationObserver(scheduleRestore);
      mo.observe(scroller, { childList: true, subtree: true });
    }
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(scheduleRestore);
      ro.observe(scroller);
      for (const child of Array.from(scroller.children)) ro.observe(child);
    }
    capTimer = setTimeout(finishRestore, RESTORE_CAP_MS);
    // Try immediately in case content is already rendered (e.g. synchronous mount).
    applyRestore();
  }

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopObservers();
    scroller.removeEventListener("scroll", onScroll);
    scroller.removeEventListener("wheel", onUserInteract);
    scroller.removeEventListener("touchstart", onUserInteract);
    scroller.removeEventListener("pointerdown", onUserInteract);
    scroller.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("pagehide", onPageHide);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    flushSave();
  };

  return { cancelRestore, dispose };
}
