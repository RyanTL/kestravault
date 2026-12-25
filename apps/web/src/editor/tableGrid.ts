import { Fragment, type Node as PmNode } from "prosemirror-model";
import type { EditorState, Transaction } from "prosemirror-state";
import { TextSelection } from "prosemirror-state";
import { TableMap, isInTable, selectedRect } from "prosemirror-tables";

// ── A simple table as a grid ─────────────────────────────────────────────────
// Rows and columns are added, copied, removed and their cells merged on a list
// of cells with their place and size, then the table is written from it. The
// document keeps each cell in the row it starts in, so a merge or a new row
// touches several of them; here it's one change to a list.

export interface Cell {
  row: number;
  col: number;
  rows: number;
  cols: number;
  node: PmNode;
}
export interface Grid {
  cells: Cell[];
  rows: number;
  cols: number;
  /** How many rows and columns from the start are headers. */
  headRows: number;
  headCols: number;
  /** Each column's width; 0 when it wasn't resized. */
  widths: number[];
}
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const isHead = (node: PmNode) => node.type.spec.tableRole === "header_cell";

export function readGrid(table: PmNode): Grid {
  const map = TableMap.get(table);
  const widths = Array<number>(map.width).fill(0);
  const cells = [...new Set(map.map)].map((pos): Cell => {
    const { left, top, right, bottom } = map.findCell(pos);
    const node = table.nodeAt(pos)!;
    (node.attrs.colwidth as number[] | null)?.forEach((w, i) => (widths[left + i] ||= w || 0));
    return { row: top, col: left, rows: bottom - top, cols: right - left, node };
  });
  const headAt = (row: number, col: number) => isHead(table.nodeAt(map.map[row * map.width + col]!)!);
  const rowsOf = [...Array(map.height).keys()];
  const colsOf = [...Array(map.width).keys()];
  const plainRow = rowsOf.findIndex((r) => !colsOf.every((c) => headAt(r, c)));
  const headRows = plainRow < 0 ? 1 : plainRow;
  const plainCol = colsOf.findIndex((c) => !rowsOf.every((r) => headAt(r, c)));
  // With every cell a header, it's the row that is.
  return { cells, rows: map.height, cols: map.width, headRows, headCols: plainRow < 0 ? 0 : plainCol, widths };
}

const byPlace = (a: Cell, b: Cell) => a.row - b.row || a.col - b.col;

export function writeGrid(table: PmNode, grid: Grid): PmNode {
  const { tableRow, tableCell, tableHeader } = table.type.schema.nodes;
  let { cells, rows } = grid;
  // A row that is all merged into the ones above can't be written: it goes, and what covers it is a row shorter.
  for (let r = rows - 1; r > 0; r--) {
    if (cells.some((c) => c.row === r)) continue;
    cells = cells.map((c) => (c.row > r ? { ...c, row: c.row - 1 } : c.row + c.rows > r ? { ...c, rows: c.rows - 1 } : c));
    rows--;
  }
  const written = [...Array(rows).keys()].map((r) =>
    tableRow!.create(
      null,
      cells
        .filter((c) => c.row === r)
        .sort(byPlace)
        .map((c) => {
          const widths = grid.widths.slice(c.col, c.col + c.cols);
          return (r < grid.headRows || c.col < grid.headCols ? tableHeader! : tableCell!).create(
            { ...c.node.attrs, rowspan: c.rows, colspan: c.cols, colwidth: widths.some(Boolean) ? widths : null },
            c.node.content,
            c.node.marks,
          );
        }),
    ),
  );
  return table.type.create(table.attrs, Fragment.from(written), table.marks);
}

/** Columns are done as rows of the table turned on its side. */
const turned = (g: Grid): Grid => ({
  ...g,
  rows: g.cols,
  cols: g.rows,
  headRows: g.headCols,
  headCols: g.headRows,
  cells: g.cells.map((c) => ({ ...c, row: c.col, col: c.row, rows: c.cols, cols: c.rows })),
});
export type Side = "row" | "column";
const along = (side: Side, change: (g: Grid) => Grid) => (g: Grid): Grid => {
  if (side === "row") return change(g);
  return turned(change(turned(g)));
};

const emptyCell = (like: PmNode): PmNode => like.type.schema.nodes.tableCell!.createAndFill()!;
/** What covers place `at` along a table, moved on by one from there. */
const spread = (cells: Cell[], at: number): Cell[] =>
  cells.map((c) => (c.row >= at ? { ...c, row: c.row + 1 } : c.row + c.rows > at ? { ...c, rows: c.rows + 1 } : c));

/** An empty row or column before place `at`. */
export const insertAt = (grid: Grid, side: Side, at: number): Grid => {
  const next = along(side, (g) => {
    const cells = spread(g.cells, at);
    const covered = new Set(cells.filter((c) => c.row < at && c.row + c.rows > at).flatMap((c) => [...Array(c.cols).keys()].map((i) => c.col + i)));
    const added = [...Array(g.cols).keys()].filter((col) => !covered.has(col)).map((col) => ({ row: at, col, rows: 1, cols: 1, node: emptyCell(g.cells[0]!.node) }));
    return { ...g, rows: g.rows + 1, cells: [...cells, ...added] };
  })(grid);
  return side === "column" ? { ...next, widths: [...grid.widths.slice(0, at), 0, ...grid.widths.slice(at)] } : next;
};

