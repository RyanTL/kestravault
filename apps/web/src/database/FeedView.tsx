import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MoreHorizontal, Plus, SmilePlus } from "lucide-react";
import { api, type AiModel, type Comment, type DbView, type Page, type Property, type User } from "../api";
import { isPageThread, loadComments, threadsOf, useComments, withReaction } from "../comments";
import { EmojiPicker } from "../components/EmojiPicker";
import { PageDiscussion, commentTime, useCommentsContext } from "../components/Comments";
import { PageIcon } from "../components/PageIcon";
import { closePartialMarkdown } from "../editor/partialMarkdown";
import { pageTitle, useLocalPref, type Workspace } from "../store";
import { PropertyIcon, ValueView, anchorOf, type Anchor } from "./cells";
import { cardProperties, showsOnCard } from "./cards";
import type { Row } from "./query";
import type { LinkContext } from "./relation";
import type { RowTint } from "./rowTint";

const Blocks = lazy(() => import("../editor/AiBlockPreview").then((m) => ({ default: m.AiBlockPreview })));

// ── Feed ─────────────────────────────────────────────────────────────────────
// feed view: each row a post, with who wrote it and when, its title,
// properties and page, then reactions and the page's comments. For updates and
// journals that are read by scrolling. A post's text loads as it comes into
// sight, and a long one folds.

/** Posts shown at first, and added by "Load more". */
const LOAD = 10;
/** Taller than this, a post's page folds behind "Show more". */
const FOLD = 520;
/** An edit this soon after making a page is still writing it. */
const EDITED_AFTER = 10 * 60_000;

interface Post {
  markdown: string;
  /** The page goes on after this. */
  more: boolean;
  reactions: Comment["reactions"];
}

export function FeedView(props: {
  view: DbView;
  rows: Row[];
  properties: Property[];
  links: LinkContext;
  ws: Workspace;
  user: User;
  tint: RowTint;
  onOpen: (id: string) => void;
  onNavigate: (path: string) => void;
  onNew: () => void;
  onRowMenu: (rowId: string, anchor: Anchor) => void;
}) {
  const [count, setCount] = useState(LOAD);
  const shown = cardProperties(props.properties, props.view.config.hidden);
  const pages = useMemo(() => new Map(props.ws.pages.map((p) => [p.id, p])), [props.ws.pages]);
  const left = props.rows.length - count;
  return (
    <div className="db-feed">
      {props.rows.slice(0, count).map((row) => {
        const page = pages.get(row.id);
        return page && <FeedPost key={row.id} {...props} row={row} page={page} shown={shown} />;
      })}
      {left > 0 && (
        <button className="db-new-row" onClick={() => setCount(count + LOAD)}>
          Load {Math.min(left, LOAD)} more
        </button>
      )}
      <button className="db-new-row" onClick={props.onNew}>
        <Plus size={14} /> New page
      </button>
    </div>
  );
}

