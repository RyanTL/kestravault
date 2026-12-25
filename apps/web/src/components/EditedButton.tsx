import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Bot, ChevronLeft, ChevronRight, Image as ImageIcon, Square, SquareCheck } from "lucide-react";
import { api, type AiProvider, type Page, type PageEdit, type PageEditDetail, type User } from "../api";
import type { Workspace } from "../store";
import { AiAvatar } from "./AiAvatar";
import { ProviderLogo } from "./ProviderLogo";

// "Edited 7m ago" in the page header: when the page last changed,
// marked AI when an agent changed it, and a click opens its Activity: who
// edited it, through which agent, MCP client or app ("Edited by Ryan with
// Claude"), down to who created it (GET /api/pages/:id/edits). Clicking a
// line shows what it changed and where: the changed lines with a little text
// around them, under the heading each sits in, and clicking a change scrolls
// the page to it (GET /api/pages/:id/edits/detail). While this device has
// edits on their way to the server the button says so instead ("Saving…").

/** The agent named on an entry: Kestra AI, or an MCP client or app recognized by its name. */
function AgentMark({ via, size }: { via: string; size: number }) {
  if (via === "Kestra AI") return <AiAvatar size={size} />;
  const provider: AiProvider | null = /claude|anthropic/i.test(via)
    ? "claude"
    : /chatgpt|openai|codex|\bgpt/i.test(via)
      ? "openai"
      : /grok|xai/i.test(via)
        ? "xai"
        : null;
  return provider ? <ProviderLogo provider={provider} size={size} /> : <Bot size={size} strokeWidth={2} />;
}

/** "just now", "7m ago", "2d ago", then the date. */
export function editedAgo(t: number, now = Date.now()): string {
  const s = Math.round((now - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 30 * 86400) return `${Math.floor(s / 86400)}d ago`;
  const d = new Date(t);
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}),
  });
}

const VERB: Record<PageEdit["kind"], string> = {
  created: "Created by",
  edited: "Edited by",
  trashed: "Moved to Trash by",
  restored: "Restored by",
};

const DONE_TEXT: Partial<Record<PageEdit["kind"], string>> = {
  trashed: "Moved this page to Trash.",
  restored: "Brought this page back from Trash.",
};

type Hunk = PageEditDetail["hunks"][number];
type Line = Hunk["lines"][number];

/** A changed or surrounding line, drawn like the block it is. */
function DiffLine({ line }: { line: Line }) {
  const mark =
    line.style === "todo" ? (
      <Square size={12} />
    ) : line.style === "done" ? (
      <SquareCheck size={12} />
    ) : line.style === "image" ? (
      <ImageIcon size={12} />
    ) : line.style === "bullet" || line.style === "number" ? (
      "•"
    ) : null;
  return (
    <div className={`edit-line is-${line.op} s-${line.style}`}>
      {mark && <span className="edit-mark">{mark}</span>}
      <span className="edit-text">{line.text}</span>
    </div>
  );
}

