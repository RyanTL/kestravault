import { ArrowDown, ArrowUp, CornerDownLeft, Replace, X } from "lucide-react";
import { TextSelection } from "prosemirror-state";
import { useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import type { Page } from "../api";
import { findersIn, onFound, placesOf, type Finder } from "../editor/find";
import { openAround } from "../reveal";
import { isTouch } from "../mobile";
import type { Workspace } from "../store";

// ── Find and replace ─────────────────────────────────────────────────────────
// ⌘F: a small bar at the page's top right that counts and goes
// through every match in the title, the text and the synced blocks in it, and
// with Replace, changes one or all of them.

/** One match on the page: a place in the title, or the `i`th match in one of its editors. */
type Hit = { at: "title"; start: number } | { at: "text"; finder: Finder; i: number; fixed: boolean };

/** The words of an element, where its nth letter is, and so the stretch of the page a match covers. */
function rangeIn(el: Element, start: number, length: number): Range | null {
  const range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let seen = 0;
  let begun = false;
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    if (!begun && start < seen + n.length) {
      range.setStart(n, start - seen);
      begun = true;
    }
    if (begun && start + length <= seen + n.length) {
      range.setEnd(n, start + length - seen);
      return range;
    }
    seen += n.length;
  }
  return null;
}

/** The title isn't an editor: its matches are painted by the browser, where it can (CSS highlights). */
function paintTitle(el: Element | null, hits: { start: number; active: boolean }[], length: number): void {
  if (!("highlights" in CSS)) return;
  const ranges = (active: boolean) => (el ? hits.filter((h) => h.active === active).map((h) => rangeIn(el, h.start, length)).filter((r): r is Range => !!r) : []);
  CSS.highlights.set("kv-found", new Highlight(...ranges(false)));
  CSS.highlights.set("kv-found-active", new Highlight(...ranges(true)));
}

/** Every match in the page's editors, in the order it reads: a synced block's own where the block is. */
function hitsOf(all: Finder[], inside: Element | null): Hit[] {
  const holder = (f: Finder) => f.editor.domElement!.parentElement!.closest(".bn-editor");
  return all
    .filter((f) => holder(f) === inside)
    .flatMap((f) => {
      const dom = f.editor.domElement!;
      const own = f.matches().map((m, i) => ({ pos: m.from, hits: [{ at: "text", finder: f, i, fixed: !!m.fixed } as Hit] }));
      const nested = all
        .filter((n) => holder(n) === dom)
        .map((n) => ({ pos: f.editor.prosemirrorView.posAtDOM(n.editor.domElement!.closest(".kv-synced") ?? n.editor.domElement!, 0), hits: hitsOf([n, ...all.filter((x) => n.editor.domElement!.contains(x.editor.domElement!) && x !== n)], dom) }));
      return [...own, ...nested].sort((a, b) => a.pos - b.pos).flatMap((x) => x.hits);
    });
}

const elementAt = (hit: Extract<Hit, { at: "text" }>): Element | null => {
  const m = hit.finder.matches()[hit.i];
  if (!m) return null;
  const { node } = hit.finder.editor.prosemirrorView.domAtPos(m.from + 1);
  return node instanceof Element ? node : node.parentElement;
};

export interface FindBarProps {
  page: Page;
  ws: Workspace;
  /** What to look in: the page's column, and what scrolls it. */
  scroller: RefObject<HTMLElement | null>;
  /** Changes when ⌘F is pressed again. */
  asked: number;
  onClose: () => void;
}

let lastQuery = "";

