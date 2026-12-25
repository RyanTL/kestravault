import { createBlockSpec, createExtension } from "@blocknote/core";
import type { DropCursorOptions } from "@blocknote/core/extensions";
import { Slice, type Node } from "prosemirror-model";
import { Plugin, type Transaction } from "prosemirror-state";
import { ReplaceAroundStep } from "prosemirror-transform";
import type { EditorView } from "prosemirror-view";
import { ySyncPluginKey } from "y-prosemirror";
import { isMac } from "./blockActions";
import type { Editor, EditorBlock } from "./schema";

// ── Columns ──────────────────────────────────────────────────────────────────
// Blocks side by side: a `columnList` holds two or more
// `column`s, and a column holds any blocks but columns.
//
//   • Taking the last block out of a column removes the column, and one column
//     left turns back into its blocks. Columns you left empty stay. (BlockNote's
//     own rule, `dissolve`, would drop those too.)
//   • Dragging a block past another's left or right edge (a blue upright line
//     shows) puts the two side by side, or adds a column.
//   • Dragging the gap between two columns resizes them.
//   • /2 columns … /5 columns, and "Turn into" on blocks already there.
//
// A column's `width` is its share next to the others (1 is an even one).

export const MAX_COLUMNS = 5;
/** No column gets narrower than this share of the two being resized. */
const MIN_SHARE = 0.12;

const ColumnList = createBlockSpec(
  { type: "columnList", propSchema: {}, content: "none", layoutOnly: true, children: { allow: ["column"], min: 2, dissolve: false } },
  {
    // The blocks in it have handles of their own.
    meta: { draggable: false },
    renderFrame: () => {
      const dom = document.createElement("div");
      dom.className = "kv-columns";
      return { dom, slot: dom };
    },
  },
);

const Column = createBlockSpec(
  {
    type: "column",
    propSchema: { width: { default: 1 } },
    content: "none",
    layoutOnly: true,
    children: { allow: "blocks", exclude: ["columnList"] },
    placeable: "namedOnly",
  },
  {
    // Enter on an empty line adds another, rather than leaving the columns.
    experimental_keyboard: { emptyChildEnter: "stay" },
    renderFrame: (block, editor) => {
      const dom = document.createElement("div");
      dom.className = "kv-column";
      const slot = document.createElement("div");
      const gap = document.createElement("div");
      gap.className = "kv-column-gap";
      gap.contentEditable = "false";
      gap.addEventListener("mousedown", (e) => startResize(e, dom, editor as unknown as Editor));
      dom.append(gap, slot);
      const size = (b: { props: { width: number } }) => dom.style.setProperty("flex-grow", String(share(b.props.width)));
      size(block);
      return {
        dom,
        slot,
        update: (b: { props: { width: number } }) => {
          size(b);
          return true;
        },
      };
    },
  },
);

export const columnBlocks = { columnList: ColumnList(), column: Column() };

const share = (width: unknown): number => (typeof width === "number" && width > 0 && Number.isFinite(width) ? width : 1);
const widthOf = (b: EditorBlock): number => share((b.props as { width?: unknown }).width);
const round = (n: number) => Math.round(n * 1000) / 1000;

// ── Resizing ─────────────────────────────────────────────────────────────────

/** Two neighbors' shares after the gap between them moved by `by` pixels. */
export function resized([left, right]: [number, number], [leftPx, rightPx]: [number, number], by: number): [number, number] {
  const px = leftPx + rightPx;
  const min = px * MIN_SHARE;
  const at = Math.min(px - min, Math.max(min, leftPx + by));
  const total = left + right;
  const l = round((total * at) / px);
  return [l, round(total - l)];
}

