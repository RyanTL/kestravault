// ── Closing half-written Markdown ────────────────────────────────────────────
// AI output streams in a few characters at a time, so mid-stream the text is
// usually cut off: a code fence with no closing fence, `**bold` with no closing
// `**`, `[a link](htt`, a table header with no separator row yet, a "- " that
// has no item text. Parsed as-is, those flash as literal asterisks, swallow
// the rest of the text into a code block, or render a table as a paragraph.
//
// closePartialMarkdown() returns the text with those trailing constructs
// auto-closed (or dropped, when there is nothing to show yet), so a live
// preview renders the blocks the finished text will most likely produce.
// It is a pure string → string function, only meant for previews: the text
// that is finally inserted is always the model's own output, untouched.
//
// Only the trailing, still-being-written part is repaired: an open code fence
// anywhere, the last line's inline marks, and the trailing table. Complete
// lines above are left as the model wrote them.

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** A line that is only a block marker so far: "-", "1.", "- [ ]", ">", "##", "**". */
const DANGLING_MARKER =
  /^\s*(?:>\s*)*(?:(?:[-*+]|\d{1,9}[.)])(?:\s+\[[ xX]?\]?)?|#{1,6}|={1,2}|-{1,2}|\*{1,2}|_{1,2}|\|)?\s*$/;
/** The block prefix of a line, which is not inline content. */
const BLOCK_PREFIX = /^\s*(?:>\s*)*(?:(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)?(?:#{1,6}\s+)?/;
/** A table separator row, complete or still being typed: "| --- | :-", "|-". */
const SEPARATOR_IN_PROGRESS = /^\s*\|[\s:|-]*$/;

export function closePartialMarkdown(markdown: string): string {
  const lines = markdown.replace(/\s+$/, "").split("\n");

  // 1. An unclosed code fence: close it, and leave its contents alone.
  let fence: string | null = null;
  for (const line of lines) {
    const m = FENCE.exec(line);
    if (!m) continue;
    const run = m[1]!;
    if (fence === null) fence = run;
    // A closing fence is the same character, at least as long, and nothing else.
    else if (run[0] === fence[0] && run.length >= fence.length && line.trim() === run) fence = null;
  }
  if (fence !== null) return `${lines.join("\n")}\n${fence}`;

  // 2. Drop a trailing line that is only a marker so far ("- ", "2.", "##").
  while (lines.length && DANGLING_MARKER.test(lines[lines.length - 1]!)) lines.pop();
  if (!lines.length) return "";

  // 3. Close the last line's inline marks.
  const last = lines.length - 1;
  if (!FENCE.test(lines[last]!)) lines[last] = closeLine(lines[last]!);

  // 4. A trailing table that has no (complete) separator row yet.
  closeTable(lines);

  return lines.join("\n");
}

function closeLine(line: string): string {
  const prefix = BLOCK_PREFIX.exec(line)?.[0] ?? "";
  const body = line.slice(prefix.length);
  if (body.trimStart().startsWith("|") || prefix.trimStart().startsWith("|")) {
    // A table row: marks never span cells, so close each cell on its own.
    return (
      prefix +
      splitCells(body)
        .map((cell) => {
          const pad = /\s*$/.exec(cell)![0];
          return closeInline(cell.slice(0, cell.length - pad.length)) + pad;
        })
        .join("|")
    );
  }
  return prefix + closeInline(body);
}

/** Split a table row on unescaped pipes (keeping empty edge cells, so join("|") round-trips). */
function splitCells(row: string): string[] {
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < row.length; i++) {
    const c = row[i]!;
    if (c === "\\" && i + 1 < row.length) {
      cur += c + row[++i]!;
    } else if (c === "|") {
      cells.push(cur);
      cur = "";
    } else cur += c;
  }
  cells.push(cur);
  return cells;
}

interface Opener {
  /** The delimiter as it must be repeated to close: "**", "*", "__", "_", "~~". */
  token: string;
  /** Index in the text right after the opener. */
  end: number;
  /** Index of the opener itself. */
  start: number;
}

const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);
const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/**
 * Close unmatched inline marks in one line: `code`, **bold**, *italic*,
 * _italic_, __bold__, ~~strike~~ and [links](url). A mark that was opened with
 * nothing after it yet is removed instead of closed, so "word **" doesn't
 * render as "word ****".
 */
