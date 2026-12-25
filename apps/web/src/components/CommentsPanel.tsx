import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ListFilter, X } from "lucide-react";
import { goToComment, isPageThread, openThreads, postComment, settleSuggestions, threadsOf, useComments, type Thread } from "../comments";
import { markClass } from "../editor/commentMarks";
import { CommentField, ThreadView, type CommentsContext } from "./Comments";

// ── Discussions ──────────────────────────────────────────────────────────────
// Every thread on the page, newest first, open or resolved, in the side
// panel. Clicking one opens it here and shows its text in the page. The field
// at the bottom is for the page as a whole.

type Filter = "open" | "resolved" | "all";
const FILTERS: Record<Filter, string> = { open: "Open", resolved: "Resolved", all: "All" };
const latest = (t: Thread) => (t.replies.at(-1) ?? t.root).createdAt;

export function CommentsPanel({ cx, onClose }: { cx: CommentsContext; onClose: () => void }) {
  const { comments, loaded, open } = useComments(cx.pageId);
  const [picked, setPicked] = useState<Filter | null>(null);
  const [choosing, setChoosing] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const all = useMemo(() => threadsOf(comments).sort((a, b) => latest(b) - latest(a)), [comments]);
  // Come here for a resolved one: it's in the list.
  const filter = picked ?? (all.some((t) => open.includes(t.id) && t.root.resolvedAt) ? "all" : "open");
  const shown = all.filter((t) => filter === "all" || !t.root.resolvedAt === (filter === "open"));
  const suggested = all.filter((t) => t.root.suggestion && !t.root.resolvedAt).length;
  const pageThread = [...all].reverse().find((t) => isPageThread(t) && !t.root.resolvedAt);

  const first = open[0];
  useEffect(() => {
    if (first) list.current?.querySelector(`[data-comment="${CSS.escape(first)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [first, loaded]);

  const reveal = (t: Thread) => {
    openThreads(cx.pageId, [t.id]);
    const el =
      document.querySelector(`.kv-editor .${CSS.escape(markClass(t.id))}`) ??
      (t.root.blockId ? document.querySelector(`.kv-editor [data-id="${CSS.escape(t.root.blockId)}"]`) : document.querySelector(".page .kv-cm-page"));
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  return (
    <aside className="right-panel comments">
      <div className="rp-head">
        <span className="rp-title">Discussions</span>
        <span className="grow" />
        <span className="kv-cm-filter">
          <button className={`icon-btn${filter === "open" ? "" : " is-on"}`} title={`Showing: ${FILTERS[filter]}`} aria-haspopup="menu" aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>
            <ListFilter size={15} />
          </button>
          {choosing && (
            <>
              <div className="kv-cm-filter-back" onClick={() => setChoosing(false)} />
              <div className="kv-cm-filter-menu" role="menu">
                {(Object.keys(FILTERS) as Filter[]).map((f) => (
                  <button
                    key={f}
                    role="menuitemradio"
                    aria-checked={f === filter}
                    className="menu-item"
                    onClick={() => {
                      setPicked(f);
                      setChoosing(false);
                    }}
                  >
                    {FILTERS[f]}
                    <span className="grow" />
                    {f === filter && <Check size={14} />}
                  </button>
                ))}
              </div>
            </>
          )}
        </span>
        <button className="icon-btn" title="Close" onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      {suggested > 0 && filter !== "resolved" && (
        <div className="kv-cm-settle">
          <span className="grow">{`${suggested} suggested ${suggested === 1 ? "edit" : "edits"}`}</span>
          <button onClick={() => settleSuggestions(cx.pageId, null, false)}>Reject all</button>
          <button className="is-main" onClick={() => settleSuggestions(cx.pageId, null, true)}>
            Accept all
          </button>
        </div>
      )}
      <div className="comments-scroll" ref={list}>
        {loaded && !shown.length && (
          <div className="kv-cm-empty">
            {filter === "resolved" ? "No resolved discussions." : "No open discussions yet. Select text and press Comment, or write about the whole page below."}
          </div>
        )}
        {shown.map((t) => {
          const isOpen = open.includes(t.id);
          const n = t.replies.length;
          return (
            <div key={t.id} className={`kv-cm-entry${isOpen ? " is-open" : ""}`} onClick={() => !isOpen && reveal(t)}>
              {t.root.resolvedAt && (
                <span className={`kv-cm-resolved${t.root.suggestion?.outcome === "rejected" ? " is-rejected" : ""}`}>
                  {t.root.suggestion?.outcome === "rejected" ? <X size={12} strokeWidth={2.4} /> : <Check size={12} strokeWidth={2.4} />}{" "}
                  {t.root.suggestion?.outcome === "rejected" ? "Rejected" : t.root.suggestion?.outcome === "accepted" ? "Accepted" : "Resolved"}
                </span>
              )}
              <ThreadView cx={cx} thread={isOpen ? t : { ...t, replies: [] }} open={isOpen} quote onQuote={() => reveal(t)} />
              {n > 0 && (
                <button
                  className="kv-cm-replies"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isOpen) openThreads(cx.pageId, []);
                    else reveal(t);
                  }}
                >
                  {isOpen ? "Hide replies" : n === 1 ? "View reply" : `View ${n} replies`}
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className="kv-cm-panel-field">
        <CommentField
          cx={cx}
          name="panel"
          typingIn={pageThread?.id ?? "page"}
          placeholder="Comment on this page…"
          onSend={async (parts) => {
            const sent = await postComment(cx.pageId, parts, { label: cx.label, model: cx.model, replyTo: pageThread?.id });
            goToComment(cx.pageId, null);
            if (filter === "resolved") setPicked("open");
            openThreads(cx.pageId, [pageThread?.id ?? sent.id]);
          }}
        />
      </div>
    </aside>
  );
}
