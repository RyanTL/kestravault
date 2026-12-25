import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createExtension } from "@blocknote/core";
import { TableHandlesExtension } from "@blocknote/core/extensions";
import { TableHandlesController, useBlockNoteEditor, useExtension, useExtensionState, type TableHandleProps } from "@blocknote/react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, CircleX, Copy, GripVertical, PaintRoller, PanelLeft, PanelTop, TableCellsMerge, TableCellsSplit, Trash2 } from "lucide-react";
import { Plugin } from "prosemirror-state";
import { CellSelection, TableMap } from "prosemirror-tables";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type * as Y from "yjs";
import { yUndoPluginKey } from "y-prosemirror";
import { useIsTouch } from "../mobile";
import { BlockActionsMenu, type MenuRow, type MenuSection } from "./BlockActionsMenu";
import { BLOCK_COLORS, colorLabel, lastColor, rememberColor, type BlockColor } from "./blockActions";
import { swatch } from "./blockIcons";
import type { Editor } from "./schema";
import { cellPos, cellsIn, duplicateAt, insertAt, mergeIn, putTable, removeAt, tableAt, unmergeIn, type Grid, type Rect, type Side, type TableAt } from "./tableGrid";

// ── tools on a simple table ─────────────────────────────────────────
// The cell with the cursor, or the ones selected, have a blue frame, and a dot
// on its right edge opens their menu: color, clear, merge. The grips over a
// column and beside a row open theirs, and drag it (BlockNote's own dragging).

const listeners = new Set<() => void>();

const frame = new Plugin({
  view: () => ({ update: () => queueMicrotask(() => listeners.forEach((fn) => fn())) }),
  props: {
    decorations(state) {
      const at = tableAt(state);
      if (!at) return null;
      const { rect } = at;
      return DecorationSet.create(
        state.doc,
        cellsIn(at.grid, rect).map((c) => {
          const pos = cellPos(at.table, at.pos, c.row, c.col);
          const sides = [c.row === rect.top && "t", c.row + c.rows === rect.bottom && "b", c.col === rect.left && "l", c.col + c.cols === rect.right && "r"];
          return Decoration.node(pos, pos + c.node.nodeSize, { class: ["kv-cell", ...sides.filter(Boolean).map((s) => `kv-cell-${s}`)].join(" ") });
        }),
      );
    },
  },
});
/** The frame around the chosen cells. */
export const TableCells = createExtension(() => ({ key: "kvTableCells", prosemirrorPlugins: [frame] }));

const ico = { size: 16, strokeWidth: 1.7 };

/** The table as `change` makes it, as one step to undo. */
function change(view: EditorView, at: TableAt, cursor: { row: number; col: number }, make: (g: Grid) => Grid | null): void {
  const undo = (yUndoPluginKey.getState(view.state) as { undoManager?: Y.UndoManager } | undefined)?.undoManager;
  undo?.stopCapturing();
  const next = make(at.grid);
  const { tr } = view.state;
  if (next) view.dispatch(putTable(tr, at.pos, at.table, next, cursor));
  else view.dispatch(tr.delete(at.pos - 1, at.pos + at.table.nodeSize + 1)); // its last row or column: the block with it
  undo?.stopCapturing();
}

const emptied = (rect: Rect) => (g: Grid): Grid => {
  const cells = cellsIn(g, rect);
  return { ...g, cells: g.cells.map((c) => (cells.includes(c) ? { ...c, node: c.node.type.create(c.node.attrs, c.node.type.createAndFill()!.content) } : c)) };
};
const colored = (rect: Rect, color: BlockColor) => (g: Grid): Grid => {
  const cells = cellsIn(g, rect);
  return { ...g, cells: g.cells.map((c) => (cells.includes(c) ? { ...c, node: c.node.type.create({ ...c.node.attrs, [color.on]: color.color }, c.node.content) } : c)) };
};

function colorRow(at: TableAt, set: (c: BlockColor) => void): MenuRow {
  const cells = cellsIn(at.grid, at.rect);
  const last = lastColor();
  const row = (c: BlockColor): MenuRow => ({
    id: `${c.on}-${c.color}`,
    label: colorLabel(c),
    icon: swatch(c),
    checked: cells.every((x) => ((x.node.attrs[c.on] as string | undefined) ?? "default") === c.color) || undefined,
    run: () => {
      rememberColor(c);
      set(c);
    },
  });
  const sections: MenuSection[] = [
    { label: "Last used", repeats: true, rows: [{ ...row(last), id: "last-color", checked: undefined }] },
    ...(["textColor", "backgroundColor"] as const).map((on) => ({
      label: on === "textColor" ? "Text color" : "Background color",
      rows: BLOCK_COLORS.map((color) => row({ on, color })),
    })),
  ];
  return { id: "color", label: "Color", icon: <PaintRoller {...ico} />, sections };
}