function startResize(e: MouseEvent, dom: HTMLElement, editor: Editor): void {
  const before = dom.previousElementSibling as HTMLElement | null;
  const [leftId, rightId] = [before?.dataset.id, dom.dataset.id];
  if (e.button !== 0 || !before || !leftId || !rightId || !editor.isEditable) return;
  const left = editor.getBlock(leftId) as EditorBlock | undefined;
  const right = editor.getBlock(rightId) as EditorBlock | undefined;
  if (!left || !right) return;
  e.preventDefault();
  e.stopPropagation(); // not the start of a text selection
  const shares: [number, number] = [widthOf(left), widthOf(right)];
  const px: [number, number] = [before.offsetWidth, dom.offsetWidth];
  let next = shares;
  // A rule rather than the columns' own style: the editor undoes changes made to its elements.
  const rule = document.head.appendChild(document.createElement("style"));
  const show = () => {
    const col = (id: string, grow: number) => `.kv-column[data-id="${CSS.escape(id)}"]{flex-grow:${grow} !important}`;
    rule.textContent = `${col(leftId, next[0])}${col(rightId, next[1])}.kv-column[data-id="${CSS.escape(rightId)}"]>.kv-column-gap{opacity:1 !important}*{cursor:col-resize !important;user-select:none !important}`;
  };
  show();
  const move = (m: MouseEvent) => {
    next = resized(shares, px, m.clientX - e.clientX);
    show();
  };
  const done = (save: boolean) => {
    removeEventListener("mousemove", move);
    removeEventListener("mouseup", up);
    removeEventListener("keydown", key, true);
    if (save && next !== shares && editor.getBlock(leftId) && editor.getBlock(rightId))
      editor.transact(() => {
        editor.updateBlock(leftId, { props: { width: next[0] } } as never);
        editor.updateBlock(rightId, { props: { width: next[1] } } as never);
      });
    rule.remove();
  };
  const up = () => done(true);
  const key = (k: KeyboardEvent) => {
    if (k.key !== "Escape") return;
    k.preventDefault();
    k.stopPropagation();
    done(false);
  };
  addEventListener("mousemove", move);
  addEventListener("mouseup", up);
  addEventListener("keydown", key, true);
}

// ── Making columns ───────────────────────────────────────────────────────────

/** The column a block is in, if any: columns don't nest. */
export function columnOf(editor: Editor, id: string): EditorBlock | undefined {
  let b = editor.getParentBlock(id) as EditorBlock | undefined;
  while (b && (b.type as string) !== "column") b = editor.getParentBlock(b.id) as EditorBlock | undefined;
  return b;
}

const hasColumns = (b: EditorBlock): boolean => (b.type as string) === "columnList" || (b.children as EditorBlock[]).some(hasColumns);

/** Can these become columns? Not inside a column, nor when they hold columns themselves. */
export const canColumn = (editor: Editor, blocks: EditorBlock[]): boolean =>
  blocks.length > 0 && blocks.every((b) => !columnOf(editor, b.id) && !hasColumns(b));

const list = (columns: unknown[][]) => ({
  type: "columnList",
  children: columns.map((children) => ({ type: "column", children: children.length ? children : [{ type: "paragraph" }] })),
});

/** `/3 columns`: that many empty columns in place of an empty line, or below the block. */
export function insertColumns(editor: Editor, blockId: string, count: number): void {
  const block = editor.getBlock(blockId) as EditorBlock | undefined;
  if (!block || !canColumn(editor, [block])) return;
  const empty = block.type === "paragraph" && Array.isArray(block.content) && !block.content.length && !block.children.length;
  const columns = list(Array.from({ length: count }, () => [])) as never;
  editor.transact(() => {
    const made = empty ? editor.replaceBlocks([blockId], [columns]).insertedBlocks : editor.insertBlocks([columns], blockId, "after");
    const first = (made[0] as unknown as EditorBlock | undefined)?.children[0]?.children[0];
    if (first) editor.setTextCursorPosition(first.id, "start");
  });
}

/** "Turn into columns": one block goes in the first of `count`, several in a column each. */
export function turnIntoColumns(editor: Editor, blocks: EditorBlock[], count = blocks.length): void {
  if (!canColumn(editor, blocks) || count < 2) return;
  const columns = Array.from({ length: Math.max(count, blocks.length) }, (_, i) => (blocks[i] ? [blocks[i]] : []));
  const at = editor.getTextCursorPosition().block.id;
  editor.transact(() => {
    editor.replaceBlocks(
      blocks.map((b) => b.id),
      [list(columns)] as never,
    );
    if (editor.getBlock(at)) editor.setTextCursorPosition(at, "end");
  });
}

