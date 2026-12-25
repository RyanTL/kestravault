import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MessageCircle } from "lucide-react";
import {
  DRAFT,
  draftKey,
  dropDraft,
  goToComment,
  isPageThread,
  onMarksMoved,
  openThreads,
  stateOf,
  threadsOf,
  unsentIn,
  useComments,
  type Thread,
} from "../comments";
import { markClass } from "../editor/commentMarks";
import { useIsTouch } from "../mobile";
import { DraftCard, ThreadView, type CommentsContext } from "./Comments";

// ── Comments beside their text ───────────────────────────────────────────────
// with room for it, the page moves over and each open thread is a
// card in the right margin, level with its text; cards make way for each other
// and for the one that's open. In a narrow window a bubble with the count sits
// at the end of the line instead, and the thread opens under its text. On a
// phone it comes up from the bottom. With the Discussions panel open they're
// all there, so nothing shows here but the highlights.

/** The narrowest page the cards fit beside. */
const MARGIN_FROM = 960;
const GAP = 10;

/** Where a thread's text is, in the page's own coordinates. */
interface Spot {
  top: number;
  bottom: number;
  left: number;
  block: string;
}

const px = (n: number) => Math.round(n);

export function CommentsLayer(props: {
  cx: CommentsContext;
  /** The page these are drawn over. */
  article: HTMLElement;
  /** The Discussions panel is open beside it. */
  panel: boolean;
  onPanel: () => void;
}) {
  const { cx, article, panel } = props;
  const { pageId } = cx;
  const { comments, loaded, draft, open, goTo } = useComments(pageId);
  const touch = useIsTouch();
  const [spots, setSpots] = useState<Record<string, Spot>>({});
  const [wide, setWide] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);

  const threads = useMemo(() => threadsOf(comments).filter((t) => !t.root.resolvedAt && !isPageThread(t)), [comments]);
  const anchors = useMemo(
    () => [...threads.map((t) => ({ id: t.id, block: t.root.blockId })), ...(draft ? [{ id: DRAFT, block: draft.blockId }] : [])],
    [threads, draft],
  );

  // ── Measuring ──
  const measure = useCallback(() => {
    const box = article.getBoundingClientRect();
    const next: Record<string, Spot> = {};
    for (const { id, block } of anchors) {
      const marks = [...article.querySelectorAll<HTMLElement>(`.${CSS.escape(markClass(id))}`)];
      // Its words were taken out: beside the block they were in.
      const el = marks[0] ?? (block && article.querySelector<HTMLElement>(`.bn-block-outer[data-id="${CSS.escape(block)}"] .bn-block-content`));
      if (!el) continue;
      const first = el.getClientRects()[0];
      if (!first) continue; // in a closed toggle
      const last = (marks.at(-1) ?? el).getBoundingClientRect();
      const inBlock = el.closest<HTMLElement>(".bn-block-outer")?.dataset.id ?? id;
      next[id] = { top: px(first.top - box.top), bottom: px(last.bottom - box.top), left: px(first.left - box.left), block: inBlock };
    }
    setSpots((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    setWide((article.parentElement?.clientWidth ?? 0) >= MARGIN_FROM);
  }, [article, anchors]);

  useEffect(() => {
    let frame = 0;
    const soon = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    soon();
    const off = onMarksMoved(pageId, soon);
    const size = new ResizeObserver(soon);
    size.observe(article);
    if (article.parentElement) size.observe(article.parentElement);
    article.addEventListener("load", soon, true); // a picture above it
    return () => {
      cancelAnimationFrame(frame);
      off();
      size.disconnect();
      article.removeEventListener("load", soon, true);
    };
  }, [measure, article, pageId]);

  const placed = threads.filter((t) => spots[t.id]);
  const margin = wide && !touch && !panel && (placed.length > 0 || (!!draft && !!spots[DRAFT]));
  useLayoutEffect(() => {
    if (margin) article.dataset.comments = "margin";
    else delete article.dataset.comments;
    return () => void delete article.dataset.comments;
  }, [article, margin]);

  // ── Going to one, from the Inbox or a link ──
  const { onPanel } = props;
  useEffect(() => {
    if (!goTo || !loaded) return;
    const c = comments.find((x) => x.id === goTo);
    if (!c) return goToComment(pageId, null); // deleted since
    const id = c.parentId ?? c.id;
    const root = comments.find((x) => x.id === id);
    const arrive = (el: Element | null | undefined) => {
      goToComment(pageId, null);
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      openThreads(pageId, [id]);
    };
    const onPage = article.querySelector(`.kv-cm-page [data-comment="${CSS.escape(goTo)}"]`);
    if (onPage) return arrive(onPage);
    if (spots[id]) return arrive(article.querySelector(`.${CSS.escape(markClass(id))}, .bn-block-outer[data-id="${CSS.escape(spots[id].block)}"]`));
    const inPanel = () => {
      arrive(null);
      onPanel();
    };
    if (root?.resolvedAt) return inPanel();
    // The page's text may still be on its way.
    const late = setTimeout(inPanel, 4000);
    return () => clearTimeout(late);
  }, [goTo, loaded, comments, spots, pageId, article, onPanel]);

  // ── Closing ──
  const close = useCallback(() => {
    const { draft: d } = stateOf(pageId);
    if (d && unsentIn(draftKey(pageId, DRAFT)).length) return openThreads(pageId, [DRAFT]); // not what's been written
    dropDraft(pageId);
    openThreads(pageId, []);
  }, [pageId]);
  useEffect(() => {
    if (!open.length || panel) return;
    const down = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest(".kv-cm-card, .kv-cm-bubble, .kv-cm-page, .popover, .kv-slash, .kv-datepick, .kv-bm-layer, .kv-cm-sheet")) return;
      close();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && !document.querySelector(".popover, .kv-slash") && close();
    document.addEventListener("mousedown", down, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down, true);
      document.removeEventListener("keydown", key);
    };
  }, [open.length, panel, close]);

  // Tapping commented text puts the cursor in it: the keyboard makes way for the sheet (a new comment's field takes it).
  useEffect(() => {
    if (touch && !panel && open.length && !open.includes(DRAFT)) (document.activeElement as HTMLElement | null)?.blur();
  }, [touch, panel, open]);

  // ── The cards in the margin ──
  const rail = useRef<HTMLDivElement>(null);
  const active = open[0] ?? null;
  const layout = useCallback(() => {
    const cards = [...(rail.current?.children ?? [])] as HTMLElement[];
    const items = cards
      .filter((el) => el.dataset.id && spots[el.dataset.id])
      .map((el) => ({ el, want: spots[el.dataset.id!]!.top - 4, height: el.offsetHeight, top: 0 }))
      .sort((a, b) => a.want - b.want);
    const pin = Math.max(0, items.findIndex((i) => i.el.dataset.id === active));
    // The open one is level with its text; the ones above it move up, the ones below it down.
    items.forEach((item, i) => {
      if (i < pin) return;
      const before = items[i - 1];
      item.top = i === pin || !before ? item.want : Math.max(item.want, before.top + before.height + GAP);
    });
    for (let i = pin - 1; i >= 0; i--) items[i]!.top = Math.min(items[i]!.want, items[i + 1]!.top - GAP - items[i]!.height);
    for (const { el, top } of items) {
      el.style.top = `${top}px`;
      el.style.visibility = "visible";
    }
  }, [spots, active]);
  const shownIds = placed.map((t) => t.id).join() + (draft ? DRAFT : "");
  useLayoutEffect(() => {
    if (!margin || !rail.current) return;
    layout();
    const sizes = new ResizeObserver(layout);
    for (const el of rail.current.children) sizes.observe(el);
    return () => sizes.disconnect();
  }, [margin, layout, shownIds]);

  const draftCard = draft && (
    <DraftCard
      cx={cx}
      draft={draft}
      quote={!margin}
      onEscape={() => {
        if (unsentIn(draftKey(pageId, DRAFT)).length && !confirm("Discard this comment?")) return;
        dropDraft(pageId);
      }}
      onSent={(id) => {
        dropDraft(pageId);
        openThreads(pageId, touch ? [] : [id]);
      }}
    />
  );
  const lit = [...new Set([...open, ...(hovered ? [hovered] : [])])];
  const highlight = lit.length > 0 && (
    <style>{`${lit.map((id) => `.kv-editor .${CSS.escape(markClass(id))}`).join(",")}{--cm-mark:var(--cm-mark-on);--sg-add:var(--sg-add-on);--sg-del:var(--sg-del-on)}`}</style>
  );

  if (panel) return highlight;

  if (margin)
    return (
      <>
        {highlight}
        <div ref={rail} className="kv-cm-rail">
          {placed.map((t) => (
            <div
              key={t.id}
              data-id={t.id}
              className={`kv-cm-card${active === t.id ? " is-open" : ""}`}
              onClick={() => active !== t.id && openThreads(pageId, [t.id])}
              onMouseEnter={() => setHovered(t.id)}
              onMouseLeave={() => setHovered(null)}
            >
              <ThreadView cx={cx} thread={t} open={active === t.id} />
            </div>
          ))}
          {draftCard && spots[DRAFT] && (
            <div data-id={DRAFT} className="kv-cm-card is-open">
              {draftCard}
            </div>
          )}
        </div>
      </>
    );

  const showing = placed.filter((t) => open.includes(t.id));
  const cards = (
    <>
      {showing.map((t) => (
        <ThreadView key={t.id} cx={cx} thread={t} open quote />
      ))}
      {open.includes(DRAFT) && draftCard}
    </>
  );
  const any = showing.length > 0 || (!!draft && open.includes(DRAFT));

  if (touch)
    return (
      <>
        {highlight}
        {any &&
          createPortal(
            <div className="kv-cm-sheet-layer">
              <div className="kv-cm-sheet-back" onClick={close} />
              <div className="kv-cm-sheet" role="dialog" aria-label="Comments">
                {cards}
              </div>
            </div>,
            document.querySelector(".app") ?? document.body,
          )}
      </>
    );

  const spot = spots[showing[0]?.id ?? DRAFT];
  const bubbles = new Map<string, Thread[]>();
  for (const t of placed) bubbles.set(spots[t.id]!.block, [...(bubbles.get(spots[t.id]!.block) ?? []), t]);
  return (
    <>
      {highlight}
      {[...bubbles].map(([block, ts]) => {
        const count = ts.reduce((n, t) => n + 1 + t.replies.length, 0);
        return (
          <button
            key={block}
            className="kv-cm-bubble"
            style={{ top: Math.min(...ts.map((t) => spots[t.id]!.top)) }}
            title={ts.some((t) => t.root.suggestion) ? "Suggested edits and comments" : `${count} ${count === 1 ? "comment" : "comments"}`}
            onClick={() => (ts.some((t) => open.includes(t.id)) ? close() : openThreads(pageId, ts.map((t) => t.id)))}
          >
            <MessageCircle size={16} strokeWidth={1.8} />
            {count}
          </button>
        );
      })}
      {any && spot && (
        <div className="kv-cm-card is-open is-pop" style={{ top: spot.bottom + 6, left: Math.max(12, Math.min(spot.left, article.clientWidth - 372)) }}>
          {cards}
        </div>
      )}
    </>
  );
}
