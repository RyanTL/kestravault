import { isLayout, isPane } from "../../shared/markdown.ts";
import { Fragment, type Mark, type Node as PmNode } from "prosemirror-model";
import { Selection, TextSelection, type EditorState, type Transaction } from "prosemirror-state";
import { FORMAT_MARKS, SUGGEST_MARKS, TEXT_BLOCKS, readFlags, readFormat, writeFlags, type BlockFlags } from "../../shared/suggestions.ts";

// ── Edits as suggestions ─────────────────────────────────────────────────────
// While suggesting, every edit goes in as usual (typing, Enter, a paste, an
// input rule, a menu) and is then rewritten here: the page as it was and as it
// became are compared, and what differs is put back as marks and flags
// (shared/suggestions.ts has the format). Working from the two pages rather
// than from each key means whatever can edit the page is covered.
//
// Lines that changed are read as one run of letters and line breaks, so one
// rule covers typing in a line, splitting it, joining two and deleting across
// ten: letters and breaks that are gone are marked deleted, new ones added.
// What you added yourself is really edited: it's still yours to change.

/** Put on the transactions made here, so they aren't taken for edits. */
export const TRACKED = "kv-suggested";

type State = Pick<EditorState, "doc" | "selection">;

export interface TrackOptions {
  /** A suggestion this person is making: they can edit what it added. */
  mine: (id: string) => boolean;
  newId: () => string;
}

interface Line {
  id: string;
  pos: number;
  node: PmNode;
  content: PmNode;
  /** The block or column it's in; "" for the page itself. */
  parent: string;
  text: boolean;
  flags: BlockFlags;
}

type Tok =
  | { k: "ch"; ch: string; marks: readonly Mark[] }
  | { k: "atom"; node: PmNode }
  /** Where a line starts. */
  | { k: "break"; line: Line }
  /** The whole of a block that isn't text. */
  | { k: "obj"; node: PmNode };

/** A line as it will be. */
interface Out {
  line: Line;
  isNew: boolean;
  content: PmNode;
  flags: BlockFlags;
}

const isText = (content: PmNode) => TEXT_BLOCKS.has(content.type.name);

export function linesOf(doc: PmNode): { lines: Line[]; columns: Set<string> } {
  const lines: Line[] = [];
  const columns = new Set<string>();
  const seen = new Set<string>();
  const walk = (group: PmNode, start: number, parent: string): void =>
    group.forEach((node, offset) => {
      const pos = start + offset;
      let id = String(node.attrs.id ?? "");
      if (isLayout(node.type.name)) {
        columns.add(id);
        return walk(node, pos + 1, id);
      }
      const content = node.firstChild;
      if (!content) return;
      if (!id || seen.has(id)) id = crypto.randomUUID();
      seen.add(id);
      lines.push({ id, pos, node, content, parent, text: isText(content), flags: readFlags(node.attrs.suggest) });
      if (node.childCount > 1) walk(node.child(1), pos + 1 + content.nodeSize + 1, id);
    });
  if (doc.firstChild) walk(doc.firstChild, 1, "");
  return { lines, columns };
}

// ── Marks ──

const isSuggest = (m: Mark) => (SUGGEST_MARKS as readonly string[]).includes(m.type.name);
const isFormat = (m: Mark) => (FORMAT_MARKS as readonly string[]).includes(m.type.name);
const valueOf = (marks: readonly Mark[], name: string): string | null => (marks.find((m) => m.type.name === name)?.attrs.stringValue as string | undefined) ?? null;
const withMark = (marks: readonly Mark[], doc: PmNode, name: string, value: string): readonly Mark[] =>
  doc.type.schema.marks[name]!.create({ stringValue: value }).addToSet(marks.filter((m) => m.type.name !== name));
const hrefOf = (marks: readonly Mark[]) => String(marks.find((m) => m.type.name === "link")?.attrs.href ?? "");
const formatOf = (marks: readonly Mark[]) => Object.fromEntries(marks.filter(isFormat).map((m) => [m.type.name, m.attrs]).sort(([a], [b]) => (a! < b! ? -1 : 1)));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sorted = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)));

