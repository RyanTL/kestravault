import { useEffect, useState } from "react";
import {
  Check,
  ChevronRight,
  CircleAlert,
  FilePlus2,
  FileText,
  Loader2,
  Redo2,
  Undo2,
} from "lucide-react";
import {
  AI_REVIEW_CHANGED,
  api,
  keepPageChanges,
  reviewReply,
  ReviewConflict,
  type ReplyChanges,
  type ThreadMessage,
  type ToolActivity,
} from "../api";
import { AI_REPLY_DONE, changesSummary } from "../aiWatch";
import { AiAvatar } from "./AiAvatar";

// ── Watching and reviewing what Kestra AI does ───────────────────────────────
// Modeled on AI agent: while it works, a live log of its steps with
// the one running now and a timer; once it's done, the log folds into "Worked
// for 42s" and, when it changed pages, a card to keep or undo the changes
// (with redo after an undo). Pages it changed also show a banner until the
// changes are reviewed.

/** 0:07, 1:42, 12:05 */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** 7s, 1m 42s */
export function duration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

/**
 * What the reply is doing (live) or did (folded). `writing` is true once text
 * arrived after the last step, so the live line reads "Writing" not "Thinking".
 */
export function WorkLog(props: { message: ThreadMessage; writing: boolean; onNavigate: (path: string) => void }) {
  const m = props.message;
  const live = m.status === "streaming";
  const now = useNow(live);
  const [open, setOpen] = useState(false);
  const steps = m.steps ?? [];
  if (!live && !steps.length) return null;
  // While text streams with no tool use, the text itself shows progress.
  if (live && !steps.length && !m.current && m.content) return null;

  if (live) {
    const doing = m.current ?? (props.writing ? "Writing" : "Thinking");
    return (
      <div className="work-log is-live">
        {steps.length > 0 && <StepList steps={steps} onNavigate={props.onNavigate} />}
        <div className="work-now">
          <Loader2 size={13} className="spin" />
          <span className="work-now-label shimmer">{doing}…</span>
          <span className="work-time">{clock(now - m.createdAt)}</span>
        </div>
      </div>
    );
  }

  const took = m.updatedAt ? duration(m.updatedAt - m.createdAt) : null;
  const failed = steps.filter((s) => !s.ok).length;
  return (
    <div className={`work-log${open ? " is-open" : ""}`}>
      <button className="work-summary" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <ChevronRight size={13} className="work-chevron" />
        <span>
          {took ? `Worked for ${took}` : "Worked"} · {steps.length} step{steps.length === 1 ? "" : "s"}
          {failed ? ` · ${failed} failed` : ""}
        </span>
      </button>
      {open && <StepList steps={steps} onNavigate={props.onNavigate} />}
    </div>
  );
}

