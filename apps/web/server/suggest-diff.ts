import { isLayout } from "../shared/markdown.ts";
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { fragmentToMarkdown, type PageWords } from "../shared/docmarkdown.ts";
import { SUGGEST_MARKS, TEXT_BLOCKS, FORMAT_MARKS, readFlags, settled, writeFlags } from "../shared/suggestions.ts";
import { blockContainer, containerIn, parsePage, removeContainers } from "./markdown.ts";

// ── New Markdown over an old body ────────────────────────────────────────────
// Agents write a page as Markdown. To suggest that, or to change a page that
// has suggestions waiting on it without losing them, the new text is compared
// with the body as it reads now, block by block and then word by word, and
// only what differs is written: as suggestions, or for real.

export class SuggestError extends Error {}

type Attrs = Record<string, unknown>;
type Node = Y.XmlElement | Y.XmlText;
interface Item {
  el: Y.XmlElement;
  type: string;
  /** The block alone, as Markdown: two that read the same are the same. */
  own: string;
  children: Item[];
}

const els = (n: Y.XmlFragment | Y.XmlElement): Y.XmlElement[] => (n.toArray() as unknown[]).filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
const contentOf = (block: Y.XmlElement) => els(block).find((c) => c.nodeName !== "blockGroup")!;
const nestedOf = (block: Y.XmlElement) => els(block).find((c) => c.nodeName === "blockGroup");
const isColumns = (el: Y.XmlElement) => isLayout(el.nodeName);
/** What a tab is called; a column's width isn't something that reads differently. */
const TAB_ATTRS = ["name", "icon"];
const tabName = (el: Y.XmlElement) => (el.nodeName === "tab" ? TAB_ATTRS.map((k) => String(el.getAttribute(k) ?? "")).join(" ").trim() : "");

function read(group: Y.XmlFragment | Y.XmlElement, words: PageWords): Item[] {
  const items = els(group).map((el): Item => {
    if (isColumns(el)) return { el, type: el.nodeName, own: `${el.nodeName} ${tabName(el)}`.trim(), children: read(el, words) };
    const content = contentOf(el);
    const alone = new Y.Doc().getXmlFragment("one");
    const block = new Y.XmlElement("blockContainer");
    const box = new Y.XmlElement("blockGroup");
    alone.insert(0, [box]);
    box.insert(0, [block]);
    block.insert(0, [content.clone() as Y.XmlElement]);
    const nested = nestedOf(el);
    return { el, type: content.nodeName, own: fragmentToMarkdown(alone, words), children: nested ? read(nested, words) : [] };
  });
  return items;
}
const isEmpty = (i: Item) => i.type === "paragraph" && !i.own && !i.children.length;

const wordsOf = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** How alike two lines are: 1 the same words, 0 none shared. */
function alike(a: Item, b: Item): number {
  if (a.type === b.type && a.own === b.own) return 2;
  if (a.own === b.own && a.own) return 2; // a link to a page reads the same as that page's block
  if (isColumns(a.el) || isColumns(b.el)) return a.type === b.type && a.children.length === b.children.length ? 1 : 0;
  if (!TEXT_BLOCKS.has(a.type) || !TEXT_BLOCKS.has(b.type)) return 0;
  const [x, y] = [wordsOf(a.own), wordsOf(b.own)];
  if (!x.length || !y.length) return 0;
  const left = new Map<string, number>();
  for (const w of x) left.set(w, (left.get(w) ?? 0) + 1);
  let shared = 0;
  for (const w of y) {
    if (!left.get(w)) continue;
    left.set(w, left.get(w)! - 1);
    shared++;
  }
  const score = (2 * shared) / (x.length + y.length);
  return score >= 0.4 ? score : 0;
}

