import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowUp, AtSign, Check, Link2, Loader2, MessageCircle, MoreHorizontal, Pencil, PenLine, RotateCcw, SmilePlus, Trash2, X } from "lucide-react";
import { openChat } from "../aiWatch";
import { aiLockSource } from "../aiLock";
import { api, type AiModel, type Comment, type Page, type User } from "../api";
import {
  deleteComment,
  draftKey,
  editComment,
  isBlank,
  keepUnsent,
  loadComments,
  partsOf,
  postComment,
  reactTo,
  resolveThread,
  sayTyping,
  settleSuggestions,
  unsentIn,
  useComments,
  type CommentDraft,
  type LabelOf,
  type Thread,
} from "../comments";
import { DateMention, PageMention, UserMention } from "../editor/Mention";
import { mentionWords } from "../editor/mentionWords";
import { isTouch } from "../mobile";
import type { Workspace } from "../store";
import type { TitlePart } from "../../shared/mention.ts";
import type { SuggestedChange } from "../../shared/suggestions.ts";
import { AiAvatar } from "./AiAvatar";
import { ChangesCard } from "./AiReview";
import { EmojiPicker } from "./EmojiPicker";
import { Markdown } from "./Markdown";
import { useMentionField } from "./MentionField";

// ── Comments ─────────────────────────────────────────────────────────────────
// A thread and what's in it, the same wherever it shows: beside its text
// (CommentsLayer), under the page's title, in the Discussions panel. Modeled
// on a comment's tools appear on hover (add a reaction, resolve,
// •••), replies hang on a line under the first one, and Enter sends.
// Mentioning Kestra AI asks it, and it answers in the thread.

/** What every comment on a page needs. */
export interface CommentsContext {
  pageId: string;
  user: User;
  members: User[];
  model: AiModel;
  aiLocked: boolean;
  label: LabelOf;
  onNavigate: (path: string) => void;
}

export function useCommentsContext(page: Page, ws: Workspace, user: User, model: AiModel, onNavigate: (path: string) => void): CommentsContext {
  const { tree, members } = ws;
  const go = useRef(onNavigate);
  go.current = onNavigate;
  const aiLocked = !!aiLockSource(tree.byId, page) || !!page.archivedAt;
  return useMemo(
    () => ({ pageId: page.id, user, members, model, aiLocked, label: (m) => mentionWords({ tree, members }, m), onNavigate: (path) => go.current(path) }),
    [page.id, user, members, model, aiLocked, tree],
  );
}

/** "Just now", "5m", "3h", then the day. */
export function commentTime(t: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "Just now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  const d = new Date(t);
  const year = d.getFullYear() !== new Date(now).getFullYear();
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) });
}

const failed = (what: string) => (err: Error) => alert(`Couldn't ${what}: ${err.message}`);
const isAi = (c: Pick<Comment, "via" | "ai">) => !!c.ai || c.via === "Kestra AI";

export function CommentAvatar({ comment, members, size = 24 }: { comment: Pick<Comment, "userId" | "via" | "ai">; members: User[]; size?: number }) {
  if (isAi(comment)) return <AiAvatar size={size} />;
  const who = members.find((m) => m.id === comment.userId);
  return (
    <span className="avatar" style={{ background: who?.color ?? "#8f8f8f", width: size, height: size }}>
      {who?.name[0]?.toUpperCase() ?? "?"}
    </span>
  );
}

// ── The field ──

