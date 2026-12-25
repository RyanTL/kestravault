import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  BotOff,
  ChevronLeft,
  Download,
  Link2,
  MessageSquare,
  MoreHorizontal,
  Smile,
  Star,
  Image as ImageIcon,
  AlignLeft,
  PenLine,
  X,
  Lock,
  LockOpen,
  Presentation as PresentationIcon,
  Printer,
  ScrollText,
  SquareCheckBig,
  Search,
} from "lucide-react";
import { openChat } from "../aiWatch";
import { useHeadings } from "../editor/headings";
import { PageOutline } from "./PageOutline";
import { Backlinks, BacklinksMenuItem, useBacklinks } from "./Backlinks";
import { PageReviewBar } from "./AiReview";
import { api, uploadFile, type AiModel, type Database, type Page, type User } from "../api";
import { pageTitle, trailOf, useLocalPref, type Workspace } from "../store";
import { aiLockSource } from "../aiLock";
import {
  PageEditor,
  exportMarkdown,
  type Collaborator,
  type SyncStatus,
} from "../editor/PageEditor";
import type { Editor } from "../editor/schema";
import { hasFiles, insertDroppedFiles } from "../editor/fileDrop";
import { EmojiPicker } from "./EmojiPicker";
import { PageMenu } from "./Sidebar";
import { ShareButton } from "./ShareButton";
import { EditedButton } from "./EditedButton";
import { DatabaseView, RowProperties } from "../database/DatabaseView";
import { PageIcon, iconText } from "./PageIcon";
import { handleNativeActions, inNativeShell, tellNativeStatus } from "../nativeShell";
import { isSuggesting, setSuggesting, useSuggesting } from "../suggesting";
import { isMac, shortcutAction, shortcutHint, wordsLabel } from "../editor/blockActions";
import { goToComment, isPageThread, loadComments, stateOf, threadsOf, useComments } from "../comments";
import { reveal, revealBlock } from "../reveal";
import { hasJump, takeJump, takeLinkedBlock, takeLinkedComment } from "../jump";
import { attachPageScroll, type PageScrollHandle } from "../pageScroll";
import { AiAvatar } from "./AiAvatar";
import { PageDiscussion, useCommentsContext } from "./Comments";
import { CommentsLayer } from "./CommentsLayer";
import { TitleEditor } from "./TitleEditor";
import { SkillPanel } from "./SkillPanel";
import { FindBar } from "./FindBar";
import { lookOf } from "./PageLook";
import { Presentation } from "./Presentation";
import { PRESENT, buildSlides, printing } from "../slides";
import { useSkills } from "../skills";