/** Which old block each new one is, in order: pairs of indexes. */
function align(a: Item[], b: Item[]): [number, number][] {
  let start = 0;
  while (start < a.length && start < b.length && alike(a[start]!, b[start]!) === 2) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && alike(a[a.length - 1 - end]!, b[b.length - 1 - end]!) === 2) end++;
  const [n, m] = [a.length - start - end, b.length - start - end];
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const score = Array.from({ length: n }, (_, i) => Float64Array.from({ length: m }, (_, j) => alike(a[start + i]!, b[start + j]!)));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, score[i]![j]! > 0 ? score[i]![j]! + best[i + 1]![j + 1]! : 0);
  const pairs: [number, number][] = Array.from({ length: start }, (_, i) => [i, i]);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (score[i]![j]! > 0 && best[i]![j] === score[i]![j]! + best[i + 1]![j + 1]!) pairs.push([start + i++, start + j++]);
    else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++;
    else j++;
  }
  for (let i = end; i > 0; i--) pairs.push([a.length - i, b.length - i]);
  // One old line where one new line is: the same line, however it was reworded.
  const out: [number, number][] = [];
  let [pi, pj] = [-1, -1];
  for (const [i, j] of [...pairs, [a.length, b.length] as [number, number]]) {
    const [x, y] = [a[pi + 1], b[pj + 1]];
    if (i - pi === 2 && j - pj === 2 && x && y && x.type === y.type && x.type !== "paragraph" && TEXT_BLOCKS.has(x.type) && x.own && y.own) out.push([pi + 1, pj + 1]);
    if (i < a.length) out.push([i, j]);
    [pi, pj] = [i, j];
  }
  return out;
}

// ── Words in a line ──

interface Unit {
  /** A word, a run of spaces, a sign; "" for a mention, an equation or a line break. */
  text: string;
  attributes: Attrs;
  atom?: Y.XmlElement;
  /** Only suggested so far: it stays, and doesn't count as the line's text. */
  pending: boolean;
  /** What makes two the same. */
  key: string;
}
const PIECES = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;
const attrsKey = (el: Y.XmlElement) =>
  JSON.stringify([el.nodeName, ...Object.entries(el.getAttributes() as Attrs).filter(([k]) => k !== "suggest").sort(([a], [b]) => (a < b ? -1 : 1))]);
const linkOf = (attributes: Attrs) => {
  const l = attributes.link as { href?: string } | undefined;
  return l?.href ?? "";
};

function units(content: Y.XmlElement): Unit[] {
  const out: Unit[] = [];
  for (const n of content.toArray() as Node[]) {
    if (!(n instanceof Y.XmlText)) {
      const s = String(n.getAttribute("suggest") ?? "");
      out.push({ text: "", attributes: {}, atom: n, pending: s.startsWith("+"), key: attrsKey(n) });
      continue;
    }
    for (const d of n.toDelta() as { insert: unknown; attributes?: Attrs }[]) {
      if (typeof d.insert !== "string") continue;
      const attributes = d.attributes ?? {};
      for (const text of d.insert.match(PIECES) ?? []) out.push({ text, attributes, pending: "suggestAdd" in attributes, key: `${text}|${linkOf(attributes)}` });
    }
  }
  return out;
}

function lcs(a: Unit[], b: Unit[]): Set<string> {
  let start = 0;
  while (start < a.length && start < b.length && a[start]!.key === b[start]!.key) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end]!.key === b[b.length - 1 - end]!.key) end++;
  const same = new Set<string>();
  for (let i = 0; i < start; i++) same.add(`${i}:${i}`);
  for (let i = 1; i <= end; i++) same.add(`${a.length - i}:${b.length - i}`);
  const [n, m] = [a.length - start - end, b.length - start - end];
  if (n * m > 4_000_000) return same; // a very long line rewritten: all of its middle
  const t = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) t[i]![j] = a[start + i]!.key === b[start + j]!.key ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[start + i]!.key === b[start + j]!.key) same.add(`${start + i++}:${start + j++}`);
    else if (t[i + 1]![j]! >= t[i]![j + 1]!) i++;
    else j++;
  }
  // A lone space or comma kept between two changed words only breaks them up.
  const pairs = [...same].map((s) => s.split(":").map(Number) as [number, number]).sort((x, y) => x[0] - y[0]);
  pairs.forEach(([i, j], k) => {
    if (/[\p{L}\p{N}]/u.test(a[i]!.text) || a[i]!.atom) return;
    const [before, after] = [pairs[k - 1], pairs[k + 1]];
    const alone = (p: [number, number] | undefined, step: number) => (p ? p[0] !== i + step && p[1] !== j + step : step < 0 ? i > 0 && j > 0 : i < a.length - 1 && j < b.length - 1);
    if (alone(before, -1) && alone(after, 1)) same.delete(`${i}:${j}`);
  });
  // A word goes with the space after it: "lazy ", not " lazy".
  const kept = [...same].map((s) => s.split(":").map(Number) as [number, number]).sort((x, y) => x[0] - y[0]);
  kept.forEach(([i, j], k) => {
    if (!/^\s+$/.test(a[i]!.text)) return;
    const [pi, pj] = kept[k - 1] ?? [-1, -1];
    let to: [number, number] | null = null;
    if (i === pi + 1 && j > pj + 1 && b[pj + 1]!.key === a[i]!.key) to = [i, pj + 1];
    else if (j === pj + 1 && i > pi + 1 && a[pi + 1]!.key === b[j]!.key) to = [pi + 1, j];
    if (!to) return;
    same.delete(`${i}:${j}`);
    same.add(to.join(":"));
    kept[k] = to;
  });
  return same;
}