/** Where a comment is written. What's typed stays if its card folds before it's sent. */
export function CommentField(props: {
  cx: CommentsContext;
  /** Names this field on its page: a thread's id, "draft", "page". */
  name: string;
  /** The thread people are told you're typing in. */
  typingIn?: string;
  placeholder: string;
  initial?: TitlePart[];
  autoFocus?: boolean;
  /** Shown by what's sent instead of by the arrow (editing one). */
  save?: { onCancel: () => void };
  onSend: (parts: TitlePart[]) => Promise<unknown>;
  onEscape?: () => void;
  /** Left with nothing in it. */
  onLeave?: () => void;
}) {
  const { cx } = props;
  const key = draftKey(cx.pageId, props.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [blank, setBlank] = useState(() => isBlank(unsentIn(key).length ? unsentIn(key) : (props.initial ?? [])));
  const field = useMentionField({
    initial: () => (unsentIn(key).length ? unsentIn(key) : (props.initial ?? [])),
    pageId: cx.pageId,
    iconSize: 14,
    lines: true,
    ai: !cx.aiLocked,
    onChange: (parts) => {
      setBlank(isBlank(parts));
      keepUnsent(key, isBlank(parts) ? [] : parts);
      if (props.typingIn) sayTyping(cx.pageId, isBlank(parts) ? null : props.typingIn);
    },
  });

  useEffect(() => {
    const el = field.ref.current;
    if (!props.autoFocus || !el) return;
    el.focus({ preventScroll: true });
    getSelection()?.selectAllChildren(el);
    getSelection()?.collapseToEnd();
  }, []);

  const send = async () => {
    const parts = field.read();
    if (isBlank(parts) || busy) return;
    setBusy(true);
    setError("");
    if (props.typingIn) sayTyping(cx.pageId, null);
    // Out of the field at once; back in it if it can't be sent.
    keepUnsent(key, []);
    try {
      await props.onSend(parts);
      field.redraw([]);
      setBlank(true);
    } catch (err) {
      keepUnsent(key, parts);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const at = () => {
    field.ref.current?.focus();
    const before = field.read().at(-1);
    document.execCommand("insertText", false, typeof before === "string" && !/\s$/.test(before) ? " @" : "@");
  };

  return (
    <div className={`kv-cm-field${busy ? " is-busy" : ""}${blank ? "" : " has-text"}${props.save ? " is-edit" : ""}`}>
      <div
        key={field.version}
        {...field.field}
        className="kv-cm-input"
        aria-label={props.placeholder}
        aria-multiline
        data-placeholder={field.empty ? props.placeholder : undefined}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || field.onKeyDown(e)) return;
          if (e.key === "Enter" && !e.shiftKey && !isTouch()) {
            e.preventDefault();
            void send();
          } else if (e.key === "Enter") {
            e.preventDefault();
            document.execCommand("insertLineBreak");
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            if (props.save) props.save.onCancel();
            else {
              e.currentTarget.blur();
              props.onEscape?.();
            }
          } else if ((e.metaKey || e.ctrlKey) && ["b", "i", "u"].includes(e.key.toLowerCase())) e.preventDefault();
        }}
        onBlur={() => {
          field.closeMenu();
          if (blank && !busy) props.onLeave?.();
        }}
      >
        {field.children}
      </div>
      <div className="kv-cm-field-tools">
        <button className="kv-cm-tool" title="Mention a person, page or date" aria-label="Mention" onMouseDown={(e) => e.preventDefault()} onClick={at}>
          <AtSign size={16} strokeWidth={1.8} />
        </button>
        {props.save ? (
          <>
            <button className="kv-cm-cancel" onClick={props.save.onCancel}>
              Cancel
            </button>
            <button className="kv-cm-save" disabled={blank || busy} onClick={() => void send()}>
              Save
            </button>
          </>
        ) : (
          <button className="kv-cm-send" title="Send" aria-label="Send" disabled={blank || busy} onMouseDown={(e) => e.preventDefault()} onClick={() => void send()}>
            {busy ? <Loader2 size={14} className="spin" /> : <ArrowUp size={15} strokeWidth={2.4} />}
          </button>
        )}
      </div>
      {error && <div className="kv-cm-error">{error}</div>}
      {field.menu}
    </div>
  );
}

// ── One comment ──

const URL_RE = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;

function linked(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(URL_RE)) {
    out.push(
      text.slice(at, m.index),
      <a key={m.index} href={m[0]} target="_blank" rel="noreferrer">
        {m[0]}
      </a>,
    );
    at = m.index + m[0].length;
  }
  out.push(text.slice(at));
  return out;
}