export function PageView(props: {
  page: Page;
  ws: Workspace;
  user: User;
  model: AiModel;
  theme: "light" | "dark";
  onNavigate: (path: string) => void;
  rightPanel: "chat" | "comments" | null;
  onRightPanel: (panel: "chat" | "comments" | null) => void;
  onEditor: (editor: Editor | null) => void;
  /** Phone layout: a back button to the previous page or the home screen. */
  onBack?: () => void;
  /** Shown in the side peek: the window keeps the title of the page underneath. */
  peek?: boolean;
}) {
  const { page, ws } = props;
  const [people, setPeople] = useState<Collaborator[]>([]);
  const [status, setStatus] = useState<SyncStatus>("connecting");
  const [picker, setPicker] = useState<{ top: number; left: number } | null>(null);
  const coverInput = useRef<HTMLInputElement>(null);
  const [addingDescription, setAddingDescription] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  // Whether this database feeds My Tasks (asked when its menu opens).
  const [isTaskDb, setIsTaskDb] = useState<boolean | null>(null);
  useEffect(() => {
    if (!menu || !page.isDatabase) return;
    void api.get<{ database: Database }>(`/api/databases/${page.id}`).then((r) => setIsTaskDb(!!r.database.tasks));
  }, [menu, page.id, page.isDatabase]);
  const editorRef = useRef<Editor | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollHandleRef = useRef<PageScrollHandle | null>(null);
  // Checked before the jump effect below consumes it, and kept in a ref so React StrictMode's
  // double-invocation still skips restoring the previous scroll when opening from an Inbox mention.
  const jumpPendingRef = useRef<{ pageId: string; jump: boolean }>({ pageId: "", jump: false });
  if (jumpPendingRef.current.pageId !== page.id) {
    jumpPendingRef.current = { pageId: page.id, jump: hasJump(page.id) || !!stateOf(page.id).goTo };
  }

  // Remember where you were on each page and restore it when you come back.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const handle = attachPageScroll(el, page.id, { skipRestore: jumpPendingRef.current.jump });
    scrollHandleRef.current = handle;
    return () => {
      scrollHandleRef.current = null;
      handle.dispose();
    };
  }, [page.id]);

  // In the native app its bar has the page's ••• (nativeShell.ts): the Actions sheet and comments open from there.
  const { onRightPanel } = props;
  useEffect(() => {
    if (!inNativeShell()) return;
    handleNativeActions((action) => {
      if (action === "menu") setMenu({ x: innerWidth - 238, y: 56 });
      else onRightPanel("comments");
    });
    return () => handleNativeActions(null);
  }, [onRightPanel]);
  useEffect(() => {
    if (!page.isDatabase) tellNativeStatus(status);
  }, [status, page.isDatabase]);

  // Comments: beside their text (CommentsLayer), and about the page itself under its title.
  const cx = useCommentsContext(page, ws, props.user, props.model, props.onNavigate);
  const { comments } = useComments(page.id);
  const [article, setArticle] = useState<HTMLElement | null>(null);
  const [discussing, setDiscussing] = useState(false);
  const pageThreads = useMemo(() => threadsOf(comments).filter((t) => isPageThread(t) && !t.root.resolvedAt), [comments]);
  const commentsVersion = ws.commentsVersion[page.id];
  useEffect(() => void loadComments(page.id).catch(() => {}), [page.id, commentsVersion]);
  const showComments = useCallback(() => onRightPanel("comments"), [onRightPanel]);
  const aiWorking = comments.some((c) => c.ai?.status === "streaming");
  const addComment = (
    <button className="ghost-btn" onClick={() => setDiscussing(true)}>
      <MessageSquare size={14} /> Add comment
    </button>
  );

  // Suggested edits: on for this page until it's turned off (⌘⇧⌥X, from the text or anywhere on the page).
  const suggesting = useSuggesting(page.id) && !page.isDatabase;
  const shell = useRef<HTMLDivElement>(null);
  // The find bar: 0 is closed, and every ⌘F is one more.
  const [finding, setFinding] = useState(0);
  useEffect(() => setFinding(0), [page.id]);
  useEffect(() => {
    if (page.isDatabase) return;
    const onKey = (e: KeyboardEvent) => {
      const find = (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f";
      if (e.defaultPrevented || (!find && shortcutAction(e) !== "suggest")) return;
      // With several pages on screen, the one you're in.
      if (shell.current?.closest(".panes.is-split > .pane:not(.is-focused)") || (!props.peek && document.querySelector(".peek .page-shell"))) return;
      // Again with the bar open is the browser's own search.
      if (find && (e.target as Element).closest?.(".find-bar")) return;
      e.preventDefault();
      if (find) return setFinding((n) => n + 1);
      setSuggesting(page.id, !isSuggesting(page.id));
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [page.id, page.isDatabase, props.peek]);

  // The outline at the right edge, unless it's hidden on this page (kept per device, like its width).
  const [editor, setEditor] = useState<Editor | null>(null);
  const headings = useHeadings(editor);
  const [outlineOff, setOutlineOff] = useLocalPref<Record<string, boolean>>("kv-outline-off", {});
  const canOutline = !!editor && headings.length > 1 && !props.onBack;

  const onEditor = useCallback((e: Editor | null) => {
    editorRef.current = e;
    setEditor(e);
    props.onEditor(e);
  }, []);

  const trail = trailOf(ws.tree.byId, page.id);

  const { peek } = props;
  const look = lookOf(page);
  const locked = !!page.locked;
  const [slides, setSlides] = useState<ReturnType<typeof buildSlides> | null>(null);
  const stopPresenting = useCallback(() => setSlides(null), []);
  useEffect(() => {
    const onPresent = (e: Event) => {
      const { pageId, blockId } = (e as CustomEvent<{ pageId: string; blockId?: string }>).detail;
      if (pageId === page.id && article) setSlides(buildSlides(article, blockId));
    };
    addEventListener(PRESENT, onPresent);
    return () => removeEventListener(PRESENT, onPresent);
  }, [article, page.id]);
  useEffect(() => (peek ? undefined : printing(() => article)), [article, peek]);
  useEffect(() => {
    if (!peek) document.title = `${iconText(page.icon) ? iconText(page.icon) + " " : ""}${pageTitle(page)} · KestraVault`;
  }, [page, peek]);

  const favorite = ws.favorites.includes(page.id);
  const isRow = !!page.parentId && !!ws.tree.byId.get(page.parentId)?.isDatabase;
  // A database can carry a description under its title.
  // A row always has a field for comments under its properties; elsewhere it comes with the first one.
  const canDiscuss = !isRow && !discussing && !pageThreads.length;
  // On a skill the description says when to use it, in the panel under the title.
  const skill = useSkills()?.find((s) => s.id === page.id);
  const canDescribe = page.isDatabase && !page.description && !addingDescription;
  const aiLockedBy = aiLockSource(ws.tree.byId, page);
  const backlinks = useBacklinks(page.id, ws);

  const statusText =
    status === "saving"
      ? "Saving…"
      : status === "saved"
        ? "Saved"
        : status === "offline"
          ? "Saved on this device"
          : "Connecting…";
  const offlineTitle =
    status === "offline" ? "Saved on this device. It syncs when your server is reachable again." : undefined;

  // "Show on page" from an edit in the page's Activity: scroll to the block
  // with that text and flash it. The text is the line without its Markdown.
  function locate(text: string): boolean {
    const root = editorRef.current?.domElement;
    const squash = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();
    const want = squash(text.replace(/…$/, "")).slice(0, 80);
    if (!root || !want) return false;
    const blocks = [...root.querySelectorAll<HTMLElement>(".bn-block-content")];
    const block =
      blocks.find((b) => squash(b.textContent ?? "") === want) ??
      blocks.find((b) => squash(b.textContent ?? "").includes(want));
    if (!block) return false;
    scrollHandleRef.current?.cancelRestore();
    reveal(block);
    return true;
  }

  /** The same for a link to a block, by its id. */
  function locateBlock(id: string): boolean {
    if (!revealBlock(editorRef.current?.domElement, id)) return false;
    scrollHandleRef.current?.cancelRestore();
    return true;
  }

  // An Inbox mention opened this page: scroll to its line once the body has loaded.
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const when = (found: () => boolean) => {
      clearInterval(timer);
      let tries = 0;
      timer = setInterval(() => {
        if (found() || ++tries > 25) clearInterval(timer);
      }, 200);
    };
    const text = takeJump(page.id);
    if (text) when(() => locate(text));
    // A link to a block: this page's address with #<block>, opened or typed in.
    const toBlock = () => {
      const comment = takeLinkedComment(page.id);
      if (comment) return goToComment(page.id, comment);
      const id = takeLinkedBlock(page.id);
      if (id) when(() => locateBlock(id));
    };
    toBlock();
    addEventListener("hashchange", toBlock);
    return () => {
      clearInterval(timer);
      removeEventListener("hashchange", toBlock);
    };
  }, [page.id]);

  // A file drag over the page but outside the editor, whose own drops BlockNote handles.
  function droppable(e: React.DragEvent) {
    const editor = editorRef.current;
    return (
      !e.defaultPrevented &&
      !page.isDatabase &&
      !!editor?.isEditable &&
      hasFiles(e.dataTransfer) &&
      !editor.domElement?.contains(e.target as Node)
    );
  }

  function download() {
    const editor = editorRef.current;
    if (!editor) return;
    const md = `# ${pageTitle(page)}\n\n${exportMarkdown(editor)}`;
    const url = URL.createObjectURL(new Blob([md], { type: "text/markdown" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${pageTitle(page).replace(/[\\/:*?"<>|]/g, "-")}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="page-shell" ref={shell}>
      <header className="topbar">
        {props.onBack && (
          <button className="icon-btn m-back" title="Back" onClick={props.onBack}>
            <ChevronLeft size={24} strokeWidth={1.8} />
          </button>
        )}
        <nav className="crumbs">
          {trail.map((p, i) => (
            <span key={p.id} className="crumb-wrap">
              {i > 0 && <span className="crumb-sep">/</span>}
              <button className="crumb" onClick={() => props.onNavigate(`/p/${p.id}`)}>
                {p.icon && (
                  <span className="crumb-icon">
                    <PageIcon icon={p.icon} size={14} />
                  </span>
                )}
                <span className="crumb-title">{pageTitle(p)}</span>
              </button>
            </span>
          ))}
          {page.private && (
            <span className="crumb-badge" title="Only you can see this page" aria-label="Private">
              <Lock size={11} />
              <span className="crumb-badge-label">Private</span>
            </span>
          )}
          {page.isDatabase && page.skill && (
            <span className="crumb-badge" title="Every page in this database is an AI skill" aria-label="Skills database">
              <ScrollText size={11} />
              <span className="crumb-badge-label">Skills</span>
            </span>
          )}
          {locked && (
            <button className="crumb-badge is-lock" title="Nobody can edit this page until it's unlocked. Click to unlock." onClick={() => void ws.updatePage(page.id, { locked: false })}>
              <Lock size={11} />
              <span className="crumb-badge-label">Locked</span>
            </button>
          )}
          {aiLockedBy && (
            <span
              className="crumb-badge"
              title={
                aiLockedBy.id === page.id
                  ? "AI sees only this page's title. Unlock it from the ••• menu."
                  : `AI sees only this page's title: "${pageTitle(aiLockedBy)}" is locked from AI.`
              }
              aria-label="AI locked"
            >
              <BotOff size={11} />
              <span className="crumb-badge-label">AI locked</span>
            </span>
          )}
        </nav>
        {props.onBack ? (
          <span className={`sync-status is-${status}`} hidden={page.isDatabase} title={offlineTitle}>
            {statusText}
          </span>
        ) : (
          <EditedButton
            page={page}
            ws={ws}
            saving={page.isDatabase || status === "saved" ? null : statusText}
            savingTitle={offlineTitle}
            onLocate={page.isDatabase ? undefined : locate}
          />
        )}
        {suggesting && (
          <span className="suggesting-pill">
            <PenLine size={14} strokeWidth={2} />
            <span className="suggesting-label">Suggesting</span>
            <button title={`Stop suggesting (${shortcutHint("suggest")})`} aria-label="Stop suggesting" onClick={() => setSuggesting(page.id, false)}>
              <X size={14} strokeWidth={2} />
            </button>
          </span>
        )}
        <div className="presence">
          {aiWorking && (
            <span className="presence-ai" title="Kestra AI is working on this page">
              <AiAvatar size={24} />
            </span>
          )}
          {people.slice(0, 5).map((p) => (
            <span
              key={p.clientId}
              className="avatar"
              style={{ background: p.color }}
              title={`${p.name} is here`}
            >
              {p.name[0]?.toUpperCase()}
            </span>
          ))}
          {people.length > 5 && <span className="avatar more">+{people.length - 5}</span>}
        </div>
        <ShareButton page={page} user={props.user} ws={ws} />
        <button
          className={`icon-btn${props.rightPanel === "comments" ? " is-on" : ""}`}
          title="Comments"
          onClick={() => props.onRightPanel(props.rightPanel === "comments" ? null : "comments")}
        >
          <MessageSquare size={16} />
        </button>
        <button
          className="icon-btn topbar-extra"
          title="Copy link"
          onClick={() => void navigator.clipboard.writeText(location.href)}
        >
          <Link2 size={16} />
        </button>
        <button
          className={`icon-btn topbar-extra${favorite ? " is-on" : ""}`}
          title={favorite ? "Remove from Favorites" : "Add to Favorites"}
          onClick={() => void ws.toggleFavorite(page.id)}
        >
          <Star size={16} fill={favorite ? "currentColor" : "none"} />
        </button>
        <button
          className="icon-btn"
          title="More"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ x: r.right - 230, y: r.bottom + 4 });
          }}
        >
          <MoreHorizontal size={16} />
        </button>
      </header>
      {!page.archivedAt && <PageReviewBar pageId={page.id} onOpenChat={openChat} />}
      {page.archivedAt && (
        <div className="archived-banner">
          <Archive size={15} />
          <span>This page is archived. It's hidden from the sidebar and from AI.</span>
          <button className="archived-restore" onClick={() => void ws.unarchivePage(page.id)}>
            <ArchiveRestore size={14} /> Unarchive
          </button>
        </div>
      )}

      {finding > 0 && <FindBar key={page.id} page={page} ws={ws} scroller={scrollRef} asked={finding} onClose={() => setFinding(0)} />}

      <div
        ref={scrollRef}
        className="page-scroll"
        // Files dropped anywhere on the page land at the nearest line (a drop on a line is the editor's own).
        onDragOver={(e) => {
          if (!droppable(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDrop={(e) => {
          const editor = editorRef.current;
          if (!editor || !droppable(e)) return;
          e.preventDefault();
          insertDroppedFiles(editor, Array.from(e.dataTransfer.files), e.clientY);
        }}
      >
        {page.cover && <PageCover locked={locked} page={page} ws={ws} />}
        <article ref={setArticle} data-font={look.font} className={`page${look.fullWidth || peek ? " is-full" : ""}${look.smallText ? " is-small" : ""}${page.isDatabase ? " is-database" : ""}${page.cover ? " has-cover" : ""}${locked ? " is-locked" : ""}`}>
          <div className="page-head">
            {!page.cover && (
              <input
                ref={coverInput}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void uploadFile(page.id, file, file.name).then((cover) => ws.updatePage(page.id, { cover }));
                }}
              />
            )}
            {page.icon && !page.isDatabase ? (
              <button
                className="page-icon"
                disabled={locked}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setPicker({ top: r.bottom + 4, left: r.left });
                }}
              >
                <PageIcon icon={page.icon} size={72} />
              </button>
            ) : (
              <div className="page-head-tools">
                {!page.icon && (
                  <button
                    className="ghost-btn"
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      setPicker({ top: r.bottom + 4, left: r.left });
                    }}
                  >
                    <Smile size={14} /> Add icon
                  </button>
                )}
                {!page.cover && (
                  <button className="ghost-btn" onClick={() => coverInput.current?.click()}>
                    <ImageIcon size={14} /> Add cover
                  </button>
                )}
                {canDescribe && (
                  <button className="ghost-btn" onClick={() => setAddingDescription(true)}>
                    <AlignLeft size={14} /> Add description
                  </button>
                )}
                {canDiscuss && addComment}
              </div>
            )}
            {page.icon && !page.isDatabase && (!page.cover || canDescribe || canDiscuss) && (
              <div className="page-head-tools">
                {!page.cover && (
                  <button className="ghost-btn" onClick={() => coverInput.current?.click()}>
                    <ImageIcon size={14} /> Add cover
                  </button>
                )}
                {canDescribe && (
                  <button className="ghost-btn" onClick={() => setAddingDescription(true)}>
                    <AlignLeft size={14} /> Add description
                  </button>
                )}
                {canDiscuss && addComment}
              </div>
            )}
            {page.isDatabase && page.icon ? (
              // A full-page database's icon sits beside its title.
              <div className="page-title-row">
                <button
                  className="page-icon is-inline"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setPicker({ top: r.bottom + 4, left: r.left });
                  }}
                >
                  <PageIcon icon={page.icon} size={36} />
                </button>
                <TitleEditor page={page} ws={ws} onEnter={() => editorRef.current?.focus()} />
              </div>
            ) : (
              <TitleEditor locked={locked} page={page} ws={ws} onEnter={() => editorRef.current?.focus()} />
            )}
            {!skill && (page.description || addingDescription) && (
              <PageDescription key={page.id} locked={locked} page={page} ws={ws} autoFocus={addingDescription} onDone={() => setAddingDescription(false)} />
            )}
            <Backlinks {...backlinks} onNavigate={props.onNavigate} />
          </div>
          {skill && <SkillPanel page={page} skill={skill} ws={ws} />}
          {isRow && <RowProperties row={page} ws={ws} onNavigate={props.onNavigate} />}
          {!canDiscuss && (
            <div className={`page-discussion${isRow ? " is-row" : ""}`}>
              {isRow && <div className="page-discussion-label">Comments</div>}
              <PageDiscussion cx={cx} threads={pageThreads} autoFocus={discussing && !pageThreads.length} onLeave={() => setDiscussing(false)} />
            </div>
          )}
          {page.isDatabase ? (
            <DatabaseView
              databaseId={page.id}
              ws={ws}
              user={props.user}
              onNavigate={props.onNavigate}
            />
          ) : (
            <PageEditor
              key={page.id}
              pageId={page.id}
              aiLocked={!!aiLockedBy || !!page.archivedAt}
              user={props.user}
              model={props.model}
              theme={props.theme}
              onEditor={onEditor}
              onPresence={setPeople}
              onStatus={setStatus}
              commentsPage={page.id}
              locked={locked}
            />
          )}
          {article && <CommentsLayer cx={cx} article={article} panel={props.rightPanel === "comments"} onPanel={showComments} />}
        </article>
      </div>
      {canOutline && !outlineOff[page.id] && <PageOutline editor={editor} headings={headings} scroller={scrollRef} />}

      {slides && <Presentation {...slides} onClose={stopPresenting} />}
      {picker && (
        <EmojiPicker
          anchor={picker}
          onClose={() => setPicker(null)}
          onPick={(icon) => {
            setPicker(null);
            void ws.updatePage(page.id, { icon });
          }}
        />
      )}
      {menu && (
        <PageMenu
          ws={ws}
          page={page}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          mobile={!!props.onBack}
          onEditIcon={() => setPicker({ top: menu.y, left: menu.x })}
          onDuplicate={async (opts) => {
            const copy = await ws.duplicatePage(page.id, opts);
            if (copy) props.onNavigate(`/p/${copy.id}`);
          }}
          onDelete={async () => {
            await ws.trashPage(page.id);
            props.onNavigate(page.parentId ? `/p/${page.parentId}` : "/");
          }}
          suggest={page.isDatabase || locked ? undefined : { on: suggesting, toggle: () => setSuggesting(page.id, !suggesting) }}
          look={{
            look,
            onLook: (next) => void ws.updatePage(page.id, next),
            outline: canOutline ? { on: !outlineOff[page.id], toggle: () => setOutlineOff({ ...outlineOff, [page.id]: !outlineOff[page.id] }) } : undefined,
          }}
          words={page.isDatabase || !editor ? undefined : () => wordsLabel(editor)}
          extra={
            <>
              {inNativeShell() && (
                <button
                  className="menu-item"
                  onClick={() => {
                    setMenu(null);
                    onRightPanel("comments");
                  }}
                >
                  <MessageSquare size={15} /> Comments
                </button>
              )}
              {page.isDatabase && isTaskDb === false && (
                <button
                  className="menu-item"
                  onClick={() => {
                    setMenu(null);
                    void api.put(`/api/databases/${page.id}/tasks`).then(() => setIsTaskDb(true));
                  }}
                >
                  <SquareCheckBig size={15} /> Turn into task database
                </button>
              )}
              {!page.isDatabase && (
                <button
                  className="menu-item"
                  onClick={() => {
                    setMenu(null);
                    setFinding((n) => n + 1);
                  }}
                >
                  <Search size={15} /> Find in page
                  {!props.onBack && <kbd className="menu-kbd">{isMac() ? "⌘F" : "Ctrl+F"}</kbd>}
                </button>
              )}
              {!page.isDatabase && (
                <>
                  <button
                    className="menu-item"
                    onClick={() => {
                      setMenu(null);
                      if (!locked) setSuggesting(page.id, false);
                      void ws.updatePage(page.id, { locked: !locked });
                    }}
                  >
                    {locked ? <LockOpen size={15} /> : <Lock size={15} />} {locked ? "Unlock page" : "Lock page"}
                  </button>
                  <button
                    className="menu-item"
                    onClick={() => {
                      setMenu(null);
                      if (article) setSlides(buildSlides(article));
                    }}
                  >
                    <PresentationIcon size={15} /> Present
                  </button>
                </>
              )}
              <BacklinksMenuItem {...backlinks} onDone={() => setMenu(null)} />
              <button
                className="menu-item"
                onClick={() => {
                  setMenu(null);
                  download();
                }}
              >
                <Download size={15} /> Export as Markdown
              </button>
              {/* The iPhone app's web view has no printing. */}
              {!inNativeShell() && !peek && (
                <button
                  className="menu-item"
                  onClick={() => {
                    setMenu(null);
                    setTimeout(() => print(), 50); // once the menu is gone
                  }}
                >
                  <Printer size={15} /> Export as PDF
                </button>
              )}
            </>
          }
        />
      )}
    </div>
  );
}