export function FindBar({ page, ws, scroller, asked, onClose }: FindBarProps) {
  const [query, setQuery] = useState(lastQuery);
  const [by, setBy] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [active, setActive] = useState(0);
  const [done, setDone] = useState<{ n: number; undo: () => void } | null>(null);
  const [version, again] = useReducer((n: number) => n + 1, 0);
  const field = useRef<HTMLInputElement>(null);
  const byField = useRef<HTMLInputElement>(null);
  const titleOf = () => scroller.current?.querySelector(".page-title") ?? null;

  useEffect(() => onFound(again), []);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [asked]);
  useEffect(() => {
    lastQuery = query;
    for (const f of findersIn(scroller.current)) f.search(query);
  }, [query, version, scroller]);
  useEffect(
    () => () => {
      for (const f of findersIn(scroller.current)) f.search("");
      paintTitle(null, [], 0);
    },
    [scroller],
  );

  const hits = useMemo<Hit[]>(() => {
    const title = placesOf(titleOf()?.textContent ?? "", query).map((start): Hit => ({ at: "title", start }));
    return [...title, ...hitsOf(findersIn(scroller.current), null)];
    // `version` is what says the editors found something else
  }, [query, version, page.title]);
  const here = Math.min(active, hits.length - 1);
  const hit = hits[here];

  // The one it's on, highlighted.
  useEffect(() => {
    for (const f of findersIn(scroller.current)) f.activate(hit?.at === "text" && hit.finder === f ? hit.i : -1);
    paintTitle(titleOf(), hits.flatMap((h, i) => (h.at === "title" ? [{ start: h.start, active: i === here }] : [])), query.length);
  }, [hits, here, hit, query, scroller]);

  /** Bring a match into view, opening the tabs and toggles it's in. */
  const show = (h: Hit | undefined) => {
    const el = h && (h.at === "title" ? titleOf() : elementAt(h));
    const box = scroller.current;
    if (!el || !box) return;
    openAround(el);
    const [r, b] = [el.getBoundingClientRect(), box.getBoundingClientRect()];
    if (r.top < b.top + 60 || r.bottom > b.bottom - 40) el.scrollIntoView({ block: "center" });
  };
  // Typed: on to the first match from the top of what's in view.
  const typed = useRef(true);
  useEffect(() => {
    if (!typed.current || !hits.length) return;
    typed.current = false;
    const top = scroller.current!.getBoundingClientRect().top;
    const first = hits.findIndex((h) => ((h.at === "title" ? titleOf() : elementAt(h))?.getBoundingClientRect().bottom ?? 0) > top);
    const i = Math.max(0, first);
    setActive(i);
    show(hits[i]);
  }, [hits]);

  const go = (by: number) => {
    if (!hits.length) return;
    const i = (here + by + hits.length) % hits.length;
    setActive(i);
    show(hits[i]);
  };

  const replaceTitle = (starts: number[]): (() => void) | null => {
    // A mention in a title is a page's or person's name; that title is left alone.
    if (!starts.length || page.titleMd) return null;
    const before = page.title;
    let title = before;
    for (const s of [...starts].reverse()) title = title.slice(0, s) + by + title.slice(s + query.length);
    void ws.updatePage(page.id, { title });
    return () => void ws.updatePage(page.id, { title: before });
  };
  const replace = (all: boolean) => {
    const chosen = all ? hits : hit ? [hit] : [];
    const starts = chosen.flatMap((h) => (h.at === "title" ? [h.start] : []));
    const undoTitle = replaceTitle(starts);
    let n = undoTitle ? starts.length : 0;
    const undos: (() => void)[] = undoTitle ? [undoTitle] : [];
    for (const f of new Set(chosen.flatMap((h) => (h.at === "text" ? [h.finder] : [])))) {
      const did = f.replace(chosen.flatMap((h) => (h.at === "text" && h.finder === f ? [h.i] : [])), by);
      if (!did) continue;
      n += did;
      undos.push(() => void f.editor.undo());
    }
    if (n) setDone({ n, undo: () => undos.forEach((u) => u()) });
    // What was put in can have the words in it too: go on after it.
    if (!all && hit) {
      const inIt = n ? placesOf(by, query).length : 1;
      setActive(here + inIt);
      requestAnimationFrame(() => typedOn.current(here + inIt));
    }
  };
  const typedOn = useRef((_i: number) => {});
  typedOn.current = (i) => show(hits[i % Math.max(1, hits.length)]);
  // Past the last one is the first again.
  useEffect(() => {
    if (active >= hits.length && hits.length) setActive(0);
  }, [active, hits.length]);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(null), 6000);
    return () => clearTimeout(t);
  }, [done]);

  const close = () => {
    const at = hit?.at === "text" ? hit : null;
    const m = at?.finder.matches()[at.i];
    onClose();
    // The words it was on stay selected, so you can go on typing there.
    if (at && m && !isTouch()) {
      const { editor } = at.finder;
      editor.focus();
      editor.transact((tr) => tr.setSelection(TextSelection.create(tr.doc, m.from, m.to)));
    }
  };
  const onKeyDown = (e: ReactKeyboardEvent) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === "Escape") close();
    else if (mod && e.key.toLowerCase() === "g") go(e.shiftKey ? -1 : 1);
    else if (e.key === "Enter" && e.target === field.current) go(e.shiftKey ? -1 : 1);
    else if (e.key === "Enter" && e.target === byField.current) replace(mod);
    else return;
    e.preventDefault();
  };
  const canReplace = findersIn(scroller.current).some((f) => f.editor.isEditable);
  const count = !query ? "" : hits.length ? `${here + 1} of ${hits.length.toLocaleString()}` : "Not found";

  return (
    <>
      <div className="find-bar" role="search" aria-label="Find in page" onKeyDown={onKeyDown}>
        <div className="find-row">
          <input
            ref={field}
            value={query}
            placeholder="Find or replace…"
            aria-label="Find in page"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
            onChange={(e) => {
              typed.current = true;
              setQuery(e.target.value);
            }}
          />
          <span className="find-count" aria-live="polite">
            {count}
          </span>
          {hits.length > 0 && (
            <>
              <button type="button" title="Previous match (⇧↵)" aria-label="Previous match" onClick={() => go(-1)}>
                <ArrowUp size={15} />
              </button>
              <button type="button" title="Next match (↵)" aria-label="Next match" onClick={() => go(1)}>
                <ArrowDown size={15} />
              </button>
              {canReplace && (
                <button
                  type="button"
                  title="Replace"
                  aria-label="Replace"
                  aria-pressed={replacing}
                  onClick={() => {
                    setReplacing(!replacing);
                    if (!replacing) requestAnimationFrame(() => byField.current?.focus());
                  }}
                >
                  <Replace size={15} />
                </button>
              )}
            </>
          )}
          <button type="button" title="Close (Esc)" aria-label="Close" onClick={close}>
            <X size={15} />
          </button>
        </div>
        {replacing && canReplace && (
          <div className="find-replace">
            <input ref={byField} value={by} placeholder="Replace with…" aria-label="Replace with" autoComplete="off" spellCheck={false} onChange={(e) => setBy(e.target.value)} />
            <div>
              <button type="button" disabled={!hits.length} title="Replace all (⌘↵)" onClick={() => replace(true)}>
                Replace all
              </button>
              <button type="button" className="is-primary" disabled={!hit} onClick={() => replace(false)}>
                Replace <CornerDownLeft size={14} />
              </button>
            </div>
          </div>
        )}
      </div>
      {done && (
        <div className="toast" role="status">
          <span className="wn-toast-text">
            Replaced {done.n.toLocaleString()} {done.n === 1 ? "match" : "matches"}
          </span>
          <button
            className="toast-action"
            onClick={() => {
              done.undo();
              setDone(null);
            }}
          >
            Undo
          </button>
        </div>
      )}
    </>
  );
}
