import { useEffect, useSyncExternalStore } from "react";
import { api } from "./api";
import type { Editor } from "./editor/schema";

// ── Synced blocks: where each one shows ──────────────────────────────────────
// A page holds only the block's id. This keeps what the app needs to know about
// the block itself (the page its original is on, the pages showing it), read
// from the server when one is drawn and again when that changes, and the open
// editors holding its content, so what's read from a page includes them.

export interface SyncedInfo {
  id: string;
  /** false: this person can't open the page the original is on. */
  access: boolean;
  /** It was deleted for good, everywhere. */
  missing?: boolean;
  /** The page the original is on. */
  homeId?: string | null;
  /** The pages showing it that this person can open, the original's first. */
  pages?: string[];
  /** How many more show it. */
  hidden?: number;
  /** Sub-pages with their block inside. */
  subpages?: string[];
  text?: string;
}

const infos = new Map<string, SyncedInfo>();
const drawn = new Map<string, number>();
const listeners = new Set<() => void>();
interface Open {
  editor: Editor;
  /** Every edit made in it here has reached the server. */
  synced: () => Promise<boolean>;
}
const editors = new Map<string, Open[]>();
const editorListeners = new Set<() => void>();
const editorsChanged = () => [...editorListeners].forEach((fn) => fn());
/** Called when an editor of a synced block opens or closes. */
export function onSyncedEditors(fn: () => void): () => void {
  editorListeners.add(fn);
  return () => void editorListeners.delete(fn);
}

export const syncedInfo = (id: string): SyncedInfo | undefined => infos.get(id);

export function rememberSynced(info: SyncedInfo): void {
  infos.set(info.id, info);
  for (const fn of [...listeners]) fn();
}

const load = (id: string) =>
  api
    .get<{ synced: SyncedInfo }>(`/api/synced/${id}`)
    .then((r) => rememberSynced(r.synced))
    .catch(() => {}); // offline, and never drawn here: the content still shows from its own copy

let again: ReturnType<typeof setTimeout> | undefined;
/** Something about where synced blocks show changed (a live event): read the ones on screen again. */
export function refreshSynced(): void {
  clearTimeout(again);
  again = setTimeout(() => {
    for (const id of drawn.keys()) void load(id);
  }, 150);
}

export function useSynced(id: string): SyncedInfo | undefined {
  useEffect(() => {
    if (!id) return;
    drawn.set(id, (drawn.get(id) ?? 0) + 1);
    if (drawn.get(id) === 1) void load(id);
    return () => {
      const left = (drawn.get(id) ?? 1) - 1;
      if (left) drawn.set(id, left);
      else drawn.delete(id);
    };
  }, [id]);
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => infos.get(id),
  );
}

/** Whether a page other than `pageId` shows it. */
export const shownElsewhere = (info: SyncedInfo | undefined, pageId: string): boolean =>
  !!info && ((info.hidden ?? 0) > 0 || (info.pages ?? []).some((p) => p !== pageId));

/** An editor with this block's content is open; undo by calling what it returns. */
export function syncedEditorOpened(id: string, editor: Editor, synced: () => Promise<boolean>): () => void {
  editors.set(id, [...(editors.get(id) ?? []), { editor, synced }]);
  editorsChanged();
  return () => {
    const left = (editors.get(id) ?? []).filter((e) => e.editor !== editor);
    if (left.length) editors.set(id, left);
    else editors.delete(id);
    editorsChanged();
  };
}
export const syncedEditor = (id: string): Open | undefined => editors.get(id)?.at(-1);