// The page title is page *metadata* (sidebar, breadcrumbs, search), so it's
// saved to the page record, debounced, rather than living inside the doc.
/** The page's cover image, full width above the title, with Change and Remove on hover (page cover). */
function PageCover({ page, ws, locked }: { locked: boolean; page: Page; ws: Workspace }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="page-cover">
      <img src={page.cover!} alt="" draggable={false} />
      <div className="page-cover-tools" hidden={locked}>
        <button className="page-cover-btn" onClick={() => input.current?.click()}>
          Change cover
        </button>
        <button className="page-cover-btn" onClick={() => void ws.updatePage(page.id, { cover: null })}>
          Remove
        </button>
      </div>
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void uploadFile(page.id, file, file.name).then((cover) => ws.updatePage(page.id, { cover }));
        }}
      />
    </div>
  );
}

/** A database's description under its title (standard): plain text, saved when it loses focus. */
function PageDescription({ page, ws, autoFocus, onDone, locked }: { locked: boolean; page: Page; ws: Workspace; autoFocus: boolean; onDone: () => void }) {
  const [value, setValue] = useState(page.description ?? "");
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setValue(page.description ?? ""), [page.description]);
  // Grow with its text, like the title.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      className="page-description"
      readOnly={locked}
      value={value}
      rows={1}
      autoFocus={autoFocus}
      placeholder="Add a description"
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => {
        onDone();
        if (value.trim() !== (page.description ?? "")) void ws.updatePage(page.id, { description: value.trim() || null });
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.shiftKey) e.currentTarget.blur();
      }}
    />
  );
}