const mark = (id: string) => ({ stringValue: id });
/** The marks Markdown has: the others (color, underline) aren't in it, so their absence says nothing. */
const MD_MARKS = ["bold", "italic", "strike", "code"] as const;

/** Write `next`'s words into `content`, as suggestion `id` or (null) for real. True when something changed. */
function reword(content: Y.XmlElement, next: Y.XmlElement, id: string | null): boolean {
  const all = units(content);
  const was = all.filter((u) => !u.pending);
  const now = units(next);
  const same = lcs(was, now);
  const out: { unit: Unit; attributes: Attrs; from: "kept" | "gone" | "new" }[] = [];
  let changed = false;
  let i = 0;
  let j = 0;
  let at = 0;
  const pending = () => {
    while (all[at]?.pending) out.push({ unit: all[at]!, attributes: all[at++]!.attributes, from: "kept" });
  };
  while (i < was.length || j < now.length) {
    if (i < was.length && j < now.length && same.has(`${i}:${j}`)) {
      pending();
      const [w, n] = [was[i++]!, now[j++]!];
      at++;
      const before = w.attributes;
      const attributes: Attrs = { ...before };
      const differs = !w.atom && MD_MARKS.filter((m) => m in before !== m in n.attributes);
      if (differs && differs.length && /\S/.test(w.text)) {
        changed = true;
        for (const m of differs) attributes[m] = n.attributes[m] ?? null;
        if (id) attributes.suggestFormat ??= mark(JSON.stringify({ id, was: Object.fromEntries(FORMAT_MARKS.filter((m) => m in before).map((m) => [m, before[m]])) }));
      }
      out.push({ unit: w, attributes, from: "kept" });
      continue;
    }
    changed = true;
    // What's new goes before what it replaces.
    pending();
    while (j < now.length && !(i < was.length && [...Array(was.length - i).keys()].some((k) => same.has(`${i + k}:${j}`)))) {
      const n = now[j++]!;
      out.push({ unit: n, attributes: { ...n.attributes, ...(id ? { suggestAdd: mark(id) } : {}) }, from: "new" });
    }
    while (i < was.length && ![...Array(now.length - j).keys()].some((k) => same.has(`${i}:${j + k}`))) {
      pending();
      const w = was[i++]!;
      at++;
      out.push({ unit: w, attributes: id ? { ...w.attributes, suggestDel: w.attributes.suggestDel ?? mark(id) } : w.attributes, from: "gone" });
    }
  }
  pending();
  if (!changed) return false;

  // Text and nothing else, before and after: changed where it is, so cursors and comments in it stay.
  const only = content.length === 1 ? (content.get(0) as Node) : null;
  if (only instanceof Y.XmlText && !out.some((o) => o.unit.atom)) {
    only.applyDelta(
      out.map((o) => {
        const length = o.unit.text.length;
        if (o.from === "new") return { insert: o.unit.text, attributes: o.attributes };
        if (o.from === "gone" && !id) return { delete: length };
        const diff = Object.fromEntries(Object.entries(o.attributes).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(o.unit.attributes[k])));
        return { retain: length, ...(Object.keys(diff).length ? { attributes: diff } : {}) };
      }) as never,
    );
    return true;
  }
  const nodes: Node[] = [];
  let run: { insert: string; attributes: Attrs }[] = [];
  const flush = () => {
    if (!run.length) return;
    const t = new Y.XmlText();
    t.applyDelta(run as never);
    nodes.push(t);
    run = [];
  };
  for (const o of out) {
    if (o.from === "gone" && !id) continue;
    if (!o.unit.atom) {
      run.push({ insert: o.unit.text, attributes: Object.fromEntries(Object.entries(o.attributes).filter(([, v]) => v !== null)) });
      continue;
    }
    flush();
    const atom = o.unit.atom.clone() as Y.XmlElement;
    // Attributes can be set before it's in a document.
    if (id && o.from !== "kept" && !o.unit.atom.getAttribute("suggest")) atom.setAttribute("suggest", `${o.from === "new" ? "+" : "-"}${id}`);
    nodes.push(atom);
  }
  flush();
  content.delete(0, content.length);
  content.insert(0, nodes);
  return true;
}