function CommentText({ comment, cx }: { comment: Comment; cx: CommentsContext }) {
  if (isAi(comment)) return <Markdown text={comment.bodyMd ?? comment.body} onNavigate={cx.onNavigate} />;
  return partsOf(comment).map((p, i) => (
    <Fragment key={i}>
      {typeof p === "string" ? (
        linked(p)
      ) : p.kind === "page" ? (
        <PageMention id={p.id} />
      ) : p.kind === "user" ? (
        <UserMention id={p.id} />
      ) : (
        <DateMention value={p.date} editable={false} onChange={() => {}} />
      )}
    </Fragment>
  ));
}

/** What Kestra AI is doing, why it stopped, and what it changed. */
function AiState({ comment, cx }: { comment: Comment; cx: CommentsContext }) {
  const ai = comment.ai!;
  const [stopping, setStopping] = useState(false);
  if (ai.status === "streaming")
    return (
      <div className="kv-cm-working" role="status">
        <Loader2 size={13} className="spin" />
        <span className="shimmer">{ai.current ?? "Thinking"}…</span>
        {ai.threadId && (
          <button
            disabled={stopping}
            onClick={() => {
              setStopping(true);
              void api.post(`/api/ai/threads/${ai.threadId}/stop`).catch(failed("stop it"));
            }}
          >
            Stop
          </button>
        )}
      </div>
    );
  return (
    <>
      {ai.status === "error" && <div className="kv-cm-error">{ai.error ?? "Something went wrong."}</div>}
      {(ai.status === "stopped" || ai.status === "interrupted") && <div className="kv-cm-note">{ai.status === "stopped" ? "Stopped" : "Interrupted when the server restarted"}</div>}
      {ai.changes && ai.messageId && (
        <ChangesCard
          messageId={ai.messageId}
          changes={ai.changes}
          onChanges={() => void loadComments(cx.pageId)}
          onNavigate={(path) => path !== `/p/${cx.pageId}` && cx.onNavigate(path)}
        />
      )}
    </>
  );
}

function CommentMenu(props: { anchor: DOMRect; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const { onClose } = props;
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const { anchor } = props;
    const below = anchor.bottom + 4;
    setPos({
      top: below + el.offsetHeight > innerHeight - 8 ? anchor.top - el.offsetHeight - 4 : below,
      left: Math.max(8, Math.min(anchor.right - el.offsetWidth, innerWidth - el.offsetWidth - 8)),
    });
  }, []);
  useEffect(() => {
    const down = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    addEventListener("mousedown", down, true);
    addEventListener("keydown", esc, true);
    return () => {
      removeEventListener("mousedown", down, true);
      removeEventListener("keydown", esc, true);
    };
  }, [onClose]);
  return createPortal(
    <div ref={ref} className="popover kv-cm-menu" role="menu" style={pos ?? { visibility: "hidden", top: 0, left: 0 }} onClick={onClose}>
      {props.children}
    </div>,
    document.body,
  );
}

/** What a suggested edit does, a line for each change; folded, only the first. */
function SuggestedText({ changes, open }: { changes: SuggestedChange[]; open: boolean }) {
  const q = (text: string) => `“${text}”`;
  const more = open ? 0 : changes.length - 1;
  if (!changes.length) return <div className="kv-cm-text kv-cm-change">Suggesting an edit…</div>;
  return (
    <div className="kv-cm-text kv-cm-changes">
      {changes.slice(0, open ? undefined : 1).map((c, i) => (
        <Fragment key={i}>
          {c.op === "replace" ? (
            <>
              <div className="kv-cm-change">
                Replace: <del>{q(c.text)}</del>
              </div>
              <div className="kv-cm-change">
                with: <ins>{q(c.to ?? "")}</ins>
              </div>
            </>
          ) : c.op === "format" ? (
            <div className="kv-cm-change">
              {c.to}: <ins>{q(c.text)}</ins>
            </div>
          ) : c.op === "type" ? (
            <div className="kv-cm-change">
              Turn into: <ins>{c.to}</ins>
              {c.text && ` ${q(c.text)}`}
            </div>
          ) : (
            <div className="kv-cm-change">
              {c.op === "add" ? "Add: " : "Delete: "}
              {c.op === "add" ? <ins>{c.lineBreak ? (c.to ?? "line break") : c.block ? c.text : q(c.text)}</ins> : <del>{c.lineBreak ? "line break" : c.block ? c.text : q(c.text)}</del>}
            </div>
          )}
        </Fragment>
      ))}
      {more > 0 && <div className="kv-cm-change is-more">{`… ${more} more`}</div>}
    </div>
  );
}

