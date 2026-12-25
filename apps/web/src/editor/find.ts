import { createExtension } from "@blocknote/core";
import type { Node as PmNode } from "prosemirror-model";
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type * as Y from "yjs";
import { ySyncPluginKey, yUndoPluginKey } from "y-prosemirror";
import type { Editor } from "./schema";

// ── Finding words in a page ──────────────────────────────────────────────────
// What the find bar (components/FindBar.tsx) looks for, highlighted in one
// editor and replaced there. The page and each synced block in it are editors
// of their own; the bar goes through them as one page.

export interface Match {
  from: number;
  to: number;
  /** In a mention, whose words are someone's name or a page's title: found, but not replaced. */
  fixed?: boolean;
}

/** How letters are compared: without capitals or accents, letter for letter, so places in the text stay the same. */
export const fold = (text: string): string =>
  text.replace(/[^ -~]|[A-Z]/gu, (ch) => {
    const plain = ch.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    if (plain === "\u2018" || plain === "\u2019") return "'";
    if (plain === "\u201c" || plain === "\u201d") return '"';
    if (plain === "\u00a0") return " ";
    return plain.length === ch.length ? plain : ch;
  });

/** Every place `query` starts in `text`, none overlapping. */
export function placesOf(text: string, query: string): number[] {
  const [hay, needle] = [fold(text), fold(query)];
  const out: number[] = [];
  if (needle) for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) out.push(i);
  return out;
}

/** Nothing typed has this in it: a match doesn't go across one. */
const GAP = "\uffff";

export function matchesIn(doc: PmNode, query: string, words: (atom: PmNode) => string): Match[] {
  const out: Match[] = [];
  if (!query) return out;
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return true;
    let text = "";
    const from: number[] = [];
    const to: number[] = [];
    const fixed: boolean[] = [];
    block.forEach((n, offset) => {
      const at = pos + 1 + offset;
      // Text someone suggested taking out is still there to see, but it's no longer the page's.
      const t = n.marks.some((m) => m.type.name === "suggestDel") ? GAP : n.isText ? n.text! : words(n) || GAP;
      const typed = n.isText && t !== GAP;
      for (let i = 0; i < t.length; i++) {
        from.push(typed ? at + i : at);
        to.push(typed ? at + i + 1 : at + n.nodeSize);
        fixed.push(!typed);
      }
      text += t;
    });
    for (const i of placesOf(text, query)) {
      const last = i + query.length - 1;
      const m: Match = { from: from[i]!, to: to[last]! };
      if (fixed.slice(i, last + 1).some(Boolean)) m.fixed = true;
      out.push(m);
    }
    return false;
  });
  return out;
}

interface Found {
  query: string;
  matches: Match[];
  active: number;
  shown: DecorationSet;
}
const NONE: Found = { query: "", matches: [], active: -1, shown: DecorationSet.empty };
const key = new PluginKey<Found>("kv-find");

function found(doc: PmNode, query: string, active: number, words: (atom: PmNode) => string, matches = matchesIn(doc, query, words)): Found {
  if (!query) return NONE;
  const shown = DecorationSet.create(
    doc,
    matches.map((m, i) => Decoration.inline(m.from, m.to, { class: `kv-found${i === active ? " is-active" : ""}` })),
  );
  return { query, matches, active, shown };
}

export interface Finder {
  editor: Editor;
  matches: () => Match[];
  /** Highlight `query`; "" highlights nothing. */
  search: (query: string) => void;
  /** Which match the bar is on; -1 when it's on none of these. */
  activate: (i: number) => void;
  /** Put `text` in place of these matches (by index), as one step to undo. How many it did. */
  replace: (which: number[], text: string) => number;
}
const finders = new Set<Finder>();
const listeners = new Set<() => void>();
/** The editors open in an element of the page. */
export const findersIn = (el: Element | null): Finder[] => [...finders].filter((f) => f.editor.domElement && el?.contains(f.editor.domElement));
/** Hear about every change in what's found, and in which editors are open. */
export const onFound = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
const changed = () => listeners.forEach((fn) => fn());

/** Searching one editor: its extension, and `open` once the editor is there. `words` are what an inline block that isn't text says. */
export function finding(words: (atom: PmNode) => string) {
  let view: EditorView | null = null;
  const plugin = new Plugin<Found>({
    key,
    state: {
      init: () => NONE,
      apply(tr, old) {
        const next = tr.getMeta(key) as { query?: string; active?: number } | undefined;
        if (next) {
          const query = next.query ?? old.query;
          return found(tr.doc, query, next.active ?? -1, words, query === old.query && !tr.docChanged ? old.matches : undefined);
        }
        return tr.docChanged && old.query ? found(tr.doc, old.query, old.active, words) : old;
      },
    },
    view(v) {
      view = v;
      return {
        update(now, before) {
          if (key.getState(now.state)?.matches !== key.getState(before)?.matches) queueMicrotask(changed);
        },
        destroy() {
          view = null;
        },
      };
    },
    props: { decorations: (state) => key.getState(state)?.shown },
  });
  // Never before the page's body is here: a change then would save an empty page over it (PageEditor).
  const ready = () => {
    const binding = view && !view.isDestroyed && (ySyncPluginKey.getState(view.state) as { binding?: { type: Y.XmlFragment } } | undefined)?.binding;
    return !!binding && binding.type.length > 0;
  };
  const tell = (meta: { query?: string; active?: number }) => {
    if (ready()) view!.dispatch(view!.state.tr.setMeta(key, meta).setMeta("addToHistory", false));
  };
  const now = () => (view && key.getState(view.state)) || NONE;

  return {
    extension: createExtension(() => ({ key: "kvFind", prosemirrorPlugins: [plugin] }))(),
    open(editor: Editor): () => void {
      const finder: Finder = {
        editor,
        matches: () => now().matches,
        search: (query) => query !== now().query && tell({ query }),
        activate: (active) => active !== now().active && tell({ active }),
        replace(which, text) {
          const mine = which.map((i) => now().matches[i]).filter((m): m is Match => !!m && !m.fixed);
          if (!mine.length || !ready() || !editor.isEditable) return 0;
          const undo = (yUndoPluginKey.getState(view!.state) as { undoManager?: Y.UndoManager } | undefined)?.undoManager;
          undo?.stopCapturing();
          const { tr } = view!.state;
          for (const { from, to } of mine.sort((a, b) => b.from - a.from)) if (text) tr.insertText(text, from, to);
            else tr.delete(from, to);
          view!.dispatch(tr);
          undo?.stopCapturing();
          return mine.length;
        },
      };
      finders.add(finder);
      changed();
      return () => {
        finders.delete(finder);
        changed();
      };
    },
  };
}