const signOf = (t: Tok): string => (t.k === "atom" ? String(t.node.attrs.suggest ?? "") : "");
const addedBy = (t: Tok | undefined): string | null =>
  !t ? null : t.k === "ch" ? valueOf(t.marks, "suggestAdd") : t.k === "break" ? (t.line.flags.add ?? null) : signOf(t).startsWith("+") ? signOf(t).slice(1) : null;
const deletedBy = (t: Tok | undefined): string | null =>
  !t ? null : t.k === "ch" ? valueOf(t.marks, "suggestDel") : t.k === "break" ? (t.line.flags.del ?? null) : signOf(t).startsWith("-") ? signOf(t).slice(1) : null;

// ── Reading and writing lines ──

function toks(line: Line): Tok[] {
  const out: Tok[] = [{ k: "break", line }];
  if (!line.text) return [...out, { k: "obj", node: line.content }];
  line.content.forEach((n) => {
    if (n.isText) for (const ch of n.text!.split("")) out.push({ k: "ch", ch, marks: n.marks });
    else out.push({ k: "atom", node: n });
  });
  return out;
}

function inline(doc: PmNode, tokens: Tok[]): Fragment {
  const nodes: PmNode[] = [];
  let run = "";
  let marks: readonly Mark[] = [];
  const flush = () => {
    if (run) nodes.push(doc.type.schema.text(run, marks));
    run = "";
  };
  for (const t of tokens) {
    if (t.k === "ch") {
      if (run && !(marks === t.marks || (marks.length === t.marks.length && marks.every((m, i) => m.eq(t.marks[i]!))))) flush();
      if (!run) marks = t.marks;
      run += t.ch;
    } else if (t.k === "atom") {
      flush();
      nodes.push(t.node);
    }
  }
  flush();
  return Fragment.fromArray(nodes);
}

const attrsWithout = (n: PmNode) => sorted({ ...n.attrs, suggest: null });
function eq(a: Tok, b: Tok): boolean {
  if (a.k === "ch") return b.k === "ch" && a.ch === b.ch && hrefOf(a.marks) === hrefOf(b.marks);
  if (a.k === "atom") return b.k === "atom" && a.node.type === b.node.type && same(attrsWithout(a.node), attrsWithout(b.node));
  if (a.k === "break") return b.k === "break" && a.line.id === b.line.id;
  return b.k === "obj";
}

// ── What changed in a run ──

interface Hint {
  /** The selection before, and the cursor after, as places in the run. */
  from?: number;
  to?: number;
  caret?: number;
}
interface Range {
  p: number;
  qo: number;
  qn: number;
}
const isWord = (t: Tok | undefined) => t?.k === "ch" && /[\p{L}\p{N}_]/u.test(t.ch);
const isHigh = (t: Tok | undefined) => t?.k === "ch" && /[\ud800-\udbff]/.test(t.ch);