export function CommentItem({ comment: c, thread, cx, last, open: unfolded = true }: { comment: Comment; thread: Thread; cx: CommentsContext; last: boolean; open?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [picker, setPicker] = useState<{ top: number; left: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const first = c.id === thread.id;
  const own = c.userId === cx.user.id;
  const author = cx.members.find((m) => m.id === c.userId)?.name ?? "Former member";
  const names = (ids: string[]) => ids.map((id) => (id === cx.user.id ? "You" : (cx.members.find((m) => m.id === id)?.name ?? "Former member"))).join(", ");
  const react = (emoji: string) => {
    const on = !c.reactions.find((r) => r.emoji === emoji)?.userIds.includes(cx.user.id);
    void reactTo(cx.pageId, c.id, emoji, cx.user.id, on).catch(failed("react"));
  };
  const pickEmoji = (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    setPicker({ top: r.bottom + 4, left: r.right - 420 });
  };
  const open = menu || picker;
  const suggested = c.suggestion;
  const settle = (accept: boolean) => (e: React.MouseEvent) => {
    e.stopPropagation();
    settleSuggestions(cx.pageId, [c.id], accept);
  };

  return (
    <div className={`kv-cm${last ? " is-last" : ""}${open ? " is-open" : ""}`} data-comment={c.id}>
      {suggested ? (
        <span className="kv-cm-by" title="Suggested edit">
          <CommentAvatar comment={c} members={cx.members} />
          <PenLine size={9} strokeWidth={2.4} />
        </span>
      ) : (
        <CommentAvatar comment={c} members={cx.members} />
      )}
      <div className="kv-cm-main">
        <div className="kv-cm-head">
          <b>{isAi(c) ? "Kestra AI" : author}</b>
          {c.via && !isAi(c) && <span className="kv-cm-via">via {c.via}</span>}
          <time title={new Date(c.createdAt).toLocaleString()}>
            {commentTime(c.createdAt)}
            {c.editedAt ? " (edited)" : ""}
          </time>
          {!editing && (
            <span className="kv-cm-tools">
              {suggested && !suggested.outcome && (
                <>
                  <button title="Accept" aria-label="Accept suggestion" onClick={settle(true)}>
                    <Check size={16} strokeWidth={1.8} />
                  </button>
                  <button title="Reject" aria-label="Reject suggestion" onClick={settle(false)}>
                    <X size={16} strokeWidth={1.8} />
                  </button>
                </>
              )}
              <button title="Add reaction" aria-label="Add reaction" onClick={pickEmoji}>
                <SmilePlus size={16} strokeWidth={1.7} />
              </button>
              {first && !suggested && (
                <button
                  title={c.resolvedAt ? "Reopen" : "Resolve"}
                  aria-label={c.resolvedAt ? "Reopen" : "Resolve"}
                  onClick={(e) => {
                    e.stopPropagation();
                    void resolveThread(cx.pageId, c.id, !c.resolvedAt).catch(failed("resolve it"));
                  }}
                >
                  {c.resolvedAt ? <RotateCcw size={15} strokeWidth={1.8} /> : <Check size={16} strokeWidth={1.8} />}
                </button>
              )}
              <button title="More" aria-label="More actions" aria-haspopup="menu" onClick={(e) => setMenu(e.currentTarget.getBoundingClientRect())}>
                <MoreHorizontal size={16} strokeWidth={1.8} />
              </button>
            </span>
          )}
        </div>
        {editing ? (
          <CommentField
            cx={cx}
            name={`edit:${c.id}`}
            placeholder="Edit comment"
            initial={partsOf(c)}
            autoFocus
            save={{
              onCancel: () => {
                keepUnsent(draftKey(cx.pageId, `edit:${c.id}`), []);
                setEditing(false);
              },
            }}
            onSend={async (parts) => {
              await editComment(cx.pageId, c.id, parts, cx.label);
              setEditing(false);
            }}
          />
        ) : (
          suggested ? (
            <SuggestedText changes={suggested.changes} open={unfolded} />
          ) : (c.body || !c.ai) && (
            <div className={`kv-cm-text${isAi(c) ? " md" : ""}`}>
              <CommentText comment={c} cx={cx} />
            </div>
          )
        )}
        {c.ai && <AiState comment={c} cx={cx} />}
        {c.reactions.length > 0 && (
          <div className="kv-cm-reactions">
            {c.reactions.map((r) => (
              <button key={r.emoji} className={r.userIds.includes(cx.user.id) ? "is-mine" : ""} title={names(r.userIds)} aria-pressed={r.userIds.includes(cx.user.id)} onClick={() => react(r.emoji)}>
                {r.emoji} <span>{r.userIds.length}</span>
              </button>
            ))}
            <button className="is-add" title="Add reaction" aria-label="Add reaction" onClick={pickEmoji}>
              <SmilePlus size={14} strokeWidth={1.7} />
            </button>
          </div>
        )}
        {deleting && (
          <div className="kv-cm-confirm" role="alertdialog" aria-label="Delete this comment?">
            <span>Delete this comment?</span>
            <div>
              <button className="kv-cm-cancel" onClick={() => setDeleting(false)}>
                Cancel
              </button>
              <button className="kv-cm-delete" autoFocus onClick={() => void deleteComment(cx.pageId, c.id).catch(failed("delete it"))}>
                Delete
              </button>
            </div>
          </div>
        )}
        {copied && <div className="kv-cm-note">Link copied</div>}
      </div>
      {menu && (
        <CommentMenu anchor={menu} onClose={() => setMenu(null)}>
          {own && !isAi(c) && !suggested && (
            <button className="menu-item" role="menuitem" onClick={() => setEditing(true)}>
              <Pencil size={15} /> Edit
            </button>
          )}
          {c.ai?.threadId && (
            <button className="menu-item" role="menuitem" onClick={() => openChat(c.ai!.threadId!)}>
              <MessageCircle size={15} /> Open in chat
            </button>
          )}
          <button
            className="menu-item"
            role="menuitem"
            onClick={() =>
              void navigator.clipboard
                .writeText(`${location.origin}/p/${cx.pageId}#comment-${c.id}`)
                .then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1800);
                })
                .catch(failed("copy the link"))
            }
          >
            <Link2 size={15} /> Copy link
          </button>
          {own && (!suggested || suggested.outcome) && (
            <button className="menu-item danger" role="menuitem" onClick={() => setDeleting(true)}>
              <Trash2 size={15} /> Delete
            </button>
          )}
        </CommentMenu>
      )}
      {picker &&
        createPortal(
          <EmojiPicker
            anchor={picker}
            reaction
            onClose={() => setPicker(null)}
            onPick={(emoji) => {
              setPicker(null);
              if (emoji) react(emoji);
            }}
          />,
          document.body,
        )}
    </div>
  );
}