// ── Whole blocks ──

/** Mark a block, and what's nested in it, as added or deleted by `id`. */
export function flagBlock(block: Y.XmlElement, op: "add" | "del", id: string): void {
  if (isColumns(block)) throw new SuggestError(`${block.nodeName.startsWith("tab") ? "Tabs" : "Columns"} can't be added or deleted as a suggestion.`);
  const flags = readFlags(block.getAttribute("suggest"));
  if (op === "del" ? flags.add || flags.del : false) return;
  block.setAttribute("suggest", writeFlags({ ...flags, [op]: id })!);
  const content = contentOf(block);
  if (TEXT_BLOCKS.has(content.nodeName)) {
    const [name, sign] = op === "add" ? (["suggestAdd", "+"] as const) : (["suggestDel", "-"] as const);
    for (const n of content.toArray() as Node[]) {
      if (!(n instanceof Y.XmlText)) {
        if (!n.getAttribute("suggest")) n.setAttribute("suggest", `${sign}${id}`);
        continue;
      }
      let at = 0;
      for (const d of n.toDelta() as { insert: string; attributes?: Attrs }[]) {
        if (!d.attributes || !SUGGEST_MARKS.slice(0, 2).some((m) => m in d.attributes!)) n.format(at, d.insert.length, { [name]: mark(id) });
        at += d.insert.length;
      }
    }
  }
  const nested = nestedOf(block);
  if (nested) for (const child of els(nested)) flagBlock(child, op, id);
}

const COMPARED: Record<string, string[]> = { heading: ["level", "isToggleable"], checkListItem: ["checked"], callout: ["emoji"] };

/**
 * Make a body read as `markdown`, changing only what differs. With `suggest`,
 * as suggestions: it returns their ids, one for each changed line and one for
 * each run of lines added or deleted together.
 */