function changedRange(o: Tok[], n: Tok[], hint: Hint): Range {
  const fits = (p: number, qo: number): Range | null => {
    const tail = o.length - qo;
    const qn = n.length - tail;
    if (p < 0 || p > qo || qn < p || qo > o.length) return null;
    for (let i = 0; i < p; i++) if (!eq(o[i]!, n[i]!)) return null;
    for (let i = 1; i <= tail; i++) if (!eq(o[o.length - i]!, n[n.length - i]!)) return null;
    return { p, qo, qn };
  };
  // Where the cursor was says which of two like letters was deleted, and that a word typed over is replaced whole.
  if (hint.from !== undefined && hint.to !== undefined) {
    const p = Math.min(hint.from, hint.caret ?? hint.from);
    const hit = fits(p, hint.to) ?? fits(p, p + Math.max(0, o.length - n.length));
    if (hit) return hit;
  }
  let p = 0;
  while (p < o.length && p < n.length && eq(o[p]!, n[p]!)) p++;
  let e = 0;
  while (e < o.length - p && e < n.length - p && eq(o[o.length - 1 - e]!, n[n.length - 1 - e]!)) e++;
  if (p && isHigh(o[p - 1])) p--;
  if (e && isHigh(o[o.length - e - 1])) e--;
  let [qo, qn] = [o.length - e, n.length - e];
  // A word corrected in place is replaced as a word.
  if (qo > p && qn > p && ![...o.slice(p, qo), ...n.slice(p, qn)].some((t) => t.k !== "ch")) {
    if (isWord(o[p]) || isWord(n[p])) while (p > 0 && isWord(o[p - 1]) && !addedBy(o[p - 1]) && !deletedBy(o[p - 1])) p--;
    if (isWord(o[qo - 1]) || isWord(n[qn - 1])) {
      while (qo < o.length && isWord(o[qo]) && !addedBy(o[qo]) && !deletedBy(o[qo])) {
        qo++;
        qn++;
      }
    }
  }
  return { p, qo, qn };
}

// ── The edit ──

