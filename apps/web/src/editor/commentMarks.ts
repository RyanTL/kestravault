import { createExtension } from "@blocknote/core";
import type { Node as PmNode } from "prosemirror-model";
import { Plugin, PluginKey, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from "y-prosemirror";
import * as Y from "yjs";
import type { CommentDraft } from "../comments";
import type { Editor, EditorBlock } from "./schema";
import { markClass } from "./suggestStyles";

// ── Commented text ───────────────────────────────────────────────────────────
// The yellow highlight on text with a comment. It's drawn over the page, never
// written into it: a comment remembers where its text is as two positions in
// the shared document (its `anchor`), which stay on the same letters whatever
// is typed around them, here or elsewhere. When those letters were taken out
// and put back (a block dragged to another place writes it anew), the text is
// looked for in its block again.

export interface Mark {
  id: string;
  blockId: string | null;
  quote: string | null;
  anchor: string | null;
}

interface Binding {
  type: Y.XmlFragment;
  doc: Y.Doc;
  mapping: Map<Y.AbstractType<unknown>, PmNode>;
}
const bindingOf = (state: EditorState): Binding | undefined => (ySyncPluginKey.getState(state) as { binding?: Binding } | undefined)?.binding;

export { markClass };

// ── Anchors ──

/** Both ends of a range, each tied to the letter inside it, so typing at the edges stays out. */
export function anchorFor(state: EditorState, from: number, to: number): string | null {
  const binding = bindingOf(state);
  if (!binding || from >= to) return null;
  try {
    const { type, doc, mapping } = binding;
    const at = (pos: number, assoc: number) => {
      const p = Y.createAbsolutePositionFromRelativePosition(absolutePositionToRelativePosition(pos, type, mapping as never) as Y.RelativePosition, doc);
      return p && Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(p.type, p.index, assoc));
    };
    const ends = [at(from, 0), at(to, -1)];
    return ends.every(Boolean) ? JSON.stringify(ends) : null;
  } catch {
    return null;
  }
}

function rangeOf(anchor: string, binding: Binding): { from: number; to: number } | null {
  try {
    const [from, to] = (JSON.parse(anchor) as unknown[]).map((j) =>
      relativePositionToAbsolutePosition(binding.doc, binding.type, Y.createRelativePositionFromJSON(j), binding.mapping as never),
    );
    return typeof from === "number" && typeof to === "number" && from < to ? { from, to } : null;
  } catch {
    return null;
  }
}

// ── Finding a quote ──

/** The words from `from` to `to`, a new line for each block, with where each letter is. */
function lettersIn(doc: PmNode, from: number, to: number): { text: string; at: number[] } {
  let text = "";
  const at: number[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isTextblock && text && !text.endsWith("\n")) {
      text += "\n";
      at.push(pos);
    }
    if (!node.isText) return;
    const start = Math.max(from, pos);
    const words = node.text!.slice(start - pos, Math.min(to, pos + node.nodeSize) - pos);
    for (let i = 0; i < words.length; i++) at.push(start + i);
    text += words;
  });
  return { text, at };
}
export const quoteOf = (doc: PmNode, from: number, to: number): string => lettersIn(doc, from, to).text.trim();

const plain = (s: string) => s.replace(/\s/g, " ").toLowerCase();

/** `quote` starting in the block at `pos` (it can run into the ones after it). */
export function findQuote(doc: PmNode, pos: number, quote: string): { from: number; to: number } | null {
  const content = doc.nodeAt(pos)?.firstChild;
  if (!content || !quote) return null;
  const { text, at } = lettersIn(doc, pos, Math.min(doc.content.size, pos + content.nodeSize + quote.length * 2 + 200));
  const i = plain(text).indexOf(plain(quote));
  if (i < 0 || at[i]! > pos + 1 + content.nodeSize) return null;
  return { from: at[i]!, to: at[i + quote.length - 1]! + 1 };
}

// ── The highlights ──

const key = new PluginKey<DecorationSet>("kv-comments");

function decorate(doc: PmNode, marks: Mark[], binding: Binding | undefined): DecorationSet {
  if (!marks.length) return DecorationSet.empty;
  const blocks = new Map<string, number>();
  doc.descendants((n, pos) => {
    if (n.type.name === "blockContainer") blocks.set(String(n.attrs.id), pos);
    return !n.isTextblock;
  });
  const out: Decoration[] = [];
  for (const m of marks) {
    const pos = m.blockId ? blocks.get(m.blockId) : undefined;
    const range = (m.anchor && binding && rangeOf(m.anchor, binding)) || (pos !== undefined && m.quote ? findQuote(doc, pos, m.quote) : null);
    if (range) {
      out.push(Decoration.inline(range.from, range.to, { class: `kv-commented ${markClass(m.id)}` }, { id: m.id, size: range.to - range.from }));
      continue;
    }
    // A picture, a file, a database: the whole block.
    const content = pos === undefined ? null : doc.nodeAt(pos)?.firstChild;
    if (content && !content.isTextblock && !m.quote)
      out.push(Decoration.node(pos! + 1, pos! + 1 + content.nodeSize, { class: `kv-commented-block ${markClass(m.id)}` }, { id: m.id, size: Infinity }));
  }
  return DecorationSet.create(doc, out);
}

