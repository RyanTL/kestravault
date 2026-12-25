import { useSyncExternalStore } from "react";
import { htmlFrom, looksLikeHtml } from "../../shared/html.ts";
import { streamAi, type AiModel } from "../api";

// ── Kestra AI writing an HTML block ──────────────────────────────────────────
// It goes on when the block is drawn again (moved, or its page redrawn), so
// it's kept here and not in the block's view.

export interface HtmlJob {
  asked: string;
  /** What's been written so far. */
  text: string;
  error: string | null;
  running: boolean;
}

const jobs = new Map<string, HtmlJob>();
const stops = new Map<string, AbortController>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
const set = (id: string, job: HtmlJob | null) => {
  if (job) jobs.set(id, job);
  else jobs.delete(id);
  listeners.forEach((fn) => fn());
};

export const useHtmlJob = (blockId: string): HtmlJob | undefined => useSyncExternalStore(subscribe, () => jobs.get(blockId));

/** Have a block written, or changed when it has `code`. `done` gets the new code. */
export async function writeHtml(blockId: string, ask: { asked: string; code: string; pageId: string; model: AiModel }, done: (code: string) => void): Promise<void> {
  stops.get(blockId)?.abort();
  const stop = new AbortController();
  stops.set(blockId, stop);
  const { asked } = ask;
  set(blockId, { asked, text: "", error: null, running: true });
  try {
    const answer = await streamAi(
      "/api/ai/html",
      { instruction: asked, code: ask.code, pageId: ask.pageId, model: ask.model },
      (_chunk, text) => stops.get(blockId) === stop && set(blockId, { asked, text, error: null, running: true }),
      stop.signal,
    );
    if (stop.signal.aborted) return;
    const code = htmlFrom(answer);
    if (!looksLikeHtml(code)) throw new Error(code.trim() && code.length < 300 ? code.trim() : "The AI didn't write a page. Try again, or say more about what it should do.");
    set(blockId, null);
    done(code);
  } catch (err) {
    if (!stop.signal.aborted) set(blockId, { asked, text: "", error: (err as Error).message, running: false });
  } finally {
    if (stops.get(blockId) === stop) stops.delete(blockId);
  }
}

/** Stop it, or put away what went wrong. */
export function stopHtml(blockId: string): void {
  stops.get(blockId)?.abort();
  stops.delete(blockId);
  set(blockId, null);
}