/** Null: nothing to rewrite. "refused": it can't be a suggestion, so it's undone. */
export function track(old: State, now: State, tr: Transaction, options: TrackOptions): { id: string | null; line: string | null } | "refused" | null {
  const A = linesOf(old.doc);
  const B = linesOf(now.doc);
  const [a, b] = [A.lines, B.lines];
  const like = (x: Line, y: Line) => x.id === y.id && x.parent === y.parent && x.node.attrs.suggest === y.node.attrs.suggest && (x.content === y.content || x.content.eq(y.content));
  let s = 0;
  while (s < a.length && s < b.length && like(a[s]!, b[s]!)) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && like(a[a.length - 1 - e]!, b[b.length - 1 - e]!)) e++;
  const was = a.slice(s, a.length - e);
  const is = b.slice(s, b.length - e);
  if (!was.length && !is.length) return null; // a column made wider
  const refuse = () => {
    settle(tr, old.doc);
    restore(tr, old.selection);
    return "refused" as const;
  };
  const own = (l: Line) => !!l.flags.add && options.mine(l.flags.add);
  if ([...B.columns].some((id) => !A.columns.has(id))) return refuse();

  const before = new Map(was.map((l) => [l.id, l]));
  const after = new Map(is.map((l) => [l.id, l]));
  const kept = was.filter((l) => after.has(l.id));
  const sameLines = was.length === is.length && was.every((l, i) => l.id === is[i]!.id);

  // Moved to another place or level. What you added yourself can move; the page's own lines can't.
  const moved = (l: Line) => {
    const to = after.get(l.id)!;
    return l.parent !== to.parent && (sameLines || (!(before.has(l.parent) && !after.has(l.parent)) && !(after.has(to.parent) && !before.has(to.parent))));
  };
  const order = is.filter((l) => before.has(l.id) && !own(before.get(l.id)!)).map((l) => l.id);
  if (!same(order, kept.filter((l) => !own(l)).map((l) => l.id)) || kept.some((l) => !own(l) && moved(l))) return refuse();
  if (kept.some((l) => own(l) && moved(l)) || (kept.length === was.length && was.length === is.length && !sameLines))
    return kept.length === was.length && was.length === is.length && kept.every((l) => own(l) || l.content.eq(after.get(l.id)!.content)) ? null : refuse();

  let id: string | null = null;
  const doc = old.doc;
  const outs: Out[] = [];
  const dropped = new Set<string>();
  let cursor: { line: string; from: number; to: number } | null = null;
  let bad = false;

  const [above, below] = [a[s - 1], a[a.length - e]];
  /** `lead` and `follow` are what comes right before and after. */
  const edit = (olds: Line[], news: Line[], lead?: Tok, follow?: Tok) => {
    const o = olds.flatMap(toks);
    const n = news.flatMap(toks);
    const place = (lines: Line[], pos: number): number | undefined => {
      let at = 0;
      for (const l of lines) {
        const start = l.pos + 2;
        if (l.text && pos >= start && pos <= start + l.content.content.size) return at + 1 + pos - start;
        at += l.text ? 1 + l.content.content.size : 2;
      }
      return undefined;
    };
    const hint: Hint = { from: place(olds, old.selection.from), to: place(olds, old.selection.to), caret: place(news, now.selection.empty ? now.selection.head : now.selection.to) };
    if (hint.from === undefined || hint.to === undefined) hint.from = hint.to = undefined;
    const alike = o.length === n.length && o.every((t, i) => eq(t, n[i]!));
    const { p, qo, qn } = alike ? { p: o.length, qo: o.length, qn: n.length } : changedRange(o, n, hint);

    // Next to a suggestion you're making, it's more of the same one.
    const near = (alike ? [] : [p ? o[p - 1] : lead, qo < o.length ? o[qo] : follow, ...o.slice(p, qo)]).flatMap((t) => (t ? [addedBy(t), deletedBy(t), t.k === "ch" ? (readFormat(valueOf(t.marks, "suggestFormat"))?.id ?? null) : null] : []));
    const mine = () => (id ??= near.find((x): x is string => !!x && options.mine(x)) ?? options.newId());
    const isOwn = (t: Tok) => !!addedBy(t) && options.mine(addedBy(t)!);

    /** A letter that stays, with the formatting it has now. */
    const stays = (t: Tok, next: Tok): Tok => {
      if (t.k !== "ch" || next.k !== "ch") return t;
      const [fo, fn] = [formatOf(t.marks), formatOf(next.marks)];
      if (same(fo, fn)) return t;
      let marks = next.marks.filter((m) => !isSuggest(m));
      for (const m of t.marks) if (isSuggest(m)) marks = m.addToSet(marks) as Mark[];
      if (isOwn(t)) return { ...t, marks };
      const had = readFormat(valueOf(t.marks, "suggestFormat"));
      const orig = sorted(had?.was ?? fo);
      if (same(orig, fn)) return { ...t, marks: marks.filter((m) => m.type.name !== "suggestFormat") };
      const by = had && options.mine(had.id) ? had.id : mine();
      return { ...t, marks: withMark(marks, doc, "suggestFormat", JSON.stringify({ id: by, was: orig })) };
    };
    const added = (t: Tok): Tok => {
      if (t.k === "ch") return { ...t, marks: withMark(t.marks.filter((m) => !isSuggest(m)), doc, "suggestAdd", mine()) };
      if (t.k === "atom") return { k: "atom", node: t.node.type.create({ ...t.node.attrs, suggest: `+${mine()}` }, t.node.content, t.node.marks) };
      if (t.k === "break") return { k: "break", line: { ...t.line, flags: { add: mine() } } };
      return t;
    };
    const deleted = (t: Tok): Tok[] => {
      if (isOwn(t)) return [];
      if (t.k === "ch") return [deletedBy(t) ? t : { ...t, marks: withMark(t.marks, doc, "suggestDel", mine()) }];
      if (t.k === "atom") return [signOf(t) ? t : { k: "atom", node: t.node.type.create({ ...t.node.attrs, suggest: `-${mine()}` }, t.node.content, t.node.marks) }];
      if (t.k === "break") return [{ k: "break", line: { ...t.line, flags: { ...t.line.flags, del: t.line.flags.del ?? mine() } } }];
      return [t];
    };

    const head = o.slice(0, p).map((t, i) => stays(t, n[i]!));
    const tail = o.slice(qo).map((t, i) => stays(t, n[qn + i]!));
    const [goes, comes] = [o.slice(p, qo), n.slice(p, qn)];
    // An input rule taking your own signs away ("**word**"): the word itself stays.
    const matched: number[] = [];
    for (let i = 0; i < goes.length && matched.length < comes.length; i++) if (eq(goes[i]!, comes[matched.length]!)) matched.push(i);
    let ins: Tok[];
    let del: Tok[];
    if (comes.length && matched.length === comes.length && goes.every((t, i) => matched.includes(i) || isOwn(t))) {
      ins = matched.map((i, k) => stays(goes[i]!, comes[k]!));
      del = [];
      for (const [i, t] of goes.entries()) if (t.k === "break" && !matched.includes(i)) dropped.add(t.line.id);
    } else {
      ins = comes.map(added);
      del = goes.flatMap((t) => {
        const rest = deleted(t);
        if (t.k === "break" && !rest.length) dropped.add(t.line.id);
        return rest;
      });
      // A whole block of your own goes with its line.
      del = del.filter((t, i) => t.k !== "obj" || del[i - 1]?.k === "break");
    }
    const flip = ins.at(-1)?.k === "obj";
    const run = [...head, ...(flip ? [...del, ...ins] : [...ins, ...del]), ...tail];
    const insAt = head.length + (flip ? del.length : 0);

    // Where the cursor goes: after what's new; else before what was deleted, or after it for a forward delete.
    let mark: [number, number] | null = null;
    if (ins.length) mark = [now.selection.empty ? insAt + ins.length : insAt, insAt + ins.length];
    else if (goes.length) {
      const forward = old.selection.empty && hint.caret === hint.from && hint.from === p;
      const at = head.length + (forward ? del.length : 0);
      mark = [at, at];
    }

    // Back into lines.
    let cur: { out: Out; tokens: Tok[] } | null = null;
    const close = () => {
      if (!cur) return;
      const { out, tokens } = cur;
      const l = out.line;
      const obj = tokens.find((t) => t.k === "obj");
      if (obj && tokens.length > 1) bad = true;
      const next = out.isNew ? null : after.get(l.id);
      let content = obj ? obj.node : l.content;
      // Turned into another kind of line.
      if (next && !next.content.sameMarkup(l.content)) {
        const [x, y] = [l.content, next.content];
        const differs = Object.keys({ ...x.attrs, ...y.attrs }).filter((k) => !same(x.attrs[k], y.attrs[k]));
        const checked = x.type === y.type && differs.every((k) => k === "checked");
        const turned = isText(x) && isText(y) && (x.type !== y.type || differs.every((k) => k === "level" || k === "isToggleable"));
        if (!own(l) && !checked && !turned) bad = true;
        if (turned && !own(l)) {
          const first = out.flags.type?.was ?? { type: x.type.name, props: x.attrs };
          const back = first.type === y.type.name && same(sorted(first.props), sorted(y.attrs));
          const { type: _type, ...rest } = out.flags;
          out.flags = back ? rest : { ...rest, type: { id: out.flags.type && options.mine(out.flags.type.id) ? out.flags.type.id : mine(), was: { type: first.type, props: sorted(first.props) } } };
        }
        content = y;
      } else if (next && obj && !next.content.eq(l.content)) {
        if (!own(l)) bad = true;
        content = next.content;
      }
      out.content = obj ? content : content.type.create(content.attrs, inline(doc, tokens), content.marks);
      outs.push(out);
    };
    let i = 0;
    const ends: { line: string; at: number }[] = [];
    for (const t of run) {
      const at = () => ({ line: cur?.out.line.id ?? "", at: cur?.tokens.length ?? 0 });
      if (mark) for (const m of mark) if (m === i) ends.push(at());
      i++;
      if (t.k !== "break") {
        if (!cur) return void (bad = true);
        (cur as { tokens: Tok[] }).tokens.push(t);
        continue;
      }
      close();
      cur = { out: { line: t.line, isNew: !before.has(t.line.id), content: t.line.content, flags: t.line.flags }, tokens: [] };
    }
    const last = cur as { out: Out; tokens: Tok[] } | null;
    if (mark) for (const m of mark) if (m === i) ends.push({ line: last?.out.line.id ?? "", at: last?.tokens.length ?? 0 });
    close();
    if (ends.length) cursor = { line: ends[0]!.line, from: ends[0]!.at, to: ends.at(-1)!.line === ends[0]!.line ? ends.at(-1)!.at : ends[0]!.at };
  };

  if (sameLines) was.forEach((l, i) => like(l, is[i]!) || edit([l], [is[i]!]));
  else edit(was, is, above && toks(above).at(-1), below && { k: "break", line: below });
  if (bad) return refuse();

  const next = rebuild(old.doc, a, outs, dropped, above, below, b);
  settle(tr, next);
  if (!place(tr, cursor)) restore(tr, now.selection);
  return { id, line: outs[0]?.line.id ?? null };
}

