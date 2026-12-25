import { createExtension } from "@blocknote/core";
import { Fragment, Slice, type Node as PmNode } from "prosemirror-model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "prosemirror-state";
import { Transform } from "prosemirror-transform";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import { ySyncPluginKey, yUndoPluginKey } from "y-prosemirror";
import type * as Y from "yjs";
import { SUGGEST_MARKS, readFlags, resolveSuggestions, writeFlags } from "../../shared/suggestions.ts";
import { markClass } from "./suggestStyles";
import { TRACKED, linesOf, track } from "./suggestTrack";

// ── Suggested edits in the editor ────────────────────────────────────────────
// One editor's part of it: turning edits into suggestions while suggesting
// (suggestTrack.ts does the work), drawing what's suggested about whole lines
// (text draws itself, suggestStyles.ts), and accepting or rejecting.

export interface SuggestingOptions {
  /** Edits are suggestions now. */
  on: () => boolean;
  /** One this person is making. */
  mine: (id: string) => boolean;
  /** A new one was just begun, in this block. */
  started: (id: string, blockId: string | null) => void;
  /** An edit that can't be a suggestion was undone. */
  refused: () => void;
}

const key = new PluginKey<DecorationSet>("kv-suggesting");

const memo = new WeakMap<PmNode, boolean>();
/** Is anything suggested in here? */
export function hasSuggested(node: PmNode): boolean {
  const known = memo.get(node);
  if (known !== undefined) return known;
  let found = !!node.attrs.suggest || node.marks.some((m) => (SUGGEST_MARKS as readonly string[]).includes(m.type.name));
  for (let i = 0; i < node.childCount && !found; i++) found = hasSuggested(node.child(i));
  memo.set(node, found);
  return found;
}

const fromElsewhere = (tr: Transaction) => {
  const y = tr.getMeta(ySyncPluginKey) as { isChangeOrigin?: boolean; snapshot?: unknown } | undefined;
  return !!y && (y.isChangeOrigin || "snapshot" in y);
};

/** A line break that's suggested, drawn where the line before it ends. */
function breakMark(id: string, op: "add" | "del"): HTMLElement {
  const el = document.createElement("span");
  el.className = `kv-sg-break is-${op} ${markClass(id)}`;
  el.dataset.sg = id;
  el.contentEditable = "false";
  el.textContent = "⏎";
  return el;
}

function decorate(doc: PmNode): DecorationSet {
  if (!hasSuggested(doc)) return DecorationSet.empty;
  const out: Decoration[] = [];
  const { lines } = linesOf(doc);
  lines.forEach((l, i) => {
    const from = l.pos + 1;
    const to = from + l.content.nodeSize;
    const draw = (id: string, kind: string) => out.push(Decoration.node(from, to, { class: `${kind} ${markClass(id)}`, "data-sg": id }));
    for (const op of ["add", "del"] as const) {
      const id = l.flags[op];
      if (!id) continue;
      if (!l.text) draw(id, `kv-sg-block is-${op}`);
      else out.push(Decoration.node(from, to, { class: `kv-sg-line is-${op}` }));
      const before = l.text ? lines[i - 1] : undefined; // a picture or a table shows it by itself
      if (before?.text) out.push(Decoration.widget(before.pos + 1 + before.content.nodeSize - 1, () => breakMark(id, op), { side: 1, key: `${op}-${id}-${l.id}`, ignoreSelection: true }));
    }
    if (l.flags.type) draw(l.flags.type.id, "kv-sg-type");
    if (l.text)
      l.content.forEach((n, offset) => {
        const s = String(n.attrs.suggest ?? "");
        if (s) out.push(Decoration.node(from + 1 + offset, from + 1 + offset + n.nodeSize, { class: `kv-sg ${s[0] === "+" ? "kv-sg-add" : "kv-sg-del"} ${markClass(s.slice(1))}`, "data-sg": s.slice(1) }));
      });
  });
  return DecorationSet.create(doc, out);
}

/**
 * Edits made for real around suggestions: a line split in two doesn't copy
 * them, one that's moved keeps them, and typing in deleted text isn't deleted.
 */