export function applyMarkdown(fragment: Y.XmlFragment, markdown: string, words: PageWords, opts: { suggest: boolean; append?: boolean }): string[] {
  const group = els(fragment).find((n) => n.nodeName === "blockGroup");
  if (!group) throw new SuggestError("The page is empty: add to it directly.");
  const blocks = parsePage(markdown);
  const scratch = new Y.Doc().getXmlFragment("next");
  const box = new Y.XmlElement("blockGroup");
  scratch.insert(0, [box]);
  if (blocks.length) box.insert(0, blocks.map(blockContainer));

  const ids: string[] = [];
  const suggestion = () => (opts.suggest ? (ids[ids.length] = randomUUID()) : null);
  const live = (item: Item) => {
    const el = containerIn(fragment, String(item.el.getAttribute("id")));
    if (!el) throw new SuggestError("The page changed while it was being edited. Read it again.");
    return el;
  };

  const put = (items: Item[], into: () => Y.XmlElement, after: Y.XmlElement | null, id: string | null) => {
    const made = items.map((i) => i.el.clone() as Y.XmlElement);
    const parent = after ? (after.parent as Y.XmlElement) : into();
    parent.insert(after ? (parent.toArray() as unknown[]).indexOf(after) + 1 : 0, made);
    if (id) for (const block of made) flagBlock(block, "add", id);
    return made.at(-1)!;
  };

  const both = (a: Item[], b: Item[], into: () => Y.XmlElement): void => {
    const pairs = align(a, b);
    let [i, j] = [0, 0];
    let after: Y.XmlElement | null = null;
    for (const [x, y] of [...pairs, [a.length, b.length] as [number, number]]) {
      const gone = a.slice(i, x).filter((it) => !isEmpty(it) || !opts.suggest);
      const added = b.slice(j, y);
      if (gone.length || added.length) {
        const id = suggestion();
        for (const it of a.slice(i, x)) after = live(it);
        if (added.length) after = put(added, into, after, id);
        if (id) for (const it of gone) flagBlock(live(it), "del", id);
        else {
          const els = gone.map(live);
          if (els.includes(after!)) after = null;
          removeContainers(fragment, els);
        }
      }
      if (x === a.length) break;
      const [old, next] = [a[x]!, b[y]!];
      const el = live(old);
      if (alike(old, next) !== 2) {
        let id: string | null | undefined;
        const mine = () => (id === undefined ? (id = suggestion()) : id);
        if (!isColumns(el)) change(el, next.el, mine);
        else if (tabName(el) !== tabName(next.el)) {
          if (opts.suggest) throw new SuggestError("A tab can't be renamed as a suggestion.");
          for (const k of TAB_ATTRS) el.setAttribute(k, String(next.el.getAttribute(k) ?? ""));
        }
      }
      if (old.children.length || next.children.length)
        both(old.children, next.children, () => {
          if (isColumns(el)) return el;
          const nested = nestedOf(el);
          if (nested) return nested;
          const made = new Y.XmlElement("blockGroup");
          el.insert(el.length, [made]);
          return made;
        });
      after = el;
      [i, j] = [x + 1, y + 1];
    }
  };

  /** One line, reworded or turned into another type. */
  const change = (el: Y.XmlElement, next: Y.XmlElement, id: () => string | null) => {
    const content = contentOf(el);
    const target = contentOf(next);
    const props = (c: Y.XmlElement, names: string[]) => names.map((n) => c.getAttribute(n) as unknown);
    const names = COMPARED[target.nodeName] ?? [];
    if (content.nodeName !== target.nodeName || JSON.stringify(props(content, names).map(String)) !== JSON.stringify(props(target, names).map(String))) {
      const flags = readFlags(el.getAttribute("suggest"));
      const by = id();
      if (by && !flags.add) flags.type ??= { id: by, was: { type: content.nodeName, props: content.getAttributes() as Attrs } };
      const made = new Y.XmlElement(target.nodeName);
      for (const [k, v] of Object.entries({ ...(target.getAttributes() as Attrs), ...keptProps(content, target) })) if (v !== undefined && v !== null) made.setAttribute(k, v as string);
      const inside = (content.toArray() as Node[]).map((n) => n.clone() as Node);
      if (inside.length) made.insert(0, inside);
      const at = (el.toArray() as unknown[]).indexOf(content);
      el.delete(at, 1);
      el.insert(at, [made]);
      if (by) el.setAttribute("suggest", writeFlags(flags)!);
    }
    const line = contentOf(el);
    const before = new Set(ids);
    const by = id();
    if (!reword(line, target, by) && by && !before.has(by)) ids.splice(ids.indexOf(by), 1);
  };

  const now = read(els(settled(fragment)).find((n) => n.nodeName === "blockGroup")!, words);
  const next = read(box, words);
  while (now.length > 1 && isEmpty(now.at(-1)!)) now.pop();
  if (opts.append) {
    const last = now.at(-1);
    if (!next.length) return ids;
    put(next, () => group, last ? live(last) : null, suggestion());
  } else if (now.length === 1 && isEmpty(now[0]!) && next.length) put(next, () => group, live(now[0]!), suggestion());
  else both(now, next, () => group);
  return ids;
}

/** What Markdown doesn't carry (color, alignment) stays as it was when a line changes type. */
function keptProps(from: Y.XmlElement, to: Y.XmlElement): Attrs {
  const out: Attrs = {};
  for (const k of ["textColor", "backgroundColor", "textAlignment"]) if (from.getAttribute(k) !== undefined && to.getAttribute(k) !== undefined) out[k] = from.getAttribute(k);
  return out;
}