function place(tr: Transaction, cursor: { line: string; from: number; to: number } | null): boolean {
  if (!cursor) return false;
  const line = linesOf(tr.doc).lines.find((l) => l.id === cursor.line);
  if (!line) return false;
  const start = line.pos + 2;
  tr.setSelection(
    line.text
      ? TextSelection.create(tr.doc, start + Math.min(cursor.from, line.content.content.size), start + Math.min(cursor.to, line.content.content.size))
      : Selection.near(tr.doc.resolve(Math.min(line.pos + line.node.nodeSize, tr.doc.content.size)), 1),
  );
  return true;
}

function restore(tr: Transaction, selection: Selection): void {
  if (tr.selection.eq(selection)) return;
  try {
    tr.setSelection(Selection.fromJSON(tr.doc, selection.toJSON()));
  } catch {
    /* wherever the edit left it */
  }
}

// ── The page again ──

function rebuild(doc: PmNode, a: Line[], outs: Out[], dropped: Set<string>, above: Line | undefined, below: Line | undefined, b: Line[]): PmNode {
  const { schema } = doc.type;
  const changed = new Map(outs.filter((o) => !o.isNew).map((o) => [o.line.id, o]));
  const fresh = new Map(outs.filter((o) => o.isNew).map((o) => [o.line.id, o]));
  const at = new Map(a.map((l, i) => [l.id, i]));
  const parentNow = new Map(b.map((l) => [l.id, l.parent]));
  const lists = { inside: new Map<string, Out[]>(), first: new Map<string, Out[]>(), before: new Map<string, Out[]>(), after: new Map<string, Out[]>() };
  const put = (list: Map<string, Out[]>, key: string, o: Out) => {
    const items = list.get(key) ?? [];
    items.push(o);
    list.set(key, items);
    return items;
  };
  const under = (l: Line, root: string): boolean => {
    for (let p: Line | undefined = l; p; p = a[at.get(p.parent) ?? -1]) if (p.id === root) return true;
    return false;
  };
  /** Nothing in `root` comes after `l`. */
  const lastIn = (l: Line, root: string) => {
    for (let i = at.get(l.id)! + 1; i < a.length && under(a[i]!, root); i++) if (!dropped.has(a[i]!.id)) return false;
    return true;
  };

  // Each new line goes where it reads: right after the line before it.
  let prev = above;
  let run: Out[] | null = null;
  outs.forEach((o, i) => {
    if (!o.isNew) {
      prev = o.line;
      run = null;
      return;
    }
    const parent = parentNow.get(o.line.id) ?? "";
    if (fresh.has(parent)) return void put(lists.inside, parent, o);
    if (run) return void run.push(o);
    const next = outs.slice(i + 1).find((x) => !x.isNew)?.line ?? below;
    if (prev) {
      if (parent === prev.id) return void (run = put(lists.first, prev.id, o));
      for (let x: Line | undefined = prev; x && lastIn(prev, x.id); x = a[at.get(x.parent) ?? -1]) if (x.parent === parent) return void (run = put(lists.after, x.id, o));
    }
    if (next && (!prev || (next.parent === parent && a.find((l) => l.parent === parent) === next))) return void (run = put(lists.before, next.id, o));
    run = prev && !lastIn(prev, prev.id) ? put(lists.first, prev.id, o) : put(lists.after, prev?.id ?? "", o);
  });

  const make = (o: Out): PmNode => {
    const inside = (lists.inside.get(o.line.id) ?? []).map(make);
    const group = inside.length ? [schema.nodes.blockGroup!.create(null, inside)] : [];
    return o.line.node.type.create({ ...o.line.node.attrs, id: o.line.id, suggest: writeFlags(o.flags) }, [o.content, ...group]);
  };
  const group = (g: PmNode, lead: Out[], root: boolean): PmNode => {
    const kids = lead.map(make);
    let touched = kids.length > 0;
    g.forEach((child) => {
      const id = String(child.attrs.id ?? "");
      if (isLayout(child.type.name)) {
        const next = group(child, [], isPane(child.type.name));
        touched ||= next !== child;
        kids.push(next);
        return;
      }
      const [pre, post, first] = [lists.before.get(id) ?? [], lists.after.get(id) ?? [], lists.first.get(id) ?? []];
      const had = child.childCount > 1 ? child.child(1) : null;
      let nested = had ? group(had, first, false) : first.length ? schema.nodes.blockGroup!.create(null, first.map(make)) : null;
      if (nested && !nested.childCount) nested = null;
      kids.push(...pre.map(make));
      const o = changed.get(id);
      if (dropped.has(id)) nested?.forEach((c) => void kids.push(c));
      else if (!o && nested === had) kids.push(child);
      else kids.push(child.type.create({ ...child.attrs, id, suggest: o ? writeFlags(o.flags) : child.attrs.suggest }, [o ? o.content : child.firstChild!, ...(nested ? [nested] : [])], child.marks));
      kids.push(...post.map(make));
      touched ||= pre.length + post.length > 0 || kids.at(-1) !== child;
    });
    if (!touched) return g;
    if (!kids.length && root) kids.push(schema.nodes.blockContainer!.create({ id: crypto.randomUUID() }, schema.nodes.paragraph!.create()));
    return g.copy(Fragment.fromArray(kids));
  };
  return doc.copy(Fragment.from(group(doc.firstChild!, lists.after.get("") ?? [], true)));
}