/** One editor's highlights: the extension, and `show` for the threads there are now. */
export function commentMarks(on: { click: (ids: string[]) => void; moved: () => void }) {
  let marks: Mark[] = [];
  let view: EditorView | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const refresh = () => {
    clearTimeout(timer);
    if (!view || view.isDestroyed) return;
    // Mid-word in an input method: when it's done. And never before the page's body is here (PageEditor).
    if (view.composing) return void (timer = setTimeout(refresh, 400));
    if (bindingOf(view.state)?.type.length) view.dispatch(view.state.tr.setMeta(key, true).setMeta("addToHistory", false));
  };

  const plugin = new Plugin<DecorationSet>({
    key,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, old, before) {
        // What came from the shared document is in it already; what's typed here isn't yet, so its marks move along until it is.
        if (tr.getMeta(key) || (tr.getMeta(ySyncPluginKey) as { isChangeOrigin?: boolean } | undefined)?.isChangeOrigin)
          return decorate(tr.doc, marks, bindingOf(before));
        return tr.docChanged ? old.map(tr.mapping, tr.doc) : old;
      },
    },
    view(v) {
      view = v;
      return {
        update(_v, before) {
          if (before.doc !== v.state.doc) {
            on.moved();
            if (marks.length && key.getState(v.state) !== key.getState(before)) {
              clearTimeout(timer);
              timer = setTimeout(refresh, 400);
            }
          } else if (key.getState(v.state) !== key.getState(before)) on.moved();
        },
        destroy() {
          clearTimeout(timer);
          view = null;
        },
      };
    },
    props: {
      decorations: (state) => key.getState(state),
      handleClick(v, pos, e) {
        if (!(e.target instanceof Element) || !v.state.selection.empty) return false;
        const target = e.target.closest(".kv-commented, .kv-commented-block");
        const suggested: string[] = [];
        for (let el = e.target.closest<HTMLElement>("[data-sg]"); el && v.dom.contains(el); el = el.parentElement?.closest<HTMLElement>("[data-sg]") ?? null)
          if (!suggested.includes(el.dataset.sg!)) suggested.push(el.dataset.sg!);
        if (!target) {
          if (suggested.length) on.click(suggested);
          return false;
        }
        // Several on the same words: the shortest first, the one you'd mean.
        const found = key.getState(v.state)!.find(pos, pos).filter((d) => target.classList.contains(markClass((d.spec as { id: string }).id)));
        const ids = found.map((d) => d.spec as { id: string; size: number }).sort((a, b) => a.size - b.size);
        if (ids.length || suggested.length) on.click([...suggested, ...ids.map((s) => s.id)]);
        return false;
      },
    },
  });

  return {
    extension: createExtension(() => ({ key: "kvComments", prosemirrorPlugins: [plugin] }))(),
    show(next: Mark[]) {
      if (JSON.stringify(next) === JSON.stringify(marks)) return;
      marks = next;
      refresh();
    },
  };
}

// ── Starting a comment ──

/** On the selected text, or null with none selected. */
export function draftFromSelection(editor: Editor): CommentDraft | null {
  const { state } = editor.prosemirrorView;
  const { from, to, empty } = state.selection;
  const quote = empty ? "" : quoteOf(state.doc, from, to);
  if (!quote) return null;
  return { ...draftOn(state, from, to), quote: quote.slice(0, 500), blockId: blockAt(state.doc, from) };
}

/** On whole blocks: their words, or the block itself when it has none. */
export function draftFromBlocks(editor: Editor, blocks: EditorBlock[]): CommentDraft | null {
  const { state } = editor.prosemirrorView;
  let from = -1;
  let to = -1;
  const ids = new Set(blocks.map((b) => b.id));
  state.doc.descendants((n, pos) => {
    const content = n.type.name === "blockContainer" && ids.has(String(n.attrs.id)) ? n.firstChild : null;
    if (!content) return true;
    if (from < 0) from = pos + 2;
    to = pos + 1 + content.nodeSize - 1;
    return true;
  });
  const first = blocks[0];
  if (!first) return null;
  const quote = from < to ? quoteOf(state.doc, from, to) : "";
  if (!quote) return { blockId: first.id, quote: null, anchor: null };
  return { ...draftOn(state, from, to), quote: quote.slice(0, 500), blockId: first.id };
}

/** The range without the space around it. */
function draftOn(state: EditorState, from: number, to: number): { anchor: string | null } {
  const { text, at } = lettersIn(state.doc, from, to);
  const start = text.length - text.trimStart().length;
  const end = text.trimEnd().length - 1;
  return { anchor: anchorFor(state, at[start]!, at[end]! + 1) };
}

function blockAt(doc: PmNode, pos: number): string | null {
  const $pos = doc.resolve(pos);
  for (let d = $pos.depth; d > 0; d--) if ($pos.node(d).type.name === "blockContainer") return String($pos.node(d).attrs.id);
  return null;
}