function tidy(old: EditorState, now: EditorState): Transaction | null {
  if (!hasSuggested(old.doc) && !hasSuggested(now.doc)) return null;
  const tr = now.tr;
  const before = new Map(linesOf(old.doc).lines.map((l) => [l.id, l]));
  const lines = linesOf(now.doc).lines;
  for (const l of lines) {
    const was = before.get(l.id);
    if (was) {
      if (was.node.attrs.suggest && !l.node.attrs.suggest) tr.setNodeAttribute(l.pos, "suggest", was.node.attrs.suggest);
    } else if (l.node.attrs.suggest) {
      const { add } = l.flags;
      tr.setNodeAttribute(l.pos, "suggest", add && l.content.content.size ? writeFlags({ add }) : null);
    }
  }
  const start = old.doc.content.findDiffStart(now.doc.content);
  if (start !== null) {
    const { a, b } = old.doc.content.findDiffEnd(now.doc.content)!;
    // Letters put in, none taken out.
    if (a <= start && b > start && now.doc.resolve(start).sameParent(now.doc.resolve(b))) tr.removeMark(start, b, now.schema.marks.suggestDel);
  }
  return tr.steps.length ? tr.setMeta(TRACKED, true) : null;
}

/** Pasted text is plain text: what it adds without what it takes out, unless that's all there is. */
export function pasteable(slice: Slice): Slice {
  const has = (f: Fragment): boolean => {
    let found = false;
    f.forEach((n) => void (found ||= hasSuggested(n)));
    return found;
  };
  if (!has(slice.content)) return slice;
  const gone = (n: PmNode) => n.marks.some((m) => m.type.name === "suggestDel") || String(n.attrs.suggest ?? "").startsWith("-");
  let live = false;
  slice.content.descendants((n) => void (live ||= n.isInline && !gone(n)));
  const clean = (f: Fragment): Fragment => {
    const out: PmNode[] = [];
    f.forEach((n) => {
      if (live && n.isInline && gone(n)) return;
      const marks = n.marks.filter((m) => !(SUGGEST_MARKS as readonly string[]).includes(m.type.name));
      if (n.isText) out.push(n.mark(marks));
      else out.push(n.type.create("suggest" in n.attrs ? { ...n.attrs, suggest: null } : n.attrs, clean(n.content), marks));
    });
    return Fragment.fromArray(out);
  };
  const content = clean(slice.content);
  return new Slice(content, slice.openStart, slice.openEnd);
}