/** Make the page `next`, with as little of it replaced as can be. */
export function settle(tr: Transaction, next: PmNode): void {
  const start = tr.doc.content.findDiffStart(next.content);
  if (start === null) return;
  let { a, b } = tr.doc.content.findDiffEnd(next.content)!;
  const over = start - Math.min(a, b);
  if (over > 0) {
    a += over;
    b += over;
  }
  const [$s, $a, $ns, $nb] = [tr.doc.resolve(start), tr.doc.resolve(a), next.resolve(start), next.resolve(b)];
  if ($s.parent.inlineContent && $s.sameParent($a) && $ns.parent.inlineContent && $ns.sameParent($nb)) {
    const text = (n: PmNode, from: number, to: number) => n.textBetween(from, to, "\n", "\ufffc");
    // Only the marks on it: the letters stay where they are.
    if (a === b && text(tr.doc, start, a) === text(next, start, b) && !text(next, start, b).includes("\ufffc")) {
      tr.removeMark(start, a);
      next.nodesBetween(start, b, (n, pos) => {
        if (n.isText) for (const m of n.marks) tr.addMark(Math.max(pos, start), Math.min(pos + n.nodeSize, b), m);
      });
      return;
    }
    tr.replace(start, a, next.slice(start, b));
    return;
  }
  const [from, to] = [tr.doc.firstChild!, next.firstChild!];
  let i = 0;
  while (i < from.childCount && i < to.childCount && from.child(i).eq(to.child(i))) i++;
  let j = 0;
  while (j < from.childCount - i && j < to.childCount - i && from.child(from.childCount - 1 - j).eq(to.child(to.childCount - 1 - j))) j++;
  let [x, y] = [1, 1];
  from.forEach((c, offset, k) => {
    if (k < i) x = 1 + offset + c.nodeSize;
    if (k < from.childCount - j) y = 1 + offset + c.nodeSize;
  });
  const nodes: PmNode[] = [];
  for (let k = i; k < to.childCount - j; k++) nodes.push(to.child(k));
  tr.replaceWith(x, Math.max(x, y), nodes);
}
