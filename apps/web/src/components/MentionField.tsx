import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { DateMention, LaterMention, PageMention, UserMention } from "../editor/Mention";
import { mentionChoices, type MentionChoice } from "../editor/mentionMenu";
import { laterWords, type MentionAttrs, type TitlePart } from "../../shared/mention.ts";

// ── Text with @-mentions ─────────────────────────────────────────────────────
// What the page title and the comment field are made of: a small
// contenteditable the browser owns while you type. React redraws it only when
// a mention goes in or the text is replaced. Typing @ opens the same menu as
// in a page.

/** What the field holds right now: its text and mention chips, in order. A title is one line; a comment keeps its line breaks. */
export function readDom(root: HTMLElement, lines = false): TitlePart[] {
  const parts: TitlePart[] = [];
  const add = (t: string) => {
    if (!t) return;
    const last = parts[parts.length - 1];
    if (typeof last === "string") parts[parts.length - 1] = last + t;
    else parts.push(t);
  };
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) return add(lines ? (node.textContent ?? "") : (node.textContent ?? "").replace(/\n/g, " "));
    if (!(node instanceof HTMLElement)) return;
    const data = node.dataset.mention;
    if (data) {
      try {
        parts.push(JSON.parse(data) as MentionAttrs);
      } catch {
        /* a chip that can't be read is dropped */
      }
      return;
    }
    if (lines && node.tagName === "BR") return add("\n");
    node.childNodes.forEach(walk);
  };
  root.childNodes.forEach(walk);
  return parts;
}