function StepList(props: { steps: ToolActivity[]; onNavigate: (path: string) => void }) {
  return (
    <ul className="tool-steps">
      {props.steps.map((s, i) => (
        <li key={i} className={s.ok ? "" : "failed"}>
          {s.ok ? <Check size={12} /> : <CircleAlert size={12} />}
          {s.pageId ? (
            <button onClick={() => props.onNavigate(`/p/${s.pageId}`)}>{s.label}</button>
          ) : (
            <span>{s.label}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Undo / redo / keep for one reply, with the "edited since" question in between.
 * With `keepPageId`, Keep closes every reply still waiting on that page (the banner).
 */
function useReview(messageId: string, onChanges: (c: ReplyChanges | null) => void, keepPageId?: string) {
  const [busy, setBusy] = useState<"undo" | "redo" | "keep" | null>(null);
  const [conflict, setConflict] = useState<{ action: "undo" | "redo"; message: string } | null>(null);
  const [error, setError] = useState("");
  async function run(action: "undo" | "redo" | "keep", force = false) {
    setBusy(action);
    setError("");
    try {
      if (action === "keep" && keepPageId) {
        await keepPageChanges(keepPageId);
        onChanges(null);
      } else onChanges(await reviewReply(messageId, action, force));
      setConflict(null);
    } catch (err) {
      if (err instanceof ReviewConflict && action !== "keep") setConflict({ action, message: err.message });
      else setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }
  return { busy, conflict, error, run, cancel: () => setConflict(null) };
}

/** Under a finished reply that changed pages: what it changed, and Keep / Undo (Redo after an undo). */
export function ChangesCard(props: {
  messageId: string;
  changes: ReplyChanges;
  onChanges: (c: ReplyChanges | null) => void;
  onNavigate: (path: string) => void;
}) {
  const { changes } = props;
  const r = useReview(props.messageId, props.onChanges);
  const summary = changesSummary(changes);
  const count = changes.pages.length;

  if (r.conflict)
    return (
      <div className="changes-card is-warning" role="alert">
        <div className="changes-head">
          <CircleAlert size={14} />
          <span>{r.conflict.message}</span>
        </div>
        <div className="changes-actions">
          <button className="changes-btn" onClick={r.cancel}>
            Cancel
          </button>
          <button className="changes-btn is-danger" disabled={!!r.busy} onClick={() => void r.run(r.conflict!.action, true)}>
            {r.busy ? <Loader2 size={13} className="spin" /> : r.conflict.action === "undo" ? <Undo2 size={13} /> : <Redo2 size={13} />}
            {r.conflict.action === "undo" ? "Undo anyway" : "Redo anyway"}
          </button>
        </div>
      </div>
    );

  if (changes.review !== "pending") {
    const undone = changes.review === "undone";
    return (
      <div className="changes-line">
        {undone ? <Undo2 size={13} /> : <Check size={13} />}
        <span>
          {undone ? "Undid" : "Kept"} changes to {count} page{count === 1 ? "" : "s"}
        </span>
        <button disabled={!!r.busy} onClick={() => void r.run(undone ? "redo" : "undo")}>
          {r.busy && <Loader2 size={12} className="spin" />}
          {undone ? "Redo" : "Undo"}
        </button>
        {r.error && <span className="changes-error">{r.error}</span>}
      </div>
    );
  }

  const shown = changes.pages.slice(0, 5);
  const more = changes.pages.length - shown.length;
  return (
    <div className="changes-card">
      <div className="changes-head">
        <span className="changes-title">{summary}</span>
      </div>
      <div className="changes-pages">
        {shown.map((p) => (
          <button key={p.id} className="changes-page" onClick={() => props.onNavigate(`/p/${p.id}`)} title={p.title}>
            {p.created ? <FilePlus2 size={13} /> : <FileText size={13} />}
            <span>{p.title}</span>
            {p.created && <em>New</em>}
          </button>
        ))}
        {more > 0 && <span className="changes-more">and {more} more</span>}
      </div>
      {r.error && <div className="changes-error">{r.error}</div>}
      <div className="changes-actions">
        <button className="changes-btn" disabled={!!r.busy} onClick={() => void r.run("undo")} title="Put every page back as it was">
          {r.busy === "undo" ? <Loader2 size={13} className="spin" /> : <Undo2 size={13} />} Undo
        </button>
        <button className="changes-btn is-primary" disabled={!!r.busy} onClick={() => void r.run("keep")}>
          {r.busy === "keep" ? <Loader2 size={13} className="spin" /> : <Check size={13} />} Keep
        </button>
      </div>
    </div>
  );
}

interface Pending {
  threadId: string;
  messageId: string;
  changes: ReplyChanges;
}

/** On a page Kestra AI changed: "Kestra AI edited this page · Review · Undo · Keep", until reviewed. */
export function PageReviewBar(props: { pageId: string; onOpenChat: (threadId: string) => void }) {
  const [pending, setPending] = useState<Pending | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void api
        .get<{ pending: Pending | null }>(`/api/ai/changes?page=${encodeURIComponent(props.pageId)}`)
        .then((r) => alive && setPending(r.pending))
        .catch(() => {});
    load();
    addEventListener(AI_REVIEW_CHANGED, load);
    addEventListener(AI_REPLY_DONE, load);
    return () => {
      alive = false;
      removeEventListener(AI_REVIEW_CHANGED, load);
      removeEventListener(AI_REPLY_DONE, load);
    };
  }, [props.pageId]);
  if (!pending) return null;
  return <PageReviewInner key={pending.messageId} pending={pending} pageId={props.pageId} onOpenChat={props.onOpenChat} onDone={() => setPending(null)} />;
}

function PageReviewInner(props: { pending: Pending; pageId: string; onOpenChat: (threadId: string) => void; onDone: () => void }) {
  const { pending } = props;
  const r = useReview(pending.messageId, () => props.onDone(), props.pageId);
  const self = pending.changes.pages.find((p) => p.id === props.pageId);
  const others = pending.changes.pages.length - 1;
  const what = self?.created ? "created this page" : "edited this page";
  return (
    <div className={`ai-review-bar${r.conflict ? " is-warning" : ""}`} role="status">
      <AiAvatar size={16} />
      <span className="ai-review-text">
        {r.conflict ? r.conflict.message : `Kestra AI ${what}${others > 0 ? ` and ${others} other${others === 1 ? "" : "s"}` : ""}.`}
      </span>
      {r.error && <span className="changes-error">{r.error}</span>}
      <span className="ai-review-actions">
        {r.conflict ? (
          <>
            <button className="changes-btn" onClick={r.cancel}>
              Cancel
            </button>
            <button className="changes-btn is-danger" disabled={!!r.busy} onClick={() => void r.run("undo", true)}>
              <Undo2 size={13} /> Undo anyway
            </button>
          </>
        ) : (
          <>
            <button className="changes-btn is-quiet" onClick={() => props.onOpenChat(pending.threadId)}>
              Review in chat
            </button>
            <button className="changes-btn" disabled={!!r.busy} onClick={() => void r.run("undo")}>
              {r.busy === "undo" ? <Loader2 size={13} className="spin" /> : <Undo2 size={13} />} Undo
            </button>
            <button className="changes-btn is-primary" disabled={!!r.busy} onClick={() => void r.run("keep")}>
              {r.busy === "keep" ? <Loader2 size={13} className="spin" /> : <Check size={13} />} Keep
            </button>
          </>
        )}
      </span>
    </div>
  );
}