// ── A thread ──

export const CommentQuote = ({ children, onClick }: { children: string; onClick?: () => void }) => (
  <button className="kv-cm-quote" disabled={!onClick} onClick={onClick}>
    <span>{children}</span>
  </button>
);

/** A thread: folded to its first and last comment when it's long, or open with a field to answer in. */
export function ThreadView({ cx, thread, open, quote, onQuote }: { cx: CommentsContext; thread: Thread; open: boolean; quote?: boolean; onQuote?: () => void }) {
  const { typing, notice } = useComments(cx.pageId);
  const all = [thread.root, ...thread.replies];
  const hidden = !open && all.length > 3 ? all.length - 2 : 0;
  const shown = hidden ? [all[0]!, all.at(-1)!] : all;
  const writing = typing[thread.id];
  return (
    <div className={`kv-cm-thread${open ? " is-open" : ""}`}>
      {quote && thread.root.quote && <CommentQuote onClick={onQuote}>{thread.root.quote}</CommentQuote>}
      {shown.map((c, i) => (
        <Fragment key={c.id}>
          {hidden > 0 && i === 1 && <div className="kv-cm-more">{`Show ${hidden} more ${hidden === 1 ? "reply" : "replies"}`}</div>}
          <CommentItem comment={c} thread={thread} cx={cx} last={i === shown.length - 1 && !open} open={open} />
        </Fragment>
      ))}
      {writing && <div className="kv-cm-typing">{`${writing.join(" and ")} ${writing.length > 1 ? "are" : "is"} typing…`}</div>}
      {notice?.thread === thread.id && <div className="kv-cm-error">{notice.text}</div>}
      {open && (
        <div className="kv-cm-reply">
          <Me user={cx.user} />
          <CommentField
            cx={cx}
            name={thread.id}
            typingIn={thread.id}
            placeholder="Reply…"
            onSend={(parts) => postComment(cx.pageId, parts, { label: cx.label, model: cx.model, replyTo: thread.id })}
          />
        </div>
      )}
    </div>
  );
}