export function closeInline(text: string): string {
  const stack: Opener[] = [];
  let i = 0;
  let trailingEscape = false;
  let linkUrlStart = -1; // index of "(" in an unfinished "[text](url"
  let imageStart = -1; // index of "!" in an unfinished "![alt" / "![alt](url"
  let bracketDepth = 0;

  while (i < text.length) {
    const c = text[i]!;

    if (c === "\\") {
      if (i + 1 >= text.length) trailingEscape = true;
      i += 2;
      continue;
    }

    // Inside a link URL, nothing is markup until the closing ")".
    if (linkUrlStart >= 0) {
      if (c === ")") {
        linkUrlStart = -1;
        imageStart = -1;
      }
      i++;
      continue;
    }

    if (c === "`") {
      let n = 1;
      while (text[i + n] === "`") n++;
      const run = "`".repeat(n);
      // A code span ends at the next run of exactly the same length.
      let j = i + n;
      let close = -1;
      while (j < text.length) {
        if (text[j] === "`") {
          let m = 1;
          while (text[j + m] === "`") m++;
          if (m === n) {
            close = j;
            break;
          }
          j += m;
        } else j++;
      }
      if (close >= 0) {
        i = close + n;
        continue;
      }
      // Unclosed: close it at the end — or drop it if nothing follows yet.
      // Marks opened before it are still closed after it.
      const content = text.slice(i + n);
      const head = text.slice(0, i);
      if (!content.trim()) return finish(head.replace(/\s+$/, ""), stack, -1, imageStart);
      return finish(`${head}${run}${content.replace(/\s+$/, "")}${run}`, stack, -1, imageStart);
    }

    if (c === "!" && text[i + 1] === "[") {
      imageStart = i;
      bracketDepth++;
      i += 2;
      continue;
    }
    if (c === "[") {
      bracketDepth++;
      i++;
      continue;
    }
    if (c === "]") {
      if (bracketDepth > 0) bracketDepth--;
      if (bracketDepth === 0 && text[i + 1] === "(") {
        linkUrlStart = i + 1;
        i += 2;
        continue;
      }
      if (bracketDepth === 0 && imageStart >= 0) imageStart = -1; // "![alt]" with no URL: just text
      i++;
      continue;
    }

    if (c === "*" || c === "_" || c === "~") {
      let n = 1;
      while (text[i + n] === c) n++;
      const before = text[i - 1];
      const after = text[i + n];
      if (c === "~" && n !== 2) {
        i += n;
        continue;
      }
      // CommonMark flanking, simplified: an opener is followed by non-space,
      // a closer preceded by non-space. "_" never acts inside a word.
      let canOpen = !isSpace(after) || after === undefined;
      let canClose = !isSpace(before);
      if (c === "_") {
        if (isWordChar(before)) canOpen = false;
        if (isWordChar(after)) canClose = false;
      }
      let remaining = n;
      if (canClose) {
        while (remaining > 0) {
          const top = stack[stack.length - 1];
          if (!top || top.token[0] !== c || top.token.length > remaining) break;
          stack.pop();
          remaining -= top.token.length;
        }
      }
      if (remaining > 0 && canOpen) {
        const start = i + (n - remaining);
        if (c === "~") stack.push({ token: "~~", start, end: start + 2 });
        else if (remaining === 1) stack.push({ token: c, start, end: start + 1 });
        else if (remaining === 2) stack.push({ token: c + c, start, end: start + 2 });
        else if (remaining === 3) {
          stack.push({ token: c + c, start, end: start + 2 });
          stack.push({ token: c, start: start + 2, end: start + 3 });
        }
        // Longer runs are literal (a horizontal rule, or decoration).
      }
      i += n;
      continue;
    }

    i++;
  }

  // A lone trailing backslash would escape whatever comes next; hide it for now.
  return finish(trailingEscape ? text.slice(0, -1) : text, stack, linkUrlStart, imageStart);
}

/**
 * Append what closes the open constructs: a ")" for a link URL in progress,
 * then the open emphasis marks innermost-first. Openers with nothing after
 * them are removed. An image still being written is dropped entirely, so the
 * preview never requests a half-typed URL.
 */
function finish(text: string, stack: Opener[], linkUrlStart: number, imageStart: number): string {
  let out = text;
  if (imageStart >= 0) {
    out = out.slice(0, imageStart).replace(/\s+$/, "");
    stack = stack.filter((o) => o.start < imageStart);
  } else if (linkUrlStart >= 0) {
    out += ")";
  }
  // Remove openers that nothing follows yet (innermost first), then close the rest.
  for (let k = stack.length - 1; k >= 0; k--) {
    const o = stack[k]!;
    if (o.start > out.length) {
      stack.splice(k, 1);
      continue;
    }
    if (!out.slice(o.end).trim()) {
      out = out.slice(0, o.start).replace(/\s+$/, "");
      stack.splice(k, 1);
    }
  }
  if (!stack.length) return out;
  // A closing mark can't follow whitespace ("**bold **" isn't bold).
  out = out.replace(/\s+$/, "");
  for (let k = stack.length - 1; k >= 0; k--) out += stack[k]!.token;
  return out;
}

function closeTable(lines: string[]) {
  // The trailing table: the run of "|" rows at the end.
  let start = lines.length;
  while (start > 0 && lines[start - 1]!.trim().startsWith("|")) start--;
  const rows = lines.slice(start);
  const header = rows[0];
  if (!header) return;
  const columns = countCells(header);
  if (columns === 0) return;
  const separator = `|${" --- |".repeat(columns)}`;
  if (rows.length === 1) {
    lines.push(separator);
    return;
  }
  // A separator row still being typed ("| --- | -", "| --- |" of three columns).
  const second = rows[1]!;
  if (rows.length === 2 && SEPARATOR_IN_PROGRESS.test(second)) {
    const cells = cellsOf(second);
    if (cells.length !== columns || cells.some((cell) => !cell.includes("-"))) lines[start + 1] = separator;
  }
}

/** The cells of a table row, without the outer pipes: "| a | b" and "| a | b |" are both ["a", "b"]. */
function cellsOf(row: string): string[] {
  let cells = splitCells(row.trim());
  if (cells[0]?.trim() === "") cells = cells.slice(1);
  if (cells.length && cells[cells.length - 1]!.trim() === "") cells = cells.slice(0, -1);
  return cells.map((c) => c.trim());
}

const countCells = (row: string) => cellsOf(row).length;