function rowsOf(view: EditorView, table: TableAt, { side, index = 0 }: Open): MenuRow[] {
  const { rows, cols } = table.grid;
  // The frame goes around the whole of any merged cell in a row; the row's own actions are for that row.
  const rect = side === "row" ? { left: 0, right: cols, top: index, bottom: index + 1 } : side === "column" ? { left: index, right: index + 1, top: 0, bottom: rows } : table.rect;
  const at = { ...table, rect };
  const start = { row: rect.top, col: rect.left };
  const act = (make: (g: Grid) => Grid | null, cursor = start) => () => change(view, at, cursor, make);
  const color = colorRow(at, (c) => act(colored(rect, c))());
  const clear: MenuRow = { id: "clear", label: "Clear contents", icon: <CircleX {...ico} />, run: act(emptied(rect)) };
  if (side === "cells") {
    const cells = cellsIn(at.grid, rect);
    const merge: MenuRow[] = cells.length > 1 ? [{ id: "merge", label: "Merge cells", icon: <TableCellsMerge {...ico} />, run: act((g) => mergeIn(g, rect)) }] : [];
    const unmerge: MenuRow[] = cells.some((c) => c.rows > 1 || c.cols > 1)
      ? [{ id: "unmerge", label: "Unmerge cells", icon: <TableCellsSplit {...ico} />, run: act((g) => unmergeIn(g, rect)) }]
      : [];
    return [color, clear, ...merge, ...unmerge];
  }
  const isRow = side === "row";
  const place = (i: number) => (isRow ? { row: i, col: 0 } : { row: 0, col: i });
  const head = isRow ? "headRows" : "headCols";
  const header: MenuRow[] =
    index === 0
      ? [
          {
            id: "header",
            label: isRow ? "Header row" : "Header column",
            icon: isRow ? <PanelTop {...ico} /> : <PanelLeft {...ico} />,
            checked: at.grid[head] > 0,
            run: act((g) => ({ ...g, [head]: g[head] ? 0 : 1 })),
          },
        ]
      : [];
  const [Before, After] = isRow ? [ArrowUp, ArrowDown] : [ArrowLeft, ArrowRight];
  return [
    ...header,
    color,
    { id: "before", label: isRow ? "Insert above" : "Insert left", icon: <Before {...ico} />, run: act((g) => insertAt(g, side, index), place(index)) },
    { id: "after", label: isRow ? "Insert below" : "Insert right", icon: <After {...ico} />, run: act((g) => insertAt(g, side, index + 1), place(index + 1)) },
    { id: "duplicate", label: "Duplicate", icon: <Copy {...ico} />, run: act((g) => duplicateAt(g, side, index), place(index + 1)) },
    clear,
    { id: "delete", label: "Delete", icon: <Trash2 {...ico} />, run: act((g) => removeAt(g, side, index), place(Math.min(index, (isRow ? rows : cols) - 2))) },
  ];
}

interface Open {
  side: Side | "cells";
  /** Which row or column. */
  index?: number;
  anchor: DOMRect;
}

/** Whose menu is open. */
const OpenMenu = createContext<Open["side"] | null>(null);

/** `off` leaves a table as it is: a page that can only be read, or suggested on. */
export function TableTools({ editor, off }: { editor: Editor; off?: boolean }) {
  const [open, setOpen] = useState<Open | null>(null);
  const touch = useIsTouch();
  const show = useRef(setOpen);
  // One component for good: BlockNote would draw a new one from scratch each time.
  const [Grip] = useState(() => function TableGrip(props: TableHandleProps) {
    return <Handle {...props} onOpen={(o) => show.current(o)} />;
  });
  const handles = useExtension(TableHandlesExtension, { editor: editor as never });
  const view = editor.prosemirrorView;

  useEffect(() => {
    if (!open) return;
    view.dom.toggleAttribute("data-cells-held", true);
    handles.freezeHandles();
    return () => {
      view.dom.removeAttribute("data-cells-held");
      handles.unfreezeHandles();
    };
  }, [open, view, handles]);

  if (off) return null;
  const at = open && tableAt(view.state);
  const rows = at ? rowsOf(view, at, open) : [];
  const run = (id: string) => rows.find((r) => r.id === id)?.run?.();
  return (
    <OpenMenu.Provider value={open?.side ?? null}>
      <TableHandlesController tableHandle={Grip} tableCellHandle={NoCellHandle} />
      <CellDot editor={editor} touch={touch} menu={open?.side ?? null} onOpen={setOpen} />
      {open && at && (
        <BlockActionsMenu
          anchor={open.anchor}
          under
          plain={open.side === "cells"}
          sheet={touch}
          title={open.side === "row" ? "Row" : open.side === "column" ? "Column" : cellsIn(at.grid, at.rect).length > 1 ? "Cells" : "Cell"}
          sections={[{ rows }]}
          onShortcut={(action) => action === "duplicate" && run("duplicate")}
          onDelete={() => run(open.side === "cells" ? "clear" : "delete")}
          onClose={() => {
            setOpen(null);
            editor.focus();
          }}
        />
      )}
    </OpenMenu.Provider>
  );
}
const NoCellHandle = () => null;