export function suggesting(o: SuggestingOptions) {
  let view: EditorView | null = null;
  // Writing in an input method: the text as it was, until the word is done.
  let pending: Pick<EditorState, "doc" | "selection"> | null = null;

  // Made in this editor since it was opened.
  const begun = new Set<string>();
  const rewrite = (old: Pick<EditorState, "doc" | "selection">, now: EditorState): Transaction | null => {
    let made: string | null = null;
    const tr = now.tr;
    const done = track(old, now, tr, {
      mine: (id) => begun.has(id) || o.mine(id),
      newId: () => {
        begun.add((made = crypto.randomUUID()));
        return made;
      },
    });
    if (!done) return null;
    if (done === "refused") queueMicrotask(o.refused);
    else if (made) queueMicrotask(() => made && o.started(made, done.line));
    // What's typed next is more of it. Marked as it goes in, not after: a rule such as **bold** only
    // runs when the letter that completes it was left as typed.
    const { $from, empty } = tr.selection;
    const add = $from.nodeBefore?.marks.find((m) => m.type.name === "suggestAdd" && (begun.has(String(m.attrs.stringValue)) || o.mine(String(m.attrs.stringValue))));
    if (empty && add) tr.setStoredMarks(add.addToSet(now.storedMarks ?? $from.marks()));
    return tr.steps.length || tr.selectionSet || tr.storedMarksSet ? tr.setMeta(TRACKED, true) : null;
  };
  const flush = () => {
    if (!view || view.isDestroyed || view.composing || !pending) return;
    const old = pending;
    pending = null;
    const tr = rewrite(old, view.state);
    if (tr) view.dispatch(tr);
  };

  /** Someone else's edit while a word is being written: that's not part of it. */
  const rebase = (now: EditorState) => {
    if (!pending) return;
    const id = linesOf(pending.doc).lines.find((l) => pending!.selection.from > l.pos && pending!.selection.from <= l.pos + 1 + l.content.nodeSize);
    const here = id && linesOf(now.doc).lines.find((l) => l.id === id.id);
    pending = here ? { doc: new Transform(now.doc).replaceWith(here.pos + 1, here.pos + 1 + here.content.nodeSize, id.content).doc, selection: pending.selection } : null;
  };

  /** Backspace and Delete go over what's deleted already, to the letter that isn't. */
  const skip = (v: EditorView, back: boolean) => {
    const { selection, doc } = v.state;
    if (!selection.empty || !(selection instanceof TextSelection) || !hasSuggested(doc)) return;
    const { lines } = linesOf(doc);
    let i = lines.findIndex((l) => l.text && selection.from >= l.pos + 2 && selection.from <= l.pos + 2 + l.content.content.size);
    if (i < 0) return;
    let pos = selection.from;
    for (;;) {
      const l = lines[i]!;
      const $pos = doc.resolve(pos);
      const n = back ? $pos.nodeBefore : $pos.nodeAfter;
      if (n && (n.marks.some((m) => m.type.name === "suggestDel") || String(n.attrs.suggest ?? "").startsWith("-"))) {
        pos += back ? -n.nodeSize : n.nodeSize;
        continue;
      }
      const next = lines[back ? i - 1 : i + 1];
      if (n || !next?.text || !(back ? l : next).flags.del) break;
      i += back ? -1 : 1;
      pos = back ? next.pos + 2 + next.content.content.size : next.pos + 2;
    }
    if (pos !== selection.from) v.dispatch(v.state.tr.setSelection(TextSelection.create(doc, pos)));
  };

  const plugin = new Plugin<DecorationSet>({
    key,
    state: {
      init: (_, state) => decorate(state.doc),
      apply: (tr, old) => (tr.docChanged ? decorate(tr.doc) : old),
    },
    view(v) {
      view = v;
      return { destroy: () => void (view = null) };
    },
    appendTransaction(trs, old, now) {
      if (!trs.some((t) => t.docChanged) || trs.some((t) => t.getMeta(TRACKED))) return null;
      if (trs.some(fromElsewhere)) {
        rebase(now);
        return null;
      }
      if (!o.on()) return tidy(old, now);
      // Only what another plugin tidied up after an edit already seen.
      if (trs.every((t) => t.getMeta("appendedTransaction")) && !pending) return null;
      if (view?.composing) {
        pending ??= { doc: old.doc, selection: old.selection };
        return null;
      }
      const from = pending ?? old;
      pending = null;
      return rewrite(from, now);
    },
    props: {
      decorations: (state) => key.getState(state),
      transformPasted: (slice, v) => (v.dragging ? slice : pasteable(slice)),
      handleDOMEvents: {
        keydown(v, e) {
          if (o.on() && !e.isComposing && (e.key === "Backspace" || e.key === "Delete")) skip(v, e.key === "Backspace");
          return false;
        },
        compositionend() {
          setTimeout(flush, 30);
          return false;
        },
        blur() {
          setTimeout(flush, 0);
          return false;
        },
      },
    },
  });

  return {
    extension: createExtension(() => ({ key: "kvSuggesting", prosemirrorPlugins: [plugin] }))(),
    /** Suggesting is turned off: write down what's still being typed, and don't mark what comes next. */
    stop() {
      flush();
      if (view && !view.isDestroyed && view.state.storedMarks) view.dispatch(view.state.tr.setStoredMarks(null));
    },
    /** Accept or reject suggestions (null: every one); ⌘Z brings them back. */
    resolve(fragment: Y.XmlFragment, ids: ReadonlySet<string> | null, accept: boolean): string[] {
      const undo = view && (yUndoPluginKey.getState(view.state) as { undoManager?: Y.UndoManager } | undefined)?.undoManager;
      undo?.stopCapturing();
      let found = new Set<string>();
      fragment.doc!.transact(() => void (found = resolveSuggestions(fragment, ids, accept)), ySyncPluginKey);
      undo?.stopCapturing();
      return [...found];
    },
  };
}

/** Is any suggested edit in what's selected, or in this block? */
export const flagsOf = (doc: PmNode, blockId: string) => {
  const l = linesOf(doc).lines.find((x) => x.id === blockId);
  return l ? readFlags(l.node.attrs.suggest) : {};
};