function MentionMenu({
  rect,
  choices,
  index,
  onPick,
  onHover,
}: {
  rect: DOMRect;
  choices: MentionChoice[];
  index: number;
  onPick: (c: MentionChoice) => void;
  onHover: (i: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector(`[data-i="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);
  const rows: React.ReactNode[] = [];
  let group: string | undefined;
  choices.forEach((c, i) => {
    if (c.group !== group) {
      if (group !== undefined) rows.push(<div key={`sep-${i}`} className="kv-slash-sep" />);
      group = c.group;
      rows.push(
        <div key={`label-${i}`} className="kv-slash-label">
          {group}
        </div>,
      );
    }
    rows.push(
      <div
        key={c.id}
        data-i={i}
        role="option"
        aria-selected={i === index}
        className={`kv-slash-item${i === index ? " is-selected" : ""}`}
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={() => onHover(i)}
        onClick={() => onPick(c)}
      >
        <span className="kv-slash-icon">{c.icon}</span>
        <span className="kv-slash-title">{c.title}</span>
        {c.hint && <span className="kv-slash-hint">{c.hint}</span>}
      </div>,
    );
  });
  return createPortal(
    // Above the line when there's no room for it below.
    <div
      className="kv-slash kv-title-mentions"
      role="listbox"
      style={{
        left: Math.max(8, Math.min(rect.left, innerWidth - 332)),
        ...(rect.bottom + 286 > innerHeight && rect.top > innerHeight / 2 ? { bottom: innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
      }}
    >
      <div className="kv-slash-list" ref={ref}>
        {rows}
        {!choices.length && <div className="kv-slash-empty">No results</div>}
      </div>
    </div>,
    document.body,
  );
}

/**
 * The field itself. Spread `field` on its element, draw `children` in it and
 * `menu` beside it, and give `onKeyDown` its keys first: true when it took one.
 */
export function useMentionField(opts: {
  initial: () => TitlePart[];
  pageId: string;
  iconSize: number;
  lines?: boolean;
  /** Offer Kestra AI too (a comment can ask it). */
  ai?: boolean;
  /** What @ offers, in place of the people, pages and dates of a page. */
  choices?: (query: string) => MentionChoice[];
  /** Typed, or a mention went in or changed (then it's worth saving right away). */
  onChange: (parts: TitlePart[], how: "typed" | "mention") => void;
}) {
  const { lines, onChange } = opts;
  const ref = useRef<HTMLDivElement>(null);
  // What React draws (changed only on purpose), and what the field holds now.
  const [shown, setShown] = useState<TitlePart[]>(opts.initial);
  const [version, setVersion] = useState(0);
  const latest = useRef<TitlePart[]>(shown);
  const [empty, setEmpty] = useState(!shown.length);
  const caretAfter = useRef<number | null>(null);
  const [menu, setMenu] = useState<{ query: string; rect: DOMRect; index: number; node: Text; offset: number } | null>(null);

  const redraw = useCallback((parts: TitlePart[]) => {
    latest.current = parts;
    setShown(parts);
    setEmpty(parts.length === 0);
    setVersion((v) => v + 1);
  }, []);
  const read = () => (ref.current ? readDom(ref.current, lines) : latest.current);

  // After a mention goes in, the caret sits just after it (past the space that follows).
  useLayoutEffect(() => {
    const at = caretAfter.current;
    caretAfter.current = null;
    const root = ref.current;
    if (at === null || !root) return;
    root.focus(); // the field was drawn anew
    const next = root.childNodes[at + 1];
    const range = document.createRange();
    if (next?.nodeType === Node.TEXT_NODE) range.setStart(next, Math.min(1, next.textContent?.length ?? 0));
    else range.setStartAfter(root.childNodes[at] ?? root);
    range.collapse(true);
    const sel = getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }, [version]);

  /** An "@" typed at the start or after a space opens the menu; what follows it is the search. */
  const watchForAt = () => {
    const sel = getSelection();
    const node = sel?.anchorNode;
    if (!sel?.isCollapsed || !node || node.nodeType !== Node.TEXT_NODE || !ref.current?.contains(node)) return setMenu(null);
    const offset = sel.anchorOffset;
    const before = (node.textContent ?? "").slice(0, offset);
    const m = /(?:^|\s)@([^@\n]{0,40})$/.exec(before);
    if (!m || /\s{2}/.test(m[1]!)) return setMenu(null);
    const range = document.createRange();
    range.setStart(node, offset - m[1]!.length - 1);
    range.setEnd(node, offset - m[1]!.length);
    const rect = range.getBoundingClientRect();
    setMenu((old) => ({ query: m[1]!, rect, index: old && old.query === m[1] ? old.index : 0, node: node as Text, offset }));
  };

  const choices = menu ? (opts.choices?.(menu.query) ?? mentionChoices(menu.query, opts.pageId, opts.ai)) : [];

  const pick = (c: MentionChoice) => {
    const root = ref.current;
    if (!menu || !root) return;
    // Mark where the "@query" was, read the field, and put the mention there.
    const { node, offset, query } = menu;
    const start = offset - query.length - 1;
    const text = node.textContent ?? "";
    node.textContent = `${text.slice(0, start)}\u0000${text.slice(offset)}`;
    const parts: TitlePart[] = [];
    for (const p of readDom(root, lines)) {
      if (typeof p !== "string" || !p.includes("\u0000")) {
        parts.push(p);
        continue;
      }
      const [a, b] = p.split("\u0000") as [string, string];
      if (a) parts.push(a);
      caretAfter.current = parts.length;
      parts.push(c.attrs);
      parts.push(` ${b}`);
    }
    setMenu(null);
    redraw(parts);
    onChange(parts, "mention");
  };

  /** A chip changed (a date picked anew): the k-th mention takes the new value. */
  const changeMention = (k: number, attrs: MentionAttrs) => {
    let seen = -1;
    const parts = read().map((p) => (typeof p !== "string" && ++seen === k ? attrs : p));
    // Drawn in place (no new field), so the chip and its open picker stay.
    latest.current = parts;
    setShown(parts);
    onChange(parts, "mention");
  };

  /** The menu's keys while it's open. */
  const onKeyDown = (e: KeyboardEvent): boolean => {
    if (!menu || e.nativeEvent.isComposing) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const n = choices.length || 1;
      setMenu({ ...menu, index: (menu.index + (e.key === "ArrowDown" ? 1 : n - 1)) % n });
    } else if (e.key === "Enter" || e.key === "Tab") {
      const c = choices[menu.index];
      if (c) pick(c);
      else setMenu(null);
    } else if (e.key === "Escape") setMenu(null);
    else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };

  let chipNo = -1;
  return {
    ref,
    empty,
    read,
    redraw,
    onKeyDown,
    closeMenu: () => setMenu(null),
    field: {
      ref,
      contentEditable: true,
      suppressContentEditableWarning: true,
      role: "textbox",
      spellCheck: true,
      onInput: () => {
        const parts = read();
        latest.current = parts;
        setEmpty(parts.length === 0);
        onChange(parts, "typed");
        watchForAt();
      },
      onKeyUp: (e: KeyboardEvent) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") watchForAt();
      },
      onPaste: (e: ClipboardEvent) => {
        e.preventDefault();
        const text = e.clipboardData.getData("text/plain");
        document.execCommand("insertText", false, lines ? text : text.replace(/\s*\n\s*/g, " "));
      },
    } as const,
    /** Give the element this key: a redraw makes it anew. */
    version,
    children: shown.map((p, i) => {
      if (typeof p === "string") return p;
      const k = ++chipNo;
      return (
        <span key={i} className="page-title-chip" contentEditable={false} data-mention={JSON.stringify(p)}>
          {laterWords(p) !== undefined ? (
            <LaterMention mention={p} iconSize={opts.iconSize} />
          ) : p.kind === "page" ? (
            <PageMention id={p.id} iconSize={opts.iconSize} />
          ) : p.kind === "user" ? (
            <UserMention id={p.id} />
          ) : (
            <DateMention value={p.date} editable onChange={(date) => changeMention(k, { ...p, date })} />
          )}
        </span>
      );
    }),
    menu: menu && (
      <MentionMenu
        rect={menu.rect}
        choices={choices}
        index={Math.min(menu.index, Math.max(0, choices.length - 1))}
        onPick={pick}
        onHover={(index) => setMenu({ ...menu, index })}
      />
    ),
  };
}