/** Where a drag past a block's edge would put what's dragged: beside a block, or beside a column. */
export interface ColumnDrop {
  id: string;
  side: "left" | "right";
}

/** Put blocks in a new column beside `drop.id` (taking them from where they are, when they're on this page). */
export function dropInColumn(editor: Editor, dragged: EditorBlock[], drop: ColumnDrop): void {
  const target = editor.getBlock(drop.id) as EditorBlock | undefined;
  if (!target) return;
  // The new column first, held open by an empty line; then the blocks leave their old place for it.
  const placeholder = { type: "paragraph" };
  const inColumns = (target.type as string) === "column";
  const siblings = inColumns ? ((editor.getParentBlock(target.id)?.children ?? []) as EditorBlock[]) : [];
  const average = siblings.reduce((sum, c) => sum + widthOf(c), 0) / (siblings.length || 1);
  editor.transact(() => {
    let held: string | undefined;
    if (inColumns) {
      const column = { type: "column", props: { width: round(average) || 1 }, children: [placeholder] };
      const [made] = editor.insertBlocks([column] as never, target.id, drop.side === "left" ? "before" : "after");
      held = made?.children[0]?.id;
    } else {
      const pair = drop.side === "left" ? [[placeholder], [target]] : [[target], [placeholder]];
      const [made] = editor.replaceBlocks([target.id], [list(pair)] as never).insertedBlocks;
      held = made?.children[drop.side === "left" ? 0 : 1]?.children[0]?.id;
    }
    const here = dragged.filter((b) => editor.getBlock(b.id)).map((b) => b.id);
    if (here.length) editor.removeBlocks(here);
    if (held) editor.replaceBlocks([held], dragged as never);
    const first = dragged[0];
    if (first && Array.isArray(first.content) && editor.getBlock(first.id)) editor.setTextCursorPosition(first.id, "end");
  });
}

// ── Emptied columns ──────────────────────────────────────────────────────────

const emptyLine = (n: Node | null): boolean => n?.childCount === 1 && n.firstChild!.type.name === "paragraph" && !n.firstChild!.content.size;

/** Each column's blocks by id, for every row of columns that `within` has. */
function columnsIn(doc: Node): { pos: number; list: Node }[] {
  const out: { pos: number; list: Node }[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "columnList") out.push({ pos, list: node });
    return !node.isTextblock && node.type.name !== "columnList";
  });
  return out;
}

/** Remove the columns whose last block was just taken out (the editor filled them with a new empty line). */
export function tidyColumns(before: Node, tr: Transaction): Transaction | null {
  const had = new Map<string, Set<string>>();
  const rows = new Map<string, string[]>();
  for (const { list } of columnsIn(before)) {
    const columns: string[] = [];
    rows.set(String(list.attrs.id), columns);
    list.forEach((column) => {
      columns.push(String(column.attrs.id));
      const ids = new Set<string>();
      column.forEach((b) => ids.add(String(b.attrs.id)));
      had.set(String(column.attrs.id), ids);
    });
  }
  if (!had.size) return null;
  let changed = false;
  for (const { pos, list } of columnsIn(tr.doc).reverse()) {
    const kept: Node[] = [];
    const now = new Set<string>();
    list.forEach((column) => void now.add(String(column.attrs.id)));
    // A drag takes the whole column out, and the editor puts a new blank one back.
    const lost = rows.get(String(list.attrs.id))?.some((id) => !now.has(id));
    list.forEach((column) => {
      const ids = had.get(String(column.attrs.id)) ?? (lost ? new Set<string>() : undefined);
      const emptied = !!ids && column.childCount === 1 && emptyLine(column.firstChild) && !ids.has(String(column.firstChild!.attrs.id));
      if (!emptied) kept.push(column);
    });
    if (kept.length === list.childCount) continue;
    changed = true;
    // Back to front within the row, so positions ahead stay put.
    if (kept.length >= 2) {
      let at = pos + list.nodeSize - 1;
      for (let i = list.childCount - 1; i >= 0; i--) {
        const column = list.child(i);
        at -= column.nodeSize;
        if (!kept.includes(column)) tr.delete(at, at + column.nodeSize);
      }
    } else if (kept.length) {
      const only = kept[0]!;
      let start = pos + 1;
      for (let i = 0; list.child(i) !== only; i++) start += list.child(i).nodeSize;
      tr.step(new ReplaceAroundStep(pos, pos + list.nodeSize, start + 1, start + only.nodeSize - 1, Slice.empty, 0));
    } else tr.replaceWith(pos, pos + list.nodeSize, list.firstChild!.content);
  }
  return changed ? tr : null;
}