const Me = ({ user }: { user: User }) => (
  <span className="avatar" style={{ background: user.color }}>
    {user.name[0]?.toUpperCase()}
  </span>
);

/** Starting one, on what the draft is about. */
export function DraftCard({ cx, draft, quote, onSent, onEscape }: { cx: CommentsContext; draft: CommentDraft; quote?: boolean; onSent: (id: string) => void; onEscape: () => void }) {
  return (
    <div className="kv-cm-thread is-open">
      {quote && draft.quote && <CommentQuote>{draft.quote}</CommentQuote>}
      <div className="kv-cm-reply is-first">
        <Me user={cx.user} />
        <CommentField
          cx={cx}
          name="draft"
          placeholder="Add a comment…"
          autoFocus
          onEscape={onEscape}
          onSend={async (parts) => {
            const sent = await postComment(cx.pageId, parts, { label: cx.label, model: cx.model, draft });
            onSent(sent.id);
          }}
        />
      </div>
    </div>
  );
}

/** The discussion about the page as a whole. A comment goes in the open thread there is, or starts one. */
export function PageDiscussion({ cx, threads, autoFocus, onLeave }: { cx: CommentsContext; threads: Thread[]; autoFocus?: boolean; onLeave?: () => void }) {
  const { typing, notice } = useComments(cx.pageId);
  const current = threads.at(-1);
  const writing = typing[current?.id ?? "page"];
  return (
    <div className="kv-cm-page">
      {threads.map((t) => (
        <div key={t.id} className="kv-cm-thread">
          {[t.root, ...t.replies].map((c, i) => (
            <CommentItem key={c.id} comment={c} thread={t} cx={cx} last={i === t.replies.length && t !== current} />
          ))}
        </div>
      ))}
      {writing && <div className="kv-cm-typing">{`${writing.join(" and ")} ${writing.length > 1 ? "are" : "is"} typing…`}</div>}
      {notice && threads.some((t) => t.id === notice.thread) && <div className="kv-cm-error">{notice.text}</div>}
      <div className={`kv-cm-reply${current ? "" : " is-first"}`}>
        <Me user={cx.user} />
        <CommentField
          cx={cx}
          name="page"
          typingIn={current?.id ?? "page"}
          placeholder="Add a comment…"
          autoFocus={autoFocus}
          onLeave={onLeave}
          onSend={(parts) => postComment(cx.pageId, parts, { label: cx.label, model: cx.model, replyTo: current?.id })}
        />
      </div>
    </div>
  );
}