function FeedPost(props: Parameters<typeof FeedView>[0] & { row: Row; page: Page; shown: Property[] }) {
  const { row, page, ws, user } = props;
  const [model] = useLocalPref<AiModel>("kv-model", "sonnet");
  const cx = useCommentsContext(page, ws, user, model, props.onNavigate);
  const { comments } = useComments(page.id);
  const threads = useMemo(() => threadsOf(comments).filter((t) => isPageThread(t) && !t.root.resolvedAt), [comments]);
  const box = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  const [post, setPost] = useState<Post | null>(null);
  const [picker, setPicker] = useState<{ top: number; left: number } | null>(null);
  const version = ws.commentsVersion[page.id];

  useEffect(() => {
    const el = box.current;
    if (!el || seen) return;
    const watch = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: "400px" });
    watch.observe(el);
    return () => watch.disconnect();
  }, [seen]);
  useEffect(() => {
    if (!seen) return;
    let live = true;
    // Offline, a post is still its title and properties.
    api.get<Post>(`/api/pages/${page.id}/post`).then(
      (p) => live && setPost(p),
      () => undefined,
    );
    void loadComments(page.id).catch(() => {});
    return () => {
      live = false;
    };
  }, [seen, page.id, page.updatedAt, version]);

  const reactions = post?.reactions ?? [];
  const react = (emoji: string) => {
    const on = !reactions.find((r) => r.emoji === emoji)?.userIds.includes(user.id);
    setPost((p) => p && { ...p, reactions: withReaction(p.reactions, emoji, user.id, on) });
    api.post(`/api/pages/${page.id}/reactions`, { emoji, on }).catch((err: Error) => {
      setPost((p) => p && { ...p, reactions: withReaction(p.reactions, emoji, user.id, !on) });
      alert(`Couldn't react: ${err.message}`);
    });
  };
  const pick = (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    setPicker({ top: r.bottom + 4, left: Math.max(8, Math.min(r.left, innerWidth - 428)) });
  };
  const author = ws.members.find((m) => m.id === page.createdBy);
  const named = (ids: string[]) => ids.map((id) => (id === user.id ? "You" : (ws.members.find((m) => m.id === id)?.name ?? "Former member"))).join(", ");
  const values = props.shown.filter((p) => showsOnCard(p, row.values[p.id]));

  return (
    <article ref={box} className={`db-post${props.tint(row)}`} aria-label={pageTitle(row)}>
      <div className="db-post-tools">
        <button className="icon-btn" title="Add reaction" aria-label="Add reaction" onClick={pick}>
          <SmilePlus size={16} strokeWidth={1.8} />
        </button>
        <button className="icon-btn" title="More" aria-label="More actions" aria-haspopup="menu" onClick={(e) => props.onRowMenu(row.id, anchorOf(e.currentTarget))}>
          <MoreHorizontal size={16} strokeWidth={1.8} />
        </button>
      </div>
      {props.view.config.showAuthor !== false && (
        <div className="db-post-by">
          <span className="avatar" style={{ background: author?.color ?? "#8f8f8f" }}>
            {author?.name[0]?.toUpperCase() ?? "?"}
          </span>
          <b>{author?.name ?? "Former member"}</b>
          <time title={new Date(page.createdAt).toLocaleString()}>
            {commentTime(page.createdAt)}
            {page.updatedAt - page.createdAt > EDITED_AFTER && " (edited)"}
          </time>
        </div>
      )}
      <h2 className="db-post-title">
        <button onClick={() => props.onOpen(row.id)}>
          {row.icon && <PageIcon icon={row.icon} size={22} />}
          <span className={row.title ? undefined : "db-untitled"}>{pageTitle(row)}</span>
        </button>
      </h2>
      {values.length > 0 && (
        <div className="db-post-props">
          {values.map((p) => (
            <span key={p.id} className="db-post-prop" title={p.name}>
              <PropertyIcon type={p.type} size={13} />
              <ValueView prop={p} value={row.values[p.id]} members={ws.members} links={props.links} rowId={row.id} />
            </span>
          ))}
        </div>
      )}
      {post?.markdown && <PostBody markdown={post.markdown} more={post.more} onOpen={() => props.onOpen(row.id)} />}
      <div className="kv-cm-reactions">
        {reactions.map((r) => (
          <button key={r.emoji} className={r.userIds.includes(user.id) ? "is-mine" : ""} title={named(r.userIds)} aria-pressed={r.userIds.includes(user.id)} onClick={() => react(r.emoji)}>
            {r.emoji} <span>{r.userIds.length}</span>
          </button>
        ))}
        <button className="is-add" title="Add reaction" aria-label="Add reaction" onClick={pick}>
          <SmilePlus size={14} strokeWidth={1.7} />
        </button>
      </div>
      {!page.archivedAt && (
        <div className="db-post-comments">
          <PageDiscussion cx={cx} threads={threads} />
        </div>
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
    </article>
  );
}

/** The row's page as it reads, folded when it's long. Its links and toggles work; the rest is changed on the page. */
function PostBody({ markdown, more, onOpen }: { markdown: string; more: boolean; onOpen: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false);
  const [open, setOpen] = useState(false);
  const theme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
  useEffect(() => {
    const el = ref.current!;
    const watch = new ResizeObserver(() => setTall(el.scrollHeight > FOLD + 40));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const folded = tall && !open;
  return (
    <div className="db-post-body">
      <div className={folded ? "db-post-fold is-folded" : "db-post-fold"} style={folded ? { maxHeight: FOLD } : undefined}>
        <div ref={ref}>
          <Suspense fallback={null}>
            <Blocks markdown={closePartialMarkdown(markdown)} streaming={false} theme={theme} />
          </Suspense>
        </div>
      </div>
      {folded ? (
        <button className="db-post-more" onClick={() => setOpen(true)}>
          Show more
        </button>
      ) : (
        // The server sends only the beginning of a very long page.
        more && (
          <button className="db-post-more" onClick={onOpen}>
            Open the page to read on
          </button>
        )
      )}
    </div>
  );
}