/** Backspace on a column's only, empty line removes the column, the cursor going to what's before it. */
function backspaceColumn(editor: Editor): boolean {
  const { block } = editor.getTextCursorPosition() as { block: EditorBlock };
  const column = columnParent(editor, block.id);
  const row = column && (editor.getParentBlock(column.id) as EditorBlock | undefined);
  if (!row || column.children.length !== 1 || block.type !== "paragraph" || !Array.isArray(block.content) || block.content.length || block.children.length) return false;
  if (!editor.prosemirrorState.selection.empty) return false;
  const columns = row.children as EditorBlock[];
  const at = columns.findIndex((c) => c.id === column.id);
  let to: EditorBlock | undefined = at > 0 ? (columns[at - 1]!.children.at(-1) as EditorBlock) : (editor.getPrevBlock(row.id) as EditorBlock | undefined);
  while (to?.children.length) to = to.children.at(-1) as EditorBlock;
  to ??= columns[at + 1]?.children[0] as EditorBlock | undefined;
  editor.transact(() => {
    if (to) editor.setTextCursorPosition(to.id, "end");
    editor.removeBlocks([block.id]);
  });
  return true;
}

const columnParent = (editor: Editor, id: string) => {
  const parent = editor.getParentBlock(id) as EditorBlock | undefined;
  return (parent?.type as string) === "column" ? parent : undefined;
};

// ── Dragging to an edge ──────────────────────────────────────────────────────

/** How far left of a block the pointer goes before it means "beside it": past the ⋮⋮ handle, where every drag starts. */
const LEFT_OF = 32;

interface Box {
  id: string;
  left: number;
  right: number;
}

/** What an x over a block (or a row of columns) means: beside which one, or null for above/below as usual. */
export function edgeAt(x: number, boxes: Box[], columns: boolean): ColumnDrop | null {
  const first = boxes[0];
  const last = boxes.at(-1);
  if (!first || !last) return null;
  if (x < first.left - LEFT_OF) return { id: first.id, side: "left" };
  if (x >= last.right - 4) return { id: last.id, side: "right" };
  if (columns)
    for (let i = 0; i + 1 < boxes.length; i++) {
      // The next column's own handles take up the rest of the gap.
      if (x >= boxes[i]!.right - 4 && x < Math.max(boxes[i]!.right + 8, boxes[i + 1]!.left - LEFT_OF)) return { id: boxes[i]!.id, side: "right" };
    }
  return null;
}

/** Blocks being dragged by ⋮⋮ (not text), from this editor or another. */
function draggedBlocks(editor: Editor, view: EditorView): EditorBlock[] {
  const slice = view.dragging?.slice;
  if (!slice || slice.openStart > 0) return [];
  const ids: string[] = [];
  slice.content.forEach((n) => ids.push(String(n.attrs.id ?? "")));
  return ids.map((id) => editor.getBlock(id) as EditorBlock | undefined).filter((b): b is EditorBlock => !!b);
}