/** The grip over a column or beside a row. A click selects it and opens its menu; a drag moves it. */
function Handle({ orientation, hideOtherElements, onOpen }: TableHandleProps & { onOpen: (o: Open) => void }) {
  const editor = useBlockNoteEditor();
  const handles = useExtension(TableHandlesExtension);
  const state = useExtensionState(TableHandlesExtension);
  const open = useContext(OpenMenu) === orientation;
  const [dragging, setDragging] = useState(false);
  if (!state || state.rowIndex === undefined || state.colIndex === undefined) return null;
  const isRow = orientation === "row";
  const cells = isRow ? handles.getCellsAtRowHandle(state.block, state.rowIndex) : handles.getCellsAtColumnHandle(state.block, state.colIndex);
  // One that shares a merged cell with the next can't go anywhere without it.
  const span = isRow ? "rowspan" : "colspan";
  const canDrag = cells.every(({ cell }) => (cell.props[span] ?? 1) === 1);

  const select = (): number | null => {
    const view = editor.prosemirrorView;
    const cell = view.dom.querySelector(`[data-node-type="blockContainer"][data-id="${state.block.id}"] table`)?.querySelectorAll("tr")[state.rowIndex!]?.children[state.colIndex!];
    if (!cell) return null;
    const $cell = view.state.doc.resolve(view.posAtDOM(cell, 0) - 1);
    const table = $cell.node(-1);
    const start = $cell.start(-1);
    const map = TableMap.get(table);
    const { left, top } = map.findCell($cell.pos - start);
    const at = (row: number, col: number) => start + map.map[row * map.width + col]!;
    const [from, to] = isRow ? [at(top, 0), at(top, map.width - 1)] : [at(0, left), at(map.height - 1, left)];
    view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, from, to)));
    return isRow ? top : left;
  };

  return (
    <button
      type="button"
      aria-label={isRow ? "Drag to move the row, click to open its menu" : "Drag to move the column, click to open its menu"}
      className={`bn-table-handle kv-table-grip${isRow ? "" : " is-column"}${open ? " is-open" : ""}${dragging ? " bn-table-handle-dragging" : ""}${canDrag ? "" : " bn-table-handle-not-draggable"}`}
      draggable={canDrag}
      onDragStart={(e) => {
        setDragging(true);
        hideOtherElements(true);
        if (isRow) handles.rowDragStart(e);
        else handles.colDragStart(e);
      }}
      onDragEnd={() => {
        handles.dragEnd();
        hideOtherElements(false);
        setDragging(false);
      }}
      onClick={(e) => {
        const anchor = e.currentTarget.getBoundingClientRect();
        const index = select();
        if (index !== null) onOpen({ side: orientation, index, anchor });
      }}
    >
      <GripVertical size={14} data-test="tableHandle" />
    </button>
  );
}

/** The dot in the middle of the frame's right edge. */
function CellDot({ editor, touch, menu, onOpen }: { editor: Editor; touch: boolean; menu: Open["side"] | null; onOpen: (o: Open) => void }) {
  const [spot, setSpot] = useState<{ box: Element; left: number; top: number } | null>(null);
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    let seen: Element | null = null;
    const place = () => {
      const view = editor.prosemirrorView;
      const at = view && !view.isDestroyed && view.editable ? tableAt(view.state) : null;
      const dom = at && view.nodeDOM(at.pos);
      // BlockNote's own place for what goes over a table: it scrolls with it.
      const box = dom instanceof Element ? dom.querySelector(".table-widgets-container") : null;
      if (!at || !box) return setSpot(null);
      const rects = cellsIn(at.grid, at.rect).flatMap((c) => {
        const cell = view.nodeDOM(cellPos(at.table, at.pos, c.row, c.col));
        return cell instanceof Element ? [cell.getBoundingClientRect()] : [];
      });
      if (!rects.length) return setSpot(null);
      const table = (dom as Element).querySelector("table")!;
      if (seen !== table) {
        sizes.disconnect();
        sizes.observe((seen = table));
      }
      const from = box.getBoundingClientRect();
      const left = Math.max(...rects.map((r) => r.right)) - from.left;
      const top = (Math.min(...rects.map((r) => r.top)) + Math.max(...rects.map((r) => r.bottom))) / 2 - from.top;
      setSpot((s) => (s && s.box === box && Math.abs(s.left - left) < 0.5 && Math.abs(s.top - top) < 0.5 ? s : { box, left, top }));
    };
    const sizes = new ResizeObserver(place);
    place();
    listeners.add(place);
    return () => {
      listeners.delete(place);
      sizes.disconnect();
    };
  }, [editor]);
  // The editor would put the cursor somewhere with the press.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const stop = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    el.addEventListener("mousedown", stop);
    return () => el.removeEventListener("mousedown", stop);
  }, [spot?.box, menu]);
  if (!spot || (menu && menu !== "cells")) return null;
  return createPortal(
    <button
      ref={ref}
      type="button"
      className={`kv-cell-dot${touch ? " is-touch" : ""}${menu ? " is-open" : ""}`}
      style={{ left: spot.left, top: spot.top }}
      contentEditable={false}
      aria-label="Cell options"
      onClick={(e) => onOpen({ side: "cells", anchor: e.currentTarget.getBoundingClientRect() })}
    >
      <span />
    </button>,
    spot.box,
  );
}