export function EditedButton(props: {
  page: Page;
  ws: Workspace;
  /** What the sync status says while it isn't "saved" ("Saving…"), shown in place of the time. */
  saving?: string | null;
  savingTitle?: string;
  /** Scroll the page to the block with this text and flash it; false when it isn't on the page. */
  onLocate?: (text: string) => boolean;
}) {
  const { page, ws } = props;
  const [edits, setEdits] = useState<PageEdit[] | null>(null);
  const [open, setOpen] = useState(false);
  // The line opened on what it changed, and its details once loaded.
  const [chosen, setChosen] = useState<PageEdit | null>(null);
  const [detail, setDetail] = useState<PageEditDetail | null>(null);
  const [detailError, setDetailError] = useState(false);
  const [missing, setMissing] = useState<number | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const wrap = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const version = ws.pageActivityVersion[page.id] ?? 0;

  useEffect(() => setEdits(null), [page.id]);
  useEffect(() => {
    let live = true;
    api
      .get<{ edits: PageEdit[] }>(`/api/pages/${page.id}/edits`)
      .then((r) => live && setEdits(r.edits))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [page.id, version]);

  // "7m ago" keeps counting.
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [edits]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    addEventListener("mousedown", onDown, true);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("mousedown", onDown, true);
      removeEventListener("keydown", onKey);
    };
  }, [open]);
  useEffect(() => setOpen(false), [page.id]);
  useEffect(() => {
    if (!open) setChosen(null);
  }, [open]);

  // An opened line's details, again when the page's history changes under it.
  useEffect(() => {
    setMissing(null);
    if (!chosen) return setDetail(null);
    let live = true;
    setDetailError(false);
    api
      .get<{ detail: PageEditDetail }>(`/api/pages/${page.id}/edits/detail?ids=${chosen.ids.join(",")}`)
      .then((r) => live && setDetail(r.detail))
      .catch(() => live && setDetailError(true));
    return () => {
      live = false;
    };
  }, [chosen, page.id]);

  // Under the button, kept inside the window.
  useLayoutEffect(() => {
    if (!open || !wrap.current || !pop.current) return;
    const r = wrap.current.getBoundingClientRect();
    const w = pop.current.offsetWidth;
    setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left - 8, innerWidth - w - 8)) });
  }, [open, edits, chosen, detail]);

  const member = (id: string | null): User | undefined => ws.members.find((m) => m.id === id);
  const latest = edits?.[0];
  const at = latest?.at ?? page.updatedAt ?? page.createdAt;
  const byAgent = !!latest?.via;
  const anyAgent = !!edits?.some((e) => e.via);
  const who = latest
    ? `${VERB[latest.kind]} ${member(latest.userId)?.name ?? "someone"}${latest.via ? ` with ${latest.via}` : ""}, `
    : "";

  return (
    <div className="edited" ref={wrap}>
      <button
        className={`edited-btn${open ? " is-open" : ""}`}
        title={props.saving ? props.savingTitle : `${who}${new Date(at).toLocaleString()}`}
        onClick={() => setOpen((v) => !v)}
      >
        {props.saving ?? (
          <>
            {byAgent && <span className="ai-tag">AI</span>}
            Edited {editedAgo(at, now)}
          </>
        )}
      </button>
      {open && (
        <div
          className={`popover edited-pop${chosen ? " is-detail" : ""}`}
          ref={pop}
          style={pos ?? { visibility: "hidden" }}
          role="dialog"
          aria-label="Activity"
        >
          {chosen ? (
            renderDetail(chosen)
          ) : (
            <>
              <div className="edited-head">
                <span>Activity</span>
                {anyAgent && (
                  <span className="edited-ai-note">
                    <span className="ai-tag">AI</span> Page edited with AI
                  </span>
                )}
              </div>
              <div className="edited-list">
                {edits === null && <div className="edited-empty">Loading…</div>}
                {edits?.length === 0 && <div className="edited-empty">No activity yet.</div>}
                {edits?.map((e) =>
                  e.ids.length ? (
                    <button
                      key={e.id}
                      className="edited-row is-link"
                      title="See what changed"
                      onClick={() => setChosen(e)}
                    >
                      {rowBody(e)}
                    </button>
                  ) : (
                    <div key={e.id} className="edited-row">
                      {rowBody(e)}
                    </div>
                  ),
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );

  /** Who did it, with which agent, and when. */
  function rowBody(e: PageEdit) {
    const person = member(e.userId);
    const name = person?.name ?? "Someone";
    return (
      <>
        <span className="edited-avatar">
          <span className="avatar" style={{ background: person?.color ?? "#999" }}>
            {name[0]?.toUpperCase()}
          </span>
          {e.via && (
            <span className="edited-agent" title={e.via}>
              <AgentMark via={e.via} size={11} />
            </span>
          )}
        </span>
        <span className="edited-who">
          <span>
            {VERB[e.kind]} <b>{name}</b>
          </span>
          {e.via && <span>with {e.via}</span>}
        </span>
        <span className="edited-time" title={new Date(e.at).toLocaleString()}>
          {editedAgo(e.at, now).replace(/^j/, "J")}
        </span>
      </>
    );
  }

  /** A line of the Activity, opened: what it changed, and where on the page. */
  function renderDetail(e: PageEdit) {
    const empty =
      detail && !detail.title && !detail.hunks.length && !detail.lines.length
        ? (DONE_TEXT[e.kind] ?? "Nothing on the page changed in the end.")
        : null;
    return (
      <>
        <div className="edited-head">
          <button className="edited-back" onClick={() => setChosen(null)}>
            <ChevronLeft size={14} /> Activity
          </button>
          <span className="edited-ai-note">
            {new Date(e.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
          </span>
        </div>
        <div className="edited-list edited-detail">
          <div className="edited-row">{rowBody(e)}</div>
          {detailError && <div className="edited-empty">Couldn't load this change.</div>}
          {!detail && !detailError && <div className="edited-empty">Loading…</div>}
          {empty && <div className="edited-empty">{empty}</div>}
          {detail?.title && (
            <div className="edit-hunk">
              <div className="edit-where">Title</div>
              <DiffLine line={{ op: "del", text: detail.title.from || "Untitled", style: "p" }} />
              <DiffLine line={{ op: "add", text: detail.title.to || "Untitled", style: "p" }} />
            </div>
          )}
          {detail?.hunks.map((h, i) => {
            const where = (
              <div className="edit-where">
                <span className="grow">
                  {h.where ? (
                    <>
                      Under <b>{h.where}</b>
                    </>
                  ) : (
                    "Top of the page"
                  )}
                </span>
                {props.onLocate && h.anchor && (
                  <span className="edit-jump">
                    {missing === i ? "Not on the page anymore" : "Show on page"}
                    {missing !== i && <ChevronRight size={12} />}
                  </span>
                )}
              </div>
            );
            const body = h.lines.map((l, j) => <DiffLine key={j} line={l} />);
            return props.onLocate && h.anchor ? (
              <button
                key={i}
                className="edit-hunk is-link"
                title="Show this change on the page"
                onClick={() => setMissing(props.onLocate!(h.anchor!) ? null : i)}
              >
                {where}
                {body}
              </button>
            ) : (
              <div key={i} className="edit-hunk">
                {where}
                {body}
              </div>
            );
          })}
          {!!detail?.lines.length && (
            <div className="edit-hunk">
              <div className="edit-where">{page.isDatabase ? "Columns and views" : "Properties"}</div>
              {detail.lines.map((l, i) => (
                <div key={i} className="edit-line is-changed">
                  <span className="edit-text">{l}</span>
                </div>
              ))}
            </div>
          )}
          {!!detail?.more && (
            <div className="edited-empty">
              {detail.more} more changed line{detail.more === 1 ? "" : "s"}
            </div>
          )}
        </div>
      </>
    );
  }
}