/** The drop cursor (blue lines) and the upright one beside a block, with what a drop there does. */
export function columnDrops(): { dropCursor: DropCursorOptions; extension: ReturnType<ReturnType<typeof dropExtension>> } {
  // The pointer itself: outside the text, the editor only hears of it moved onto the text's edge.
  const pointer = { x: 0, y: 0 };
  let drop: ColumnDrop | null = null;
  const dropCursor: DropCursorOptions = {
    width: 4,
    color: "rgba(35, 131, 226, 0.43)",
    hooks: {
      computeDropPosition: ({ editor, view, defaultPosition }) => {
        const ed = editor as unknown as Editor;
        drop = null;
        const dragged = draggedBlocks(ed, view);
        if (!dragged.length || dragged.some(hasColumns)) return defaultPosition;
        const root = view.dom.querySelector(".bn-block-group");
        const row = [...(root?.children ?? [])].find((el) => {
          const r = el.getBoundingClientRect();
          return pointer.y >= r.top && pointer.y < r.bottom;
        });
        if (!(row instanceof HTMLElement)) return defaultPosition;
        const columns = row.classList.contains("kv-columns");
        const els = columns ? ([...row.querySelectorAll(":scope > .kv-column")] as HTMLElement[]) : [row];
        const boxes = els.map((el) => ({ el, ...pick(el.getBoundingClientRect()), id: el.dataset.id ?? "" }));
        // On a phone columns are stacked: there's no beside.
        if (columns && boxes.length > 1 && boxes[1]!.left < boxes[0]!.right) return defaultPosition;
        const at = edgeAt(pointer.x, boxes, columns);
        if (!at?.id || (dragged.length === 1 && dragged[0]!.id === at.id) || dragged.some((b) => b.id === at.id)) return defaultPosition;
        const el = boxes.find((b) => b.id === at.id)!.el;
        const pos = view.posAtDOM(el, 0) - 1;
        const node = positionOf(view, at.id, pos);
        if (node === null) return defaultPosition;
        drop = at;
        return { pos: node, orientation: at.side === "left" ? "block-vertical-left" : "block-vertical-right" };
      },
    },
  };
  return { dropCursor, extension: dropExtension(pointer, () => drop, () => (drop = null))() };
}

const pick = (r: DOMRect) => ({ left: r.left, right: r.right });

/** The position right before the block with this id. */
function positionOf(view: EditorView, id: string, guess: number): number | null {
  if (guess >= 0 && view.state.doc.nodeAt(guess)?.attrs.id === id) return guess;
  let found: number | null = null;
  view.state.doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.attrs.id === id) found = pos;
    return !node.isTextblock;
  });
  return found;
}

const dropExtension = (pointer: { x: number; y: number }, current: () => ColumnDrop | null, clear: () => void) =>
  createExtension(({ editor }) => ({
    key: "columnDrop",
    runsBefore: ["dropCursor"],
    keyboardShortcuts: { Backspace: () => backspaceColumn(editor as unknown as Editor) },
    prosemirrorPlugins: [
      new Plugin({
        appendTransaction: (trs, before, after) => {
          // Only edits made here: another device's (and undo) already come tidied.
          if (!trs.some((t) => t.docChanged) || trs.some((t) => t.getMeta(ySyncPluginKey))) return null;
          return tidyColumns(before.doc, after.tr);
        },
        props: {
          // Blocks from another editor (into or out of a synced block) are only added here: "moving" them would
          // first delete what's selected in this one, and they'd have no place left to land.
          dragCopies: (event) => {
            const view = editor.prosemirrorView;
            const slice = view.dragging?.slice;
            if (slice?.size && !slice.openStart && !draggedBlocks(editor as unknown as Editor, view).length) return true;
            return isMac() ? event.altKey : event.ctrlKey;
          },
          handleDrop: (view) => {
            const drop = current();
            clear();
            if (!drop) return false;
            const ed = editor as unknown as Editor;
            const dragged = draggedBlocks(ed, view);
            if (!dragged.length || !ed.getBlock(drop.id)) return false;
            dropInColumn(ed, dragged, drop);
            return true;
          },
        },
      }),
    ],
    mount: ({ signal, root }) => {
      const over = (e: Event) => {
        if (!e.isTrusted) return; // the editor's own copy, moved onto the text
        ({ clientX: pointer.x, clientY: pointer.y } = e as DragEvent);
      };
      root.addEventListener("dragover", over, { capture: true, signal });
      root.addEventListener("dragend", clear, { signal });
    },
  }));