/** A copy of a row or column after it. What it shares with others by a merge gets longer instead. */
export const duplicateAt = (grid: Grid, side: Side, at: number): Grid => {
  const next = along(side, (g) => {
    const copies = g.cells.filter((c) => c.row === at && c.rows === 1).map((c) => ({ ...c, row: at + 1 }));
    const cells = g.cells.map((c) => (c.row > at ? { ...c, row: c.row + 1 } : c.row + c.rows > at && c.rows > 1 ? { ...c, rows: c.rows + 1 } : c));
    return { ...g, rows: g.rows + 1, cells: [...cells, ...copies] };
  })(grid);
  return side === "column" ? { ...next, widths: [...grid.widths.slice(0, at + 1), ...grid.widths.slice(at)] } : next;
};

/** Without a row or column; null when it was the last one. */
export const removeAt = (grid: Grid, side: Side, at: number): Grid | null => {
  if ((side === "row" ? grid.rows : grid.cols) <= 1) return null;
  const next = along(side, (g) => ({
    ...g,
    rows: g.rows - 1,
    cells: g.cells
      .filter((c) => c.row !== at || c.rows > 1)
      .map((c) => (c.row > at ? { ...c, row: c.row - 1 } : c.row + c.rows > at ? { ...c, rows: c.rows - 1 } : c)),
  }))(grid);
  return side === "column" ? { ...next, widths: grid.widths.filter((_, i) => i !== at) } : next;
};

const within = (c: Cell, r: Rect) => c.row < r.bottom && c.row + c.rows > r.top && c.col < r.right && c.col + c.cols > r.left;
export const cellsIn = (grid: Grid, rect: Rect): Cell[] => grid.cells.filter((c) => within(c, rect));

/** The smallest rectangle with the whole of every cell it touches. */
export function wholeRect(grid: Grid, rect: Rect): Rect {
  for (;;) {
    const cells = cellsIn(grid, rect);
    const next = {
      left: Math.min(...cells.map((c) => c.col)),
      top: Math.min(...cells.map((c) => c.row)),
      right: Math.max(...cells.map((c) => c.col + c.cols)),
      bottom: Math.max(...cells.map((c) => c.row + c.rows)),
    };
    if (next.left === rect.left && next.top === rect.top && next.right === rect.right && next.bottom === rect.bottom) return rect;
    rect = next;
  }
}

/** One cell over the whole rectangle, with what its first cell holds: the rest is cleared. */
export function mergeIn(grid: Grid, rect: Rect): Grid {
  const { left, top, right, bottom } = wholeRect(grid, rect);
  const inside = cellsIn(grid, { left, top, right, bottom });
  return {
    ...grid,
    cells: grid.cells
      .filter((c) => !inside.includes(c) || (c.row === top && c.col === left))
      .map((c) => (inside.includes(c) ? { ...c, rows: bottom - top, cols: right - left } : c)),
  };
}

/** Merged cells apart again: the text stays in the first, the others come back empty. */
export function unmergeIn(grid: Grid, rect: Rect): Grid {
  const merged = cellsIn(grid, rect).filter((c) => c.rows > 1 || c.cols > 1);
  return {
    ...grid,
    cells: grid.cells.flatMap((c) =>
      !merged.includes(c)
        ? [c]
        : [...Array(c.rows * c.cols).keys()].map((i): Cell => {
            const node = i ? emptyCell(c.node) : c.node;
            const colors = { textColor: c.node.attrs.textColor, backgroundColor: c.node.attrs.backgroundColor };
            return { row: c.row + Math.floor(i / c.cols), col: c.col + (i % c.cols), rows: 1, cols: 1, node: i ? node.type.create({ ...node.attrs, ...colors }, node.content) : node };
          }),
    ),
  };
}

// ── In the editor ────────────────────────────────────────────────────────────

export interface TableAt {
  /** Where the table starts, before its first tag. */
  pos: number;
  table: PmNode;
  grid: Grid;
  /** The cells chosen: the one with the cursor, or those selected. */
  rect: Rect;
}

/** The table the selection is in, and which of its cells. */
export function tableAt(state: EditorState): TableAt | null {
  if (!isInTable(state)) return null;
  const { table, tableStart, left, top, right, bottom } = selectedRect(state);
  const grid = readGrid(table);
  return { pos: tableStart - 1, table, grid, rect: wholeRect(grid, { left, top, right, bottom }) };
}

/** The place in the document of the cell over a place in the table. */
export const cellPos = (table: PmNode, pos: number, row: number, col: number): number => {
  const map = TableMap.get(table);
  return pos + 1 + map.map[Math.min(row, map.height - 1) * map.width + Math.min(col, map.width - 1)]!;
};

/** Put a table in place of the one at `pos`, with the cursor in one of its cells. */
export function putTable(tr: Transaction, pos: number, table: PmNode, grid: Grid, cursor: { row: number; col: number }): Transaction {
  const next = writeGrid(table, grid);
  tr.replaceWith(pos, pos + table.nodeSize, next);
  return tr.setSelection(TextSelection.near(tr.doc.resolve(cellPos(next, pos, cursor.row, cursor.col) + 1)));
}
