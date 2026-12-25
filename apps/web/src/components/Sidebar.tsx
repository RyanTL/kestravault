import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { inDesktopApp, isLocalWorkspace } from "../desktop";
import { shortcutHint } from "../editor/blockActions";
import { haptic, holdProps, holdingStill, isTouch } from "../mobile";
import {
  ALargeSmall,
  AlarmClock,
  AppWindow,
  Archive,
  ArchiveRestore,
  ArrowUpRight,
  Bot,
  BotOff,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Columns2,
  Copy,
  CopyPlus,
  CornerUpRight,
  FileText,
  FileUp,
  House,
  Import,
  Inbox,
  LayoutGrid,
  Link2,
  Lock,
  MessageCircle,
  MoreHorizontal,
  PanelLeft,
  PenLine,
  Plus,
  ScrollText,
  Search,
  Settings,
  Share,
  Smile,
  Sparkles,
  SquareCheckBig,
  SquarePen,
  Star,
  StarOff,
  Table,
  Trash2,
  Users,
  X,
  Zap,
} from "lucide-react";
import {
  api,
  restoreActivity,
  type ActivityItem,
  type ChatSummary,
  type DbView,
  type InboxItem,
  type InboxRun,
  CHATS_CHANGED,
  type Page,
  type User,
} from "../api";
import {
  isTyping,
  pageTitle,
  setLocalPref,
  useLocalPref,
  type Theme,
  type TreeNode,
  type Workspace,
} from "../store";
import { aiLockSource } from "../aiLock";
import { AiAvatar } from "./AiAvatar";
import { ProfileMenu } from "./ProfileMenu";
import { PageLook, type PageLookProps } from "./PageLook";
import { loadSkills } from "../skills";
import { openReminder } from "../reminders";
import { ROUTINES_CHANGED } from "../routines";
import { openChat } from "../aiWatch";
import { OFFLINE_FLUSHED, reconnectNow } from "../offline/net";
import { PAGE_DRAG } from "./TabBar";
import { TREE_DROP, TREE_DROP_HINT, treeWhere, type TreeDrop } from "../pageDrop";
import { copyText } from "../copyText";
import { CommentAvatar } from "./Comments";
import { PageIcon, iconText } from "./PageIcon";
import { openCsvDialog } from "../database/csvDialogs";
import { IMPORT_ACCEPT, importFiles } from "../importer/importFiles";
import { EmojiPicker } from "./EmojiPicker";
import { MobilePager } from "./MobilePager";
import { RELEASES, releaseWhen } from "../changelog";
import { CheckForUpdates } from "./WhatsNew";
import { useOffline } from "./OfflineNotice";
import { requestJump } from "../jump";

// ── workspace sidebar ─────────────────────────────────────────────────────
// Header (collapse · Inbox · new page) → "Search or ask" → Home / Chats tabs.
// Home is the page tree in Favorites / Private / Workspace sections; Chats is
// the Kestra AI history; Inbox lists other people's comments. The tree is the page hierarchy (parent pointers), not folders:
// every page can hold sub-pages, expand with the chevron, and be dragged
// above/below a sibling, onto another page to nest it, or onto a section's
// heading to put it at the top of that section. Database rows dragged out of a
// table land here the same way (src/pageDrop.ts).
// On a phone the sidebar is the whole home screen, on touch screens: avatar
// and Home / Chats / Inbox pills on top, Recents, the tree with roomy rows, and
// Search · Ask AI · New page along the bottom.
// Shift-click (or "Select" in a page's menu) starts a multi-selection: clicks
// then toggle rows, shift-click picks a range, and a bar at the bottom acts on
// all of them; ⌘⌫ trashes them, Escape clears.


export function Sidebar(props: {
  ws: Workspace;
  user: User;
  workspaceName: string;
  currentId?: string;
  /** My Tasks is open. */
  onTasks?: boolean;
  onSkills?: boolean;
  onRoutines?: boolean;
  onNavigate: (path: string) => void;
  onSearch: () => void;
  onNewPage: () => void;
  /** Open a saved AI chat in the side panel, or a new one (null). */
  onOpenChat: (chatId: string | null) => void;
  /** Open a page at a comment (from the Inbox). */
  onOpenComments: (pageId: string, commentId: string) => void;
  onSettings: (tab?: string) => void;
  onTrash: () => void;
  onArchive: () => void;
  /** Open What's new, at one release or the latest. */
  onWhatsNew: (releaseId?: string) => void;
  /** A release came out since What's new was last opened. */
  whatsNewUnseen: boolean;
  theme: Theme;
  onTheme: (t: Theme) => void;
  /** Phone layout: full-screen home. */
  mobile?: boolean;
  onLogout: () => void;
  onCollapse: () => void;
  /** Open a page in the right-hand split pane. */
  onSplit: (id: string) => void;
  /** Move pages to Trash (leaving the open page if it goes). */
  onTrashPages: (ids: string[]) => Promise<void>;
}) {
  const { ws } = props;
  const [expanded, setExpanded] = useLocalPref<Record<string, boolean>>("kv-expanded", {});
  const [drag, setDrag] = useState<string | null>(null);
  const [hint, setHint] = useState<TreeDrop | null>(null);
  const [menu, setMenu] = useState<{ page: Page; x: number; y: number } | null>(null);
  const [iconPicker, setIconPicker] = useState<{ page: Page; top: number; left: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [userMenu, setUserMenu] = useState(false);
  // The footer's popovers: My Tasks / Import / Archive / Trash, or help and What's new.
  const [moreMenu, setMoreMenu] = useState<false | "more" | "help">(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useLocalPref<"home" | "chats" | "inbox">("kv-sidebar-view", "home");
  const [collapsed, setCollapsed] = useLocalPref<Record<string, boolean>>("kv-sections", {});
  const [chats, setChats] = useState<ChatSummary[] | null>(null);
  const [chatMenu, setChatMenu] = useState<{ chat: ChatSummary; x: number; y: number } | null>(null);
  const deleteChat = async (id: string) => {
    setChats((cs) => cs?.filter((c) => c.id !== id) ?? null);
    await api.del(`/api/ai/threads/${id}`).catch(() => undefined);
    dispatchEvent(new Event(CHATS_CHANGED));
  };
  const [inbox, setInbox] = useState<(InboxItem | InboxRun)[]>([]);
  const [inboxSeen, setInboxSeen] = useLocalPref("kv-inbox-seen", 0);
  const [inboxSeenBefore, setInboxSeenBefore] = useState(inboxSeen);
  const fileInput = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState<{ message: string; busy: boolean } | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const anchor = useRef<string | null>(null);
  const [bulkMenu, setBulkMenu] = useState<{ x: number; y: number } | null>(null);
  // Pages that left the tree (trashed, moved out of reach) drop out of the selection.
  const selected = selection.filter((id) => ws.tree.byId.has(id));
  const selecting = selected.length > 0;
  const clearSelection = () => {
    setSelection([]);
    setBulkMenu(null);
    anchor.current = null;
  };

  // While selecting: Escape clears, ⌘⌫ trashes the selection (instead of the open page).
  useEffect(() => {
    if (!selecting) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      if (e.key === "Escape") clearSelection();
      else if ((e.metaKey || e.ctrlKey) && (e.key === "Backspace" || e.key === "Delete")) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const ids = selected;
        clearSelection();
        void props.onTrashPages(ids);
      }
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  });

  // Chats: load when the tab is shown, and again whenever a chat is saved.
  useEffect(() => {
    if (view !== "chats" && !props.mobile) return;
    const load = () =>
      void api.get<{ threads: ChatSummary[] }>("/api/ai/threads").then((r) => setChats(r.threads));
    load();
    addEventListener(CHATS_CHANGED, load);
    return () => removeEventListener(CHATS_CHANGED, load);
  }, [view, props.mobile]);

  // Inbox: refetch whenever any page's comments change (live via SSE).
  const commentsTick = Object.values(ws.commentsVersion).reduce((a, b) => a + b, 0);
  useEffect(() => {
    const load = () => void api.get<{ items: (InboxItem | InboxRun)[] }>("/api/inbox?routines=1").then((r) => setInbox(r.items)).catch(() => undefined);
    load();
    addEventListener(ROUTINES_CHANGED, load);
    return () => removeEventListener(ROUTINES_CHANGED, load);
  }, [commentsTick]);
  // "All updates" ("All workspace updates"): everyone's page history,
  // fetched while it's showing and again whenever any page's history changes.
  const [inboxFilter, setInboxFilter] = useLocalPref<"comments" | "all">("kv-inbox-filter", "comments");
  const [activity, setActivity] = useState<{ items: ActivityItem[]; next: number | null } | null>(null);
  const showingActivity = view === "inbox" && inboxFilter === "all";
  useEffect(() => {
    if (!showingActivity) return;
    void api
      .get<{ items: ActivityItem[]; next: number | null }>("/api/activity")
      .then((r) =>
        // Keep what "Load more" brought in: the fresh first page replaces only the newest entries.
        setActivity((prev) => {
          if (!prev || !r.items.length) return r;
          const oldest = r.items[r.items.length - 1]!.at;
          const older = prev.items.filter((i) => i.at < oldest);
          return older.length ? { items: [...r.items, ...older], next: prev.next } : r;
        }),
      )
      .catch(() => undefined);
  }, [showingActivity, ws.activityVersion, commentsTick]);
  const loadMoreActivity = () => {
    if (!activity?.next) return;
    void api
      .get<{ items: ActivityItem[]; next: number | null }>(`/api/activity?before=${activity.next}`)
      .then((r) =>
        setActivity((prev) => {
          const seen = new Set(prev?.items.map((i) => i.id));
          return { items: [...(prev?.items ?? []), ...r.items.filter((i) => !seen.has(i.id))], next: r.next };
        }),
      )
      .catch(() => undefined);
  };
  // New comments arriving while the Inbox is open count as seen.
  useEffect(() => {
    if (view === "inbox" && inbox.some((i) => i.createdAt > inboxSeen)) setInboxSeen(Date.now());
  }, [view, inbox, inboxSeen, setInboxSeen]);

  // The bottom "more" menu closes on an outside click or Escape.
  useEffect(() => {
    if (!moreMenu) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element;
      if (!moreRef.current?.contains(t) && !t.closest?.(".sb-foot .icon-btn")) setMoreMenu(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMoreMenu(false);
    addEventListener("mousedown", onDown, true);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("mousedown", onDown, true);
      removeEventListener("keydown", onKey);
    };
  }, [moreMenu]);

  // Reveal the current page in the tree.
  useEffect(() => {
    if (!props.currentId) return;
    let p = ws.tree.byId.get(props.currentId);
    const open: Record<string, boolean> = {};
    while (p?.parentId) {
      open[p.parentId] = true;
      p = ws.tree.byId.get(p.parentId);
    }
    if (Object.keys(open).some((k) => !expanded[k])) setExpanded({ ...expanded, ...open });
  }, [props.currentId, ws.tree]);

  const toggle = (id: string) => setExpanded({ ...expanded, [id]: !expanded[id] });

  async function addPage(opts: { parentId?: string; private?: boolean }) {
    const page = await ws.createPage(opts);
    if (opts.parentId) setExpanded({ ...expanded, [opts.parentId]: true });
    props.onNavigate(`/p/${page.id}`);
  }

  function siblingsOf(page: Page): Page[] {
    return ws.pages
      .filter((p) => p.parentId === page.parentId && p.private === page.private)
      .sort((a, b) => a.position - b.position);
  }

  // Rows dragged out of a database view hint and drop through events.
  const dropRef = useRef(drop);
  dropRef.current = drop;
  useEffect(() => {
    const onHint = (e: Event) => setHint((e as CustomEvent<TreeDrop | null>).detail);
    const onDrop = (e: Event) => {
      const { pageId, to } = (e as CustomEvent<{ pageId: string; to: TreeDrop }>).detail;
      void dropRef.current(pageId, to);
    };
    addEventListener(TREE_DROP_HINT, onHint);
    addEventListener(TREE_DROP, onDrop);
    return () => {
      removeEventListener(TREE_DROP_HINT, onHint);
      removeEventListener(TREE_DROP, onDrop);
    };
  }, []);

  /** Whether `id` is `ancestor` or sits somewhere inside it. */
  const within = (id: string, ancestor: string) => {
    for (let p = ws.tree.byId.get(id); p; p = p.parentId ? ws.tree.byId.get(p.parentId) : undefined)
      if (p.id === ancestor) return true;
    return false;
  };

  async function drop(moving: string, to: TreeDrop) {
    setDrag(null);
    setHint(null);
    if ("section" in to) {
      const isPrivate = to.section === "private";
      const first = ws.pages
        .filter((p) => !p.parentId && p.private === isPrivate && p.id !== moving)
        .sort((a, b) => a.position - b.position)[0];
      await ws.updatePage(moving, { private: isPrivate, position: first ? first.position - 1 : 1 });
      return;
    }
    const { pageId: targetId, where } = to;
    if (within(targetId, moving)) return; // not inside itself
    const target = ws.tree.byId.get(targetId);
    if (!target) return;
    if (where === "inside") {
      await ws.updatePage(moving, { parentId: target.id });
      setExpanded({ ...expanded, [target.id]: true });
      return;
    }
    const sibs = siblingsOf(target).filter((p) => p.id !== moving);
    const i = sibs.findIndex((p) => p.id === target.id);
    const prev = where === "before" ? sibs[i - 1] : target;
    const next = where === "before" ? target : sibs[i + 1];
    const position =
      prev && next
        ? (prev.position + next.position) / 2
        : prev
          ? prev.position + 1
          : next
            ? next.position - 1
            : 1;
    const movingPage = ws.tree.byId.get(moving);
    if (movingPage && movingPage.private !== target.private && !target.parentId)
      await ws.updatePage(moving, { private: target.private });
    await ws.updatePage(moving, { parentId: target.parentId, position });
  }

  async function importPicked(files: FileList | null) {
    if (!files) return;
    const last = await importFiles(ws, Array.from(files), setImporting);
    if (last) props.onNavigate(`/p/${last.id}`);
  }

  // Rows in the order they're drawn this render, for shift-click ranges.
  const visible: string[] = [];
  const toggleSelected = (id: string) => {
    anchor.current = id;
    setSelection(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  };
  const selectRange = (id: string) => {
    // With nothing to range from yet, a shift-click just selects that row.
    const from = anchor.current && visible.includes(anchor.current) ? anchor.current : null;
    if (!from) return toggleSelected(id);
    const [a, b] = [visible.indexOf(from), visible.indexOf(id)].sort((x, y) => x - y);
    setSelection([...new Set([...selected, ...visible.slice(a!, b! + 1)])]);
  };

  const m = !!props.mobile;
  const indent = m ? 20 : 14;
  const renderNode = (node: TreeNode, depth: number) => {
    const { page } = node;
    const open = !!expanded[page.id];
    const active = page.id === props.currentId;
    const h = hint && "pageId" in hint && hint.pageId === page.id ? hint.where : null;
    const isSelected = selected.includes(page.id);
    const aiLockedBy = aiLockSource(ws.tree.byId, page);
    visible.push(page.id);
    return (
      <div key={page.id}>
        <div
          className={`tree-row${active ? " is-active" : ""}${isSelected ? " is-selected" : ""}${h ? ` drop-${h}` : ""}`}
          style={{ paddingLeft: 8 + depth * indent }}
          data-tree-page={page.id}
          // A finger can't drag here, and iOS would lift the row instead of letting a hold open its actions.
          draggable={!m && renaming !== page.id}
          {...(m && !selecting && renaming !== page.id && holdProps((x, y) => setMenu({ page, x, y })))}
          onDragStart={(e) => {
            setDrag(page.id);
            e.dataTransfer.setData(PAGE_DRAG, page.id);
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={() => {
            setDrag(null);
            setHint(null);
          }}
          onDragOver={(e) => {
            if (!drag || within(page.id, drag)) return;
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            const where = treeWhere((e.clientY - r.top) / r.height);
            if (h !== where) setHint({ pageId: page.id, where });
          }}
          onDragLeave={() => setHint((x) => (x && "pageId" in x && x.pageId === page.id ? null : x))}
          onDrop={(e) => {
            e.preventDefault();
            if (drag && h) void drop(drag, { pageId: page.id, where: h });
          }}
          onClick={(e) => {
            if (e.shiftKey) return selectRange(page.id);
            if (selecting) return toggleSelected(page.id);
            if (e.metaKey || e.ctrlKey) return void window.open(pageUrl(page.id), "_blank");
            props.onNavigate(`/p/${page.id}`);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            if (selected.length > 1 && isSelected) setBulkMenu({ x: e.clientX, y: e.clientY });
            else setMenu({ page, x: e.clientX, y: e.clientY });
          }}
        >
          <button
            className={`tree-toggle${open ? " is-open" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              toggle(page.id);
            }}
            title={open ? "Collapse" : "Expand"}
          >
            <span className="tree-icon">
              <PageIcon
                icon={page.icon}
                size={m ? 22 : 16}
                fallback={
                  page.isDatabase ? (
                    <Table size={m ? 21 : 15} strokeWidth={1.6} />
                  ) : (
                    <FileText size={m ? 21 : 15} strokeWidth={1.6} />
                  )
                }
              />
            </span>
            <ChevronRight className="tree-chevron" size={14} />
          </button>
          {renaming === page.id ? (
            <input
              className="tree-rename"
              autoFocus
              defaultValue={page.title}
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => {
                setRenaming(null);
                if (e.target.value !== page.title) void ws.updatePage(page.id, { title: e.target.value });
              }}
              onKeyDown={(e) => {
                const input = e.target as HTMLInputElement;
                if (e.key === "Escape") input.value = page.title; // cancel: blur then saves nothing
                if (e.key === "Enter" || e.key === "Escape") input.blur();
              }}
            />
          ) : (
            <span className="tree-title">{pageTitle(page)}</span>
          )}
          {aiLockedBy && renaming !== page.id && (
            <span
              className="tree-ai-lock"
              title={
                aiLockedBy.id === page.id
                  ? "Locked from AI: AI sees only this page's title"
                  : `Locked from AI by "${pageTitle(aiLockedBy)}"`
              }
              aria-label="AI locked"
            >
              <BotOff size={m ? 15 : 13} />
            </span>
          )}
          <span className="tree-actions">
            <button
              title="Delete, duplicate, and more…"
              onClick={(e) => {
                e.stopPropagation();
                const r = e.currentTarget.getBoundingClientRect();
                setMenu({ page, x: r.left, y: r.bottom + 4 });
              }}
            >
              <MoreHorizontal size={m ? 18 : 14} />
            </button>
            <button
              title="Add a page inside"
              onClick={(e) => {
                e.stopPropagation();
                void addPage({ parentId: page.id });
              }}
            >
              <Plus size={m ? 18 : 14} />
            </button>
          </span>
        </div>
        {/* A database's rows live in its views, so the sidebar lists the views. */}
        {open && page.isDatabase && (
          <DatabaseViewRows
            databaseId={page.id}
            ws={ws}
            active={active}
            mobile={m}
            paddingLeft={8 + (depth + 1) * indent}
            onOpen={() => props.onNavigate(`/p/${page.id}`)}
          />
        )}
        {open && !page.isDatabase && (
          <div>
            {node.children.length ? (
              node.children.map((c) => renderNode(c, depth + 1))
            ) : (
              <div
                className="tree-empty"
                style={{ paddingLeft: (m ? 44 : 30) + (depth + 1) * indent }}
              >
                No pages inside
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const favorites = ws.favorites.map((id) => ws.tree.byId.get(id)).filter((p): p is Page => !!p && !p.archivedAt);
  const section = (key: string, label: string, body: React.ReactNode, add?: () => void) => {
    // Private and Workspace headings take a dropped page at the top of the section.
    const droppable = key === "private" || key === "workspace";
    const over = droppable && !!hint && "section" in hint && hint.section === key;
    return (
    <section className="sb-section">
      <div
        className={`sb-section-head${over ? " is-drop" : ""}`}
        onClick={() => setCollapsed({ ...collapsed, [key]: !collapsed[key] })}
        {...(droppable && {
          "data-tree-section": key,
          onDragOver: (e: React.DragEvent) => {
            if (!drag) return;
            e.preventDefault();
            if (!over) setHint({ section: key as "private" | "workspace" });
          },
          onDragLeave: () => setHint((x) => (x && "section" in x && x.section === key ? null : x)),
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            if (drag) void drop(drag, { section: key as "private" | "workspace" });
          },
        })}
      >
        <span>{label}</span>
        <ChevronDown
          className={`sb-section-caret${collapsed[key] ? " is-closed" : ""}`}
          size={m ? 15 : 12}
        />
        <span className="grow" />
        {add && (
          <button
            className="sb-section-add"
            title={`Add a page to ${label}`}
            onClick={(e) => {
              e.stopPropagation();
              add();
            }}
          >
            <Plus size={m ? 18 : 14} />
          </button>
        )}
      </div>
      {!collapsed[key] && body}
    </section>
    );
  };

  const unread = inbox.filter((i) => i.createdAt > inboxSeen).length;
  const openInbox = () => {
    if (view === "inbox") return setView("home");
    setInboxSeenBefore(inboxSeen);
    setInboxSeen(Date.now());
    setView("inbox");
  };

  const recents = m
    ? [...ws.pages]
        .filter((p) => !ws.tree.byId.get(p.parentId ?? "")?.isDatabase)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 10)
    : [];
  const MOBILE_TABS = ["home", "chats", "inbox"] as const;
  /** Switch the phone's home tab (by tap or swipe); opening the Inbox marks it read. */
  const showTab = (id: (typeof MOBILE_TABS)[number]) => {
    if (id === view) return;
    if (id === "inbox") {
      setInboxSeenBefore(inboxSeen);
      setInboxSeen(Date.now());
    }
    setView(id);
  };
  const mobileTab = (
    id: "home" | "chats" | "inbox",
    label: string,
    icon: React.ReactNode,
    badge?: number,
  ) => (
    <button
      className={`m-tab${view === id ? " is-active" : ""}`}
      title={label}
      onClick={() => {
        if (id === view) return;
        haptic("selection");
        showTab(id);
      }}
    >
      {icon}
      {view === id && <span>{label}</span>}
      {!!badge && <span className="m-tab-dot" aria-label={`${badge} unread`} />}
    </button>
  );
  const profileMenu = userMenu && (
    <ProfileMenu
      user={props.user}
      workspaceName={props.workspaceName}
      theme={props.theme}
      onTheme={props.onTheme}
      onSettings={props.onSettings}
      onLogout={props.onLogout}
      onClose={() => setUserMenu(false)}
      mobile={m}
      onTasks={() => props.onNavigate("/tasks")}
      onSkills={() => props.onNavigate("/skills")}
      onRoutines={() => props.onNavigate("/routines")}
      onImport={() => fileInput.current?.click()}
      onTrash={props.onTrash}
      onArchive={props.onArchive}
      onWhatsNew={() => props.onWhatsNew()}
      whatsNewUnseen={props.whatsNewUnseen}
    />
  );

  const homePane = (
        <div className="sb-scroll">
          {recents.length > 0 &&
            section(
              "recents",
              "Recents",
              <div className="m-recents">
                {recents.map((p) => (
                  <button
                    key={p.id}
                    className="m-recent"
                    onClick={() => props.onNavigate(`/p/${p.id}`)}
                    {...holdProps((x, y) => setMenu({ page: p, x, y }))}
                  >
                    <span className="m-recent-icon">
                      <PageIcon
                        icon={p.icon}
                        size={24}
                        fallback={
                          p.isDatabase ? (
                            <Table size={22} strokeWidth={1.6} />
                          ) : (
                            <FileText size={22} strokeWidth={1.6} />
                          )
                        }
                      />
                    </span>
                    <span className="m-recent-title">{pageTitle(p)}</span>
                  </button>
                ))}
              </div>,
            )}
          {favorites.length > 0 &&
            section(
              "favorites",
              "Favorites",
              favorites.map((p) => renderNode({ page: p, children: [] }, 0)),
            )}
          {section(
            "private",
            "Private",
            <>
              {ws.tree.private.map((n) => renderNode(n, 0))}
              {ws.loaded && !ws.tree.private.length && <div className="tree-empty">Pages only you can see</div>}
            </>,
            () => void addPage({ private: true }),
          )}
          {section(
            "workspace",
            "Workspace",
            <>
              {ws.tree.workspace.map((n) => renderNode(n, 0))}
              {ws.loaded && !ws.tree.workspace.length && <div className="tree-empty">No pages yet</div>}
            </>,
            () => void addPage({}),
          )}
        </div>
  );
  const chatsPane = (
        <div className="sb-scroll">
          <button className="sb-item" onClick={() => props.onOpenChat(null)}>
            <SquarePen size={16} strokeWidth={1.7} /> New chat
          </button>
          {chats === null ? null : !chats.length ? (
            <div className="sb-empty">
              <MessageCircle size={20} strokeWidth={1.5} />
              <p>No chats yet. Ask Kestra AI anything with ⌘J.</p>
            </div>
          ) : (
            groupByDate(chats).map(([label, list]) => (
              <section key={label} className="sb-section">
                <div className="sb-section-head is-static">{label}</div>
                {list.map((c) => (
                  <div
                    key={c.id}
                    className={`sb-item sb-chat${chatMenu?.chat.id === c.id ? " is-menu" : ""}`}
                    title={c.title}
                    role="button"
                    tabIndex={0}
                    onClick={() => props.onOpenChat(c.id)}
                    onKeyDown={(e) => e.key === "Enter" && props.onOpenChat(c.id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setChatMenu({ chat: c, x: e.clientX, y: e.clientY });
                    }}
                  >
                    <span className="sb-chat-title">{c.title || "New chat"}</span>
                    <button
                      className="sb-chat-more"
                      title="More"
                      onClick={(e) => {
                        e.stopPropagation();
                        const r = e.currentTarget.getBoundingClientRect();
                        haptic();
                        setChatMenu({ chat: c, x: r.left, y: r.bottom + 4 });
                      }}
                    >
                      <MoreHorizontal size={m ? 20 : 15} />
                    </button>
                  </div>
                ))}
              </section>
            ))
          )}
        </div>
  );
  const inboxPane = (
        <div className="sb-scroll sb-inbox-list">
          <div className="sb-view-head">
            <span>Inbox</span>
            <span className="inbox-filter" role="tablist">
              <button
                role="tab"
                aria-selected={inboxFilter === "comments"}
                className={inboxFilter === "comments" ? "is-active" : ""}
                title="Times you were @-mentioned, comments from others, your reminders and your routines"
                onClick={() => setInboxFilter("comments")}
              >
                Mentions
              </button>
              <button
                role="tab"
                aria-selected={inboxFilter === "all"}
                className={inboxFilter === "all" ? "is-active" : ""}
                title="Everyone's edits, new pages and comments"
                onClick={() => setInboxFilter("all")}
              >
                All updates
              </button>
            </span>
          </div>
          {inboxFilter === "all" ? (
            !activity ? null : !activity.items.length ? (
              <div className="sb-empty">
                <Inbox size={20} strokeWidth={1.5} />
                <p>Nothing yet. Edits, new pages and comments from everyone show up here.</p>
              </div>
            ) : (
              <>
                {activity.items.map((item) => (
                  <ActivityEntry
                    key={item.id}
                    item={item}
                    author={ws.members.find((m) => m.id === item.userId)}
                    you={item.userId === props.user.id}
                    onOpen={() =>
                      item.kind === "commented"
                        ? props.onOpenComments(item.pageId, item.id)
                        : item.inTrash
                          ? props.onTrash()
                          : props.onNavigate(`/p/${item.pageId}`)
                    }
                  />
                ))}
                {activity.next && (
                  <button className="inbox-more" onClick={loadMoreActivity}>
                    Load more
                  </button>
                )}
              </>
            )
          ) : !inbox.length ? (
            <div className="sb-empty">
              <Inbox size={20} strokeWidth={1.5} />
              <p>You're all caught up. Reminders, comments and @-mentions show up here, and what your routines did.</p>
            </div>
          ) : (
            inbox.map((item) => {
              if (item.kind === "routine")
                return (
                  <button
                    key={item.id}
                    className={`inbox-item${item.createdAt > inboxSeenBefore ? " is-unread" : ""}`}
                    onClick={() => (item.threadId ? openChat(item.threadId) : props.onNavigate("/routines"))}
                  >
                    <CommentAvatar comment={{ userId: props.user.id, via: "Kestra AI" }} members={ws.members} />
                    <span className="inbox-body">
                      <span className="inbox-line">
                        <b>{item.title}</b> {item.status === "done" ? "is ready" : item.status === "error" ? "couldn't finish" : "didn't run"}
                      </span>
                      {item.body && <span className="inbox-text">{item.body}</span>}
                      <span className="inbox-time">{timeAgo(item.createdAt)} · Routine</span>
                    </span>
                  </button>
                );
              if (item.kind === "reminder")
                return (
                  <button
                    key={item.id}
                    className={`inbox-item${item.createdAt > inboxSeenBefore ? " is-unread" : ""}`}
                    onClick={() => openReminder(item, props.onNavigate)}
                  >
                    <span className="inbox-alarm">
                      <AlarmClock size={15} strokeWidth={1.9} />
                    </span>
                    <span className="inbox-body">
                      <span className="inbox-line">
                        Reminder in{" "}
                        <b>
                          {iconText(item.pageIcon) && `${iconText(item.pageIcon)} `}
                          {item.pageTitle || "Untitled"}
                        </b>
                      </span>
                      {item.quote && <span className="inbox-text">{item.quote}</span>}
                      <span className="inbox-time">{timeAgo(item.createdAt)}</span>
                    </span>
                  </button>
                );
              const author = ws.members.find((m) => m.id === item.userId);
              return (
                <button
                  key={item.id}
                  className={`inbox-item${item.createdAt > inboxSeenBefore ? " is-unread" : ""}${item.resolvedAt ? " is-resolved" : ""}`}
                  onClick={() => {
                    if (item.kind === "notice") return props.onNavigate(`/p/${item.pageId}`);
                    if (item.kind !== "mention") return props.onOpenComments(item.pageId, item.id);
                    // A mention opens the page at the line it's in.
                    if (item.quote) requestJump(item.pageId, item.quote);
                    props.onNavigate(`/p/${item.pageId}`);
                  }}
                >
                  {item.kind === "notice" && item.via ? (
                    <span className="avatar is-agent">
                      <Zap size={13} strokeWidth={2} />
                    </span>
                  ) : (
                    <CommentAvatar comment={{ userId: item.userId, via: item.via ?? null }} members={ws.members} />
                  )}
                  <span className="inbox-body">
                    <span className="inbox-line">
                      <b>{item.via === "Kestra AI" ? "Kestra AI" : item.kind === "notice" && item.via ? item.via : item.kind === "notice" && item.userId === props.user.id ? "You" : (author?.name ?? "Someone")}</b>{" "}
                      {item.kind === "notice" ? (item.userId === props.user.id ? "notified yourself from" : "notified you from") : item.kind === "mention" || item.mentionsYou ? "mentioned you in" : item.reply ? "replied in" : item.suggestion ? "suggested an edit in" : "commented in"}{" "}
                      <b>
                        {iconText(item.pageIcon) && `${iconText(item.pageIcon)} `}
                        {item.pageTitle || "Untitled"}
                      </b>
                    </span>
                    {item.quote && <span className="inbox-quote">{item.quote}</span>}
                    {item.body && <span className="inbox-text">{item.body}</span>}
                    <span className="inbox-time">
                      {timeAgo(item.createdAt)}
                      {item.resolvedAt ? " · Resolved" : ""}
                    </span>
                  </span>
                </button>
              );
            })
          )}
        </div>
  );

  return (
    <aside className={`sidebar${m ? " is-mobile" : ""}`}>
      {m ? (
        <div className="m-header">
          <button className="m-avatar" title="Account" onClick={() => setUserMenu((v) => !v)}>
            <span className="avatar" style={{ background: props.user.color }}>
              {props.user.name[0]?.toUpperCase()}
            </span>
          </button>
          {mobileTab("home", "Home", <House size={20} strokeWidth={1.9} />)}
          {mobileTab("chats", "Chats", <MessageCircle size={20} strokeWidth={1.8} />)}
          {mobileTab("inbox", "Inbox", <Inbox size={20} strokeWidth={1.8} />, unread)}
          {profileMenu}
        </div>
      ) : (
        <>
          <div className="sb-header">
            <button className="icon-btn" title="Close sidebar (⌘\)" onClick={props.onCollapse}>
              <PanelLeft size={17} strokeWidth={1.7} />
            </button>
            <span className="grow" />
            <button
              className={`icon-btn sb-inbox${view === "inbox" ? " is-on" : ""}`}
              title="Inbox"
              onClick={openInbox}
            >
              <Inbox size={17} strokeWidth={1.7} />
              {unread > 0 && <span className="sb-badge">{unread > 99 ? "99+" : unread}</span>}
            </button>
            <button className="icon-btn" title="New page (⌥⌘N)" onClick={props.onNewPage}>
              <SquarePen size={17} strokeWidth={1.7} />
            </button>
          </div>

          <button className="sb-search" onClick={props.onSearch}>
            <span>Search or ask</span>
            <kbd>⌘K</kbd>
          </button>

          <div className="sb-tabs">
            <button
              className={`sb-tab${view === "home" ? " is-active" : ""}`}
              onClick={() => setView("home")}
              title="Home"
            >
              <House size={16} strokeWidth={1.8} />
              {view === "home" && <span>Home</span>}
            </button>
            <button
              className={`sb-tab${view === "chats" ? " is-active" : ""}`}
              onClick={() => setView("chats")}
              title="Chats"
            >
              <MessageCircle size={16} strokeWidth={1.8} />
              {view === "chats" && <span>Chats</span>}
            </button>
          </div>
        </>
      )}

      {m ? (
        <MobilePager index={MOBILE_TABS.indexOf(view)} onIndex={(i) => showTab(MOBILE_TABS[i]!)}>
          {homePane}
          {chatsPane}
          {inboxPane}
        </MobilePager>
      ) : view === "home" ? (
        homePane
      ) : view === "chats" ? (
        chatsPane
      ) : (
        inboxPane
      )}

      {chatMenu && (
        <ChatMenu
          chat={chatMenu.chat}
          x={chatMenu.x}
          y={chatMenu.y}
          onOpen={() => props.onOpenChat(chatMenu.chat.id)}
          onDelete={() => void deleteChat(chatMenu.chat.id)}
          onClose={() => setChatMenu(null)}
        />
      )}

      <input
        ref={fileInput}
        type="file"
        accept={IMPORT_ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          void importPicked(e.target.files);
          e.target.value = "";
        }}
      />

      {importing && (
        <div className={`import-status${importing.busy ? " is-busy" : ""}`} role="status">
          {importing.busy && <span className="import-spinner" />}
          <span className="grow">{importing.message}</span>
          {!importing.busy && (
            <button className="icon-btn" title="Dismiss" onClick={() => setImporting(null)}>
              <X size={14} />
            </button>
          )}
        </div>
      )}

      {selecting ? (
        <div className={`sb-select-bar${m ? " is-mobile" : ""}`}>
          <span className="sb-select-count">{selected.length} selected</span>
          <span className="grow" />
          <button
            className="icon-btn"
            title="Move to Trash (⌘⌫)"
            onClick={() => {
              const ids = selected;
              clearSelection();
              void props.onTrashPages(ids);
            }}
          >
            <Trash2 size={m ? 20 : 16} strokeWidth={1.7} />
          </button>
          <button
            className={`icon-btn${bulkMenu ? " is-on" : ""}`}
            title="More actions"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setBulkMenu(bulkMenu ? null : { x: r.left, y: r.top - 8 });
            }}
          >
            <MoreHorizontal size={m ? 20 : 16} strokeWidth={1.7} />
          </button>
          <button className="icon-btn" title="Clear selection (Esc)" onClick={clearSelection}>
            <X size={m ? 20 : 16} strokeWidth={1.7} />
          </button>
        </div>
      ) : m ? (
        <div className="m-bar">
          <button className="m-round" title="Search" onClick={props.onSearch}>
            <Search size={22} strokeWidth={1.9} />
          </button>
          <button className="m-ask" onClick={() => props.onOpenChat(null)}>
            <AiAvatar size={30} />
            <span>Ask Kestra AI</span>
          </button>
          <button className="m-round" title="New page" onClick={props.onNewPage}>
            <SquarePen size={21} strokeWidth={1.9} />
          </button>
        </div>
      ) : (
        <div className="sb-foot">
          <button className="sb-workspace" onClick={() => setUserMenu((v) => !v)}>
            <span className="sb-ws-name">{props.workspaceName}</span>
            {inDesktopApp() && <WorkspaceWhere />}
            <ChevronDown size={14} className="dim" />
          </button>
          <button
            className={`icon-btn${moreMenu === "more" || props.onTasks || props.onSkills || props.onRoutines ? " is-on" : ""}`}
            title="My Tasks, Import, Archive, Trash"
            onClick={() => setMoreMenu((v) => (v === "more" ? false : "more"))}
          >
            <LayoutGrid size={16} strokeWidth={1.7} />
          </button>
          <button
            className={`icon-btn sb-help${moreMenu === "help" ? " is-on" : ""}`}
            title="Help and what's new"
            onClick={() => setMoreMenu((v) => (v === "help" ? false : "help"))}
          >
            <CircleHelp size={16} strokeWidth={1.7} />
            {props.whatsNewUnseen && <span className="sb-help-dot" aria-label="New update" />}
          </button>
          <button className="icon-btn" title="Settings" onClick={() => props.onSettings()}>
            <Settings size={16} strokeWidth={1.7} />
          </button>
          {moreMenu === "help" && (
            <div className="popover sb-more-menu sb-help-menu" ref={moreRef}>
              <div className="sb-help-label">What's new?</div>
              <div className="sb-help-releases">
                {RELEASES.slice(0, 3).map((r) => (
                  <button
                    key={r.id}
                    className="menu-item sb-help-release"
                    onClick={() => (setMoreMenu(false), props.onWhatsNew(r.id))}
                  >
                    <span className="sb-help-node" />
                    <span className="sb-help-release-title">{r.title}</span>
                    <span className="sb-help-release-when">{releaseWhen(r)}</span>
                  </button>
                ))}
                <button
                  className="menu-item sb-help-release"
                  onClick={() => (setMoreMenu(false), props.onWhatsNew())}
                >
                  <Sparkles size={15} className="sb-help-all" /> View all releases
                </button>
              </div>
              <div className="menu-sep" />
              <CheckForUpdates className="menu-item sb-help-check" />
            </div>
          )}
          {moreMenu === "more" && (
            <div className="popover sb-more-menu" ref={moreRef}>
              <button
                className={`menu-item${props.onTasks ? " is-active" : ""}`}
                onClick={() => (setMoreMenu(false), props.onNavigate("/tasks"))}
              >
                <SquareCheckBig size={15} /> My Tasks
              </button>
              <button
                className={`menu-item${props.onSkills ? " is-active" : ""}`}
                onClick={() => (setMoreMenu(false), props.onNavigate("/skills"))}
              >
                <ScrollText size={15} /> Skills
              </button>
              <button
                className={`menu-item${props.onRoutines ? " is-active" : ""}`}
                onClick={() => (setMoreMenu(false), props.onNavigate("/routines"))}
              >
                <CalendarClock size={15} /> Routines
              </button>
              <button
                className="menu-item"
                onClick={() => (setMoreMenu(false), fileInput.current?.click())}
              >
                <FileUp size={15} /> Import
              </button>
              <button className="menu-item" onClick={() => (setMoreMenu(false), props.onArchive())}>
                <Archive size={15} /> Archive
              </button>
              <button className="menu-item" onClick={() => (setMoreMenu(false), props.onTrash())}>
                <Trash2 size={15} /> Trash
              </button>
            </div>
          )}
          {profileMenu}
        </div>
      )}

      {menu && (
        <PageMenu
          ws={ws}
          page={menu.page}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          mobile={m}
          onEditIcon={() => setIconPicker({ page: menu.page, top: menu.y, left: menu.x })}
          onRename={() => setRenaming(menu.page.id)}
          onSplit={() => props.onSplit(menu.page.id)}
          onSelect={() => {
            anchor.current = menu.page.id;
            setSelection([menu.page.id]);
          }}
          onDuplicate={async (opts) => {
            const copy = await ws.duplicatePage(menu.page.id, opts);
            if (copy) props.onNavigate(`/p/${copy.id}`);
          }}
          onDelete={() => void props.onTrashPages([menu.page.id])}
        />
      )}
      {iconPicker && (
        <EmojiPicker
          anchor={iconPicker}
          onClose={() => setIconPicker(null)}
          onPick={(icon) => {
            setIconPicker(null);
            void ws.updatePage(iconPicker.page.id, { icon });
          }}
        />
      )}
      {bulkMenu && selecting && (
        <BulkMenu
          ws={ws}
          ids={selected}
          x={bulkMenu.x}
          y={bulkMenu.y}
          above={!!bulkMenu && bulkMenu.y > innerHeight / 2}
          onClose={() => setBulkMenu(null)}
          onDone={clearSelection}
          onTrash={() => {
            const ids = selected;
            clearSelection();
            void props.onTrashPages(ids);
          }}
        />
      )}
    </aside>
  );
}

export function pageUrl(id: string): string {
  return `${location.origin}/p/${id}`;
}

/** A saved chat's "•••" menu: open it, or delete it (asked twice, it can't be undone). */
function ChatMenu(props: {
  chat: ChatSummary;
  x: number;
  y: number;
  onOpen: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [confirm, setConfirm] = useState(false);
  const [pos, setPos] = useState({ left: props.x, top: props.y });
  useEffect(() => {
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && props.onClose();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    addEventListener("pointerdown", onDown, true);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("pointerdown", onDown, true);
      removeEventListener("keydown", onKey);
    };
  }, [props]);
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setPos({
      left: Math.max(8, Math.min(props.x, innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(props.y, innerHeight - r.height - 8)),
    });
  }, [props.x, props.y, confirm]);
  return (
    <div className="popover page-menu chat-menu-pop" ref={ref} style={pos}>
      <div className="menu-label chat-menu-pop-title">{props.chat.title || "New chat"}</div>
      {confirm ? (
        <>
          <p className="chat-menu-pop-warn">Delete this chat? This can't be undone.</p>
          <button
            className="menu-item danger"
            onClick={() => {
              haptic("success");
              props.onClose();
              props.onDelete();
            }}
          >
            <Trash2 size={15} /> Delete chat
          </button>
          <button className="menu-item" onClick={props.onClose}>
            <X size={15} /> Cancel
          </button>
        </>
      ) : (
        <>
          <button
            className="menu-item"
            onClick={() => {
              props.onClose();
              props.onOpen();
            }}
          >
            <MessageCircle size={15} /> Open chat
          </button>
          <button className="menu-item danger" onClick={() => setConfirm(true)}>
            <Trash2 size={15} /> Delete
          </button>
        </>
      )}
    </div>
  );
}

interface PageMenuProps {
  ws: Workspace;
  page: Page;
  x: number;
  y: number;
  onClose: () => void;
  onRename?: () => void;
  /** Open the icon picker for this page (the phone's Actions sheet shows "Edit icon" when given). */
  onEditIcon?: () => void;
  onDuplicate: (opts?: { empty?: boolean }) => void;
  onDelete: () => void;
  /** "Open in split view" (sidebar only). */
  onSplit?: () => void;
  /** Start a multi-selection with this page (sidebar only). */
  onSelect?: () => void;
  extra?: React.ReactNode;
  /** The open page's "Suggest edits". */
  suggest?: { on: boolean; toggle: () => void };
  /** The open page's "Appearance & layout". */
  look?: PageLookProps;
  /** The open page's word count, worked out when the menu opens. */
  words?: () => string;
  /** Phone: "Actions" sheet from the bottom, with no new tab / window / split view. */
  mobile?: boolean;
}

/** "Use as AI skill" for a page, "Use as skills database" for a database; nothing for a row of one. */
function skillAction(ws: Workspace, page: Page): { label: string; title: string; run: () => void } | null {
  const parent = page.parentId ? ws.tree.byId.get(page.parentId) : undefined;
  if (!page.skill && parent?.isDatabase && parent.skill) return null;
  const on = !page.skill;
  return {
    label: page.isDatabase ? (on ? "Use as skills database" : "Stop using as skills database") : on ? "Use as AI skill" : "Stop using as AI skill",
    title: page.isDatabase
      ? "Every page in this database is a skill: instructions AI follows when you run it, or when a request fits"
      : "Instructions AI follows when you run it, or when a request fits its description",
    run: () => void ws.updatePage(page.id, { skill: on }).then(loadSkills),
  };
}

/** page "•••" menu: shared by sidebar rows and the page header. A popover, or a bottom sheet on a phone. */
export function PageMenu(props: PageMenuProps) {
  return props.mobile ? <PageActionSheet {...props} /> : <PagePopover {...props} />;
}

function PagePopover(props: PageMenuProps) {
  const { ws, page } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [moving, setMoving] = useState(false);
  const [pos, setPos] = useState({ left: props.x, top: props.y });
  const [words] = useState(() => props.words?.());
  // "Appearance & layout" opens beside its row.
  const [lookRow, setLookRow] = useState<DOMRect | null>(null);
  const lookRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && !lookRef.current?.contains(e.target as Node) && props.onClose();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    addEventListener("mousedown", onDown, true);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("mousedown", onDown, true);
      removeEventListener("keydown", onKey);
    };
  }, [props]);
  // Keep the whole menu on screen once its real size is known.
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setPos({
      left: Math.max(8, Math.min(props.x, innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(props.y, innerHeight - r.height - 8)),
    });
  }, [props.x, props.y, moving]);
  const run = (fn?: () => void) => () => {
    props.onClose();
    fn?.();
  };
  const favorite = ws.favorites.includes(page.id);
  const lockedBy = aiLockSource(ws.tree.byId, page);
  const skill = skillAction(ws, page);
  const editor = ws.members.find((m) => m.id === (page.updatedBy ?? page.createdBy));
  const edited = new Date(page.updatedAt || page.createdAt);

  return (
    <>
    <div
      className="popover page-menu"
      ref={ref}
      style={pos}
      // Another row under the mouse closes it, as in the block menu.
      onMouseOver={(e) => lookRow && !(e.target as Element).closest(".is-look") && (e.target as Element).closest(".menu-item") && setLookRow(null)}
    >
      {moving ? (
        <MoveToPicker ws={ws} pages={[page]} onDone={props.onClose} />
      ) : (
        <>
          <div className="menu-label">{page.isDatabase ? "Database" : "Page"}</div>
          <button className="menu-item" onClick={run(() => void ws.toggleFavorite(page.id))}>
            {favorite ? <StarOff size={15} /> : <Star size={15} />}
            {favorite ? "Remove from Favorites" : "Add to Favorites"}
          </button>
          <div className="menu-sep" />
          <button className="menu-item" onClick={run(() => copyText(pageUrl(page.id)))}>
            <Link2 size={15} /> Copy link
          </button>
          <button className="menu-item" onClick={run(() => props.onDuplicate())}>
            <Copy size={15} /> Duplicate
          </button>
          {page.isDatabase && (
            <button className="menu-item" onClick={run(() => props.onDuplicate({ empty: true }))}>
              <CopyPlus size={15} /> Duplicate without content
            </button>
          )}
          {props.onRename && (
            <button className="menu-item" onClick={run(props.onRename)}>
              <SquarePen size={15} /> Rename
            </button>
          )}
          <button className="menu-item" onClick={() => setMoving(true)}>
            <CornerUpRight size={15} /> Move to
            <ChevronRight className="menu-check" size={14} />
          </button>
          {props.onSelect && (
            <button className="menu-item" onClick={run(props.onSelect)}>
              <SquareCheckBig size={15} /> Select
              <kbd className="menu-kbd">⇧Click</kbd>
            </button>
          )}
          {page.isDatabase && (
            <button className="menu-item" onClick={run(() => openCsvDialog({ kind: "import", databaseId: page.id }))}>
              <Import size={15} /> Merge with CSV
            </button>
          )}
          {page.isDatabase && (
            <button className="menu-item" onClick={run(() => openCsvDialog({ kind: "export", databaseId: page.id }))}>
              <Share size={15} /> Export
            </button>
          )}
          {lockedBy && lockedBy.id !== page.id ? (
            <button
              className="menu-item"
              disabled
              title={`Unlock "${pageTitle(lockedBy)}" to let AI read pages inside it`}
            >
              <BotOff size={15} /> Locked from AI by “{pageTitle(lockedBy)}”
            </button>
          ) : (
            <button
              className="menu-item"
              title={
                page.aiLocked
                  ? "Let AI read this page again"
                  : "AI (Kestra AI and connected agents) will see only the title of this page and its sub-pages"
              }
              onClick={run(() => void ws.updatePage(page.id, { aiLocked: !page.aiLocked }))}
            >
              {page.aiLocked ? <Bot size={15} /> : <BotOff size={15} />}
              {page.aiLocked ? "Unlock for AI" : "Lock from AI"}
            </button>
          )}
          {skill && (
            <button className="menu-item" title={skill.title} onClick={run(skill.run)}>
              <ScrollText size={15} /> {skill.label}
            </button>
          )}
          {page.archivedAt ? (
            <button className="menu-item" onClick={run(() => void ws.unarchivePage(page.id))}>
              <ArchiveRestore size={15} /> Unarchive
            </button>
          ) : (
            <button
              className="menu-item"
              title="Hide this page and its sub-pages from the sidebar and from AI. Find it again under Archive."
              onClick={run(() => void ws.archivePages([page.id]))}
            >
              <Archive size={15} /> Archive
            </button>
          )}
          <button className="menu-item" onClick={run(props.onDelete)}>
            <Trash2 size={15} /> Move to Trash
            <kbd className="menu-kbd">⌘⌫</kbd>
          </button>
          {props.look && (
            <>
              <div className="menu-sep" />
              <button
                className={`menu-item is-look${lookRow ? " is-current" : ""}`}
                aria-haspopup="menu"
                aria-expanded={!!lookRow}
                onMouseEnter={(e) => setLookRow(e.currentTarget.getBoundingClientRect())}
                onClick={(e) => setLookRow(e.currentTarget.getBoundingClientRect())}
              >
                <ALargeSmall size={15} /> Appearance & layout
                <ChevronRight className="menu-check" size={14} />
              </button>
            </>
          )}
          {props.suggest && (
            <>
              <div className="menu-sep" />
              <button className="menu-item" onClick={run(props.suggest.toggle)}>
                <PenLine size={15} /> {props.suggest.on ? "Stop suggesting" : "Suggest edits"}
                <kbd className="menu-kbd">{shortcutHint("suggest")}</kbd>
              </button>
            </>
          )}
          {props.extra && (
            <>
              <div className="menu-sep" />
              {props.extra}
            </>
          )}
          {!props.mobile && (
            <>
              <div className="menu-sep" />
              <button
                className="menu-item"
                onClick={run(() => window.open(pageUrl(page.id), "_blank"))}
              >
                <ArrowUpRight size={15} /> Open in new tab
                <kbd className="menu-kbd">⌘Click</kbd>
              </button>
              <button
                className="menu-item"
                onClick={run(() =>
                  window.open(pageUrl(page.id), "_blank", "popup,width=1100,height=800"),
                )}
              >
                <AppWindow size={15} /> Open in new window
              </button>
              {props.onSplit && (
                <button className="menu-item" onClick={run(props.onSplit)}>
                  <Columns2 size={15} /> Open in split view
                </button>
              )}
            </>
          )}
          <div className="menu-sep" />
          <div className="page-menu-edited">
            <div className="menu-label">Last edited</div>
            {editor && (
              <div className="page-menu-editor">
                <span className="avatar sm" style={{ background: editor.color }}>
                  {editor.name[0]?.toUpperCase() ?? "?"}
                </span>
                {editor.name}
              </div>
            )}
            <div className="page-menu-date">
              {edited.toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
                year: "numeric",
              })}
              , {edited.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
            </div>
            {words && <div className="page-menu-date">{words}</div>}
          </div>
        </>
      )}
    </div>
      {props.look && lookRow && !moving && <LookFlyout ref={lookRef} row={lookRow} menuLeft={pos.left} {...props.look} />}
    </>
  );
}

/** "Appearance & layout", to the left of the page's menu, or to its right when that's where there's room. */
function LookFlyout({ ref, row, menuLeft, ...look }: PageLookProps & { ref: React.RefObject<HTMLDivElement | null>; row: DOMRect; menuLeft: number }) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const left = menuLeft - el.offsetWidth - 2;
    setPos({
      left: left >= 8 ? left : Math.min(row.right + 8, innerWidth - el.offsetWidth - 8),
      top: Math.max(8, Math.min(row.top - 6, innerHeight - el.offsetHeight - 8)),
    });
  }, [ref, row, menuLeft]);
  return (
    <div ref={ref} className="popover page-menu page-look-menu" role="menu" aria-label="Appearance & layout" style={{ ...pos, visibility: pos ? "visible" : "hidden" }}>
      <PageLook {...look} />
    </div>
  );
}

/**
 * The phone's page menu: "Actions" sheet. Opens from "•••" or by
 * holding a page; pull the grabber down (or tap outside) to close it. "Move to"
 * swaps the sheet's content for the picker, the only way to re-parent a page
 * on a phone, where there's no dragging in the sidebar.
 */
function PageActionSheet(props: PageMenuProps) {
  const { ws, page, onClose } = props;
  const [moving, setMoving] = useState(false);
  const [looking, setLooking] = useState(false);
  const [words] = useState(() => props.words?.());
  const [pull, setPull] = useState(0);
  // Opened by a hold, the sheet comes up under the finger that is still down:
  // taps are ignored until it lifts, or its release would press whatever is beneath it.
  const [armed, setArmed] = useState(() => !holdingStill());
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {
    if (armed) return;
    let timer = 0;
    const lifted = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => setArmed(true), 450);
    };
    addEventListener("touchend", lifted, true);
    addEventListener("touchcancel", lifted, true);
    return () => {
      clearTimeout(timer);
      removeEventListener("touchend", lifted, true);
      removeEventListener("touchcancel", lifted, true);
    };
  }, [armed]);

  const grab = (e: ReactPointerEvent) => {
    const startY = e.clientY;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    let dy = 0;
    const move = (ev: PointerEvent) => {
      dy = Math.max(0, ev.clientY - startY);
      setPull(dy);
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      if (dy > 70) onClose();
      else setPull(0);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  const go = (fn?: () => void) => () => {
    onClose();
    fn?.();
  };
  const row = (
    icon: React.ReactNode,
    label: string,
    onClick: () => void,
    opts: { danger?: boolean; chevron?: boolean; disabled?: boolean; title?: string } = {},
  ) => (
    <button
      className={`as-row${opts.danger ? " danger" : ""}`}
      onClick={onClick}
      disabled={opts.disabled}
      title={opts.title}
    >
      {icon}
      <span className="as-label">{label}</span>
      {opts.chevron && <ChevronRight className="as-chev" size={18} />}
    </button>
  );
  const favorite = ws.favorites.includes(page.id);
  const lockedBy = aiLockSource(ws.tree.byId, page);
  const skill = skillAction(ws, page);
  const editor = ws.members.find((m) => m.id === (page.updatedBy ?? page.createdBy));
  const edited = new Date(page.updatedAt || page.createdAt);

  return createPortal(
    <>
      <div
        className={`as-backdrop${armed ? "" : " is-arming"}`}
        style={{ opacity: pull ? Math.max(0, 1 - pull / 300) : undefined }}
        // Close on the tap's click, so the tap doesn't also land on the row under it.
        onClick={onClose}
        onTouchMove={onClose}
      />
      <div
        className={`page-action-sheet${armed ? "" : " is-arming"}`}
        style={{ transform: pull ? `translateY(${pull}px)` : undefined, transition: pull ? "none" : undefined }}
      >
        <div className="as-head" onPointerDown={grab}>
          <div className="as-grab" aria-hidden />
          {(moving || looking) && (
            <button
              className="as-back"
              title="Back"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => (setMoving(false), setLooking(false))}
            >
              <ChevronLeft size={22} />
            </button>
          )}
          <div className="as-title">{moving ? "Move to" : looking ? "Appearance & layout" : "Actions"}</div>
        </div>
        <div className="as-body">
          {moving ? (
            <MoveToPicker ws={ws} pages={[page]} onDone={onClose} />
          ) : looking && props.look ? (
            <PageLook {...props.look} />
          ) : (
            <>
              <div className="as-section">{page.isDatabase ? "Database" : "Page"}</div>
              <div className="as-card">
                {row(favorite ? <StarOff size={22} /> : <Star size={22} />, favorite ? "Remove from Favorites" : "Add to Favorites", go(() => void ws.toggleFavorite(page.id)))}
                {props.onEditIcon && row(<Smile size={22} />, "Edit icon", go(props.onEditIcon))}
                {props.onRename && row(<SquarePen size={22} />, "Rename", go(props.onRename))}
              </div>
              <div className="as-card">
                {row(<Link2 size={22} />, "Copy link", go(() => copyText(pageUrl(page.id))))}
                {row(<Copy size={22} />, "Duplicate", go(() => props.onDuplicate()))}
                {page.isDatabase && row(<CopyPlus size={22} />, "Duplicate without content", go(() => props.onDuplicate({ empty: true })))}
                {page.isDatabase && row(<Import size={22} />, "Merge with CSV", go(() => openCsvDialog({ kind: "import", databaseId: page.id })))}
                {page.isDatabase && row(<Share size={22} />, "Export", go(() => openCsvDialog({ kind: "export", databaseId: page.id })))}
                {row(<CornerUpRight size={22} />, "Move to", () => setMoving(true), { chevron: true })}
                {row(<Trash2 size={22} />, "Move to Trash", go(props.onDelete), { danger: true })}
              </div>
              <div className="as-card">
                {props.look && row(<ALargeSmall size={22} />, "Appearance & layout", () => setLooking(true), { chevron: true })}
                {props.suggest && row(<PenLine size={22} />, props.suggest.on ? "Stop suggesting" : "Suggest edits", go(props.suggest.toggle))}
                {props.onSelect && row(<SquareCheckBig size={22} />, "Select", go(props.onSelect))}
                {lockedBy && lockedBy.id !== page.id
                  ? row(<BotOff size={22} />, `Locked from AI by “${pageTitle(lockedBy)}”`, () => undefined, {
                      disabled: true,
                      title: `Unlock "${pageTitle(lockedBy)}" to let AI read pages inside it`,
                    })
                  : row(
                      page.aiLocked ? <Bot size={22} /> : <BotOff size={22} />,
                      page.aiLocked ? "Unlock for AI" : "Lock from AI",
                      go(() => void ws.updatePage(page.id, { aiLocked: !page.aiLocked })),
                    )}
                {skill && row(<ScrollText size={22} />, skill.label, go(skill.run), { title: skill.title })}
                {page.archivedAt
                  ? row(<ArchiveRestore size={22} />, "Unarchive", go(() => void ws.unarchivePage(page.id)))
                  : row(<Archive size={22} />, "Archive", go(() => void ws.archivePages([page.id])))}
                {props.extra}
              </div>
              <div className="as-card as-info">
                <div>{editor ? `Last edited by ${editor.name}` : "Last edited"}</div>
                <div>
                  {edited.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })} at{" "}
                  {edited.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
                </div>
                {words && <div>{words}</div>}
              </div>
            </>
          )}
        </div>
      </div>
    </>,
    document.body,
  );
}

/** The selection's menu: favorite, duplicate, move, archive or trash every selected page. */
function BulkMenu(props: {
  ws: Workspace;
  ids: string[];
  x: number;
  y: number;
  /** Open upward from (x, y) — from the bottom bar. */
  above: boolean;
  onClose: () => void;
  /** The action is done; drop the selection. */
  onDone: () => void;
  onTrash: () => void;
}) {
  const { ws, ids } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [moving, setMoving] = useState(false);
  const [pos, setPos] = useState({ left: props.x, top: props.y });
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element;
      if (!ref.current?.contains(t) && !t.closest?.(".sb-select-bar")) props.onClose();
    };
    addEventListener("mousedown", onDown, true);
    return () => removeEventListener("mousedown", onDown, true);
  }, [props]);
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const top = props.above ? props.y - r.height : props.y;
    setPos({
      left: Math.max(8, Math.min(props.x, innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(top, innerHeight - r.height - 8)),
    });
  }, [props.x, props.y, props.above, moving]);
  const pages = ids.map((id) => ws.tree.byId.get(id)).filter((p): p is Page => !!p);
  const allFavorite = pages.every((p) => ws.favorites.includes(p.id));
  const done = (fn: () => unknown) => () => {
    props.onDone();
    void fn();
  };
  return (
    <div className="popover page-menu" ref={ref} style={pos}>
      {moving ? (
        <MoveToPicker ws={ws} pages={pages} onDone={props.onDone} />
      ) : (
        <>
          <div className="menu-label">{pages.length} pages</div>
          <button
            className="menu-item"
            onClick={done(async () => {
              for (const p of pages)
                if (ws.favorites.includes(p.id) === allFavorite) await ws.toggleFavorite(p.id);
            })}
          >
            {allFavorite ? <StarOff size={15} /> : <Star size={15} />}
            {allFavorite ? "Remove from Favorites" : "Add to Favorites"}
          </button>
          <div className="menu-sep" />
          <button
            className="menu-item"
            onClick={done(() => Promise.all(pages.map((p) => ws.duplicatePage(p.id))))}
          >
            <Copy size={15} /> Duplicate
          </button>
          <button className="menu-item" onClick={() => setMoving(true)}>
            <CornerUpRight size={15} /> Move to
            <ChevronRight className="menu-check" size={14} />
          </button>
          <button className="menu-item" onClick={done(() => ws.archivePages(pages.map((p) => p.id)))}>
            <Archive size={15} /> Archive
          </button>
          <button className="menu-item" onClick={props.onTrash}>
            <Trash2 size={15} /> Move to Trash
            <kbd className="menu-kbd">⌘⌫</kbd>
          </button>
        </>
      )}
    </div>
  );
}

/** "Move to": a searchable list of places pages can go — a section root or any page outside their own subtrees. */
function MoveToPicker(props: { ws: Workspace; pages: Page[]; onDone: () => void }) {
  const { ws, pages } = props;
  const [q, setQ] = useState("");
  const moving = new Set(pages.map((p) => p.id));
  const blocked = new Set<string>(moving);
  for (const p of ws.pages) {
    // Walk up from each page; if we hit a moving page it's a descendant.
    for (let a: Page | undefined = p; a; a = a.parentId ? ws.tree.byId.get(a.parentId) : undefined)
      if (moving.has(a.id)) {
        blocked.add(p.id);
        break;
      }
  }
  const single = pages.length === 1 ? pages[0] : undefined;
  const needle = q.trim().toLowerCase();
  const targets = ws.pages
    .filter((p) => !blocked.has(p.id) && p.id !== single?.parentId)
    .filter((p) => !needle || pageTitle(p).toLowerCase().includes(needle))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 50);
  const move = async (patch: Partial<Pick<Page, "parentId" | "private">>) => {
    props.onDone();
    for (const p of pages) await ws.updatePage(p.id, patch);
  };
  const roots = [
    { label: "Private", private: true },
    { label: "Workspace", private: false },
  ].filter(
    (r) =>
      (!single || single.parentId ? true : r.private !== single.private) &&
      r.label.toLowerCase().includes(needle),
  );
  return (
    <div className="move-picker">
      <input
        className="move-picker-input"
        // On a phone the keyboard would cover the list: let a tap on the field bring it up.
        autoFocus={!isTouch()}
        placeholder={single ? "Move page to…" : `Move ${pages.length} pages to…`}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          const first = targets[0];
          if (roots[0]) void move({ private: roots[0].private });
          else if (first) void move({ parentId: first.id });
        }}
      />
      <div className="move-picker-list">
        {roots.map((r) => (
          <button
            key={r.label}
            className="menu-item"
            onClick={() => void move({ private: r.private })}
          >
            {r.private ? <Lock size={15} /> : <Users size={15} />} {r.label}
          </button>
        ))}
        {targets.length > 0 && <div className="menu-label">Pages</div>}
        {targets.map((p) => (
          <button key={p.id} className="menu-item" onClick={() => void move({ parentId: p.id })}>
            <PageIcon
              icon={p.icon}
              size={15}
              fallback={
                p.isDatabase ? (
                  <Table size={15} strokeWidth={1.6} />
                ) : (
                  <FileText size={15} strokeWidth={1.6} />
                )
              }
            />
            <span className="move-picker-title">{pageTitle(p)}</span>
          </button>
        ))}
        {!roots.length && !targets.length && <div className="menu-label">No matches</div>}
      </div>
    </div>
  );
}

const RESTORE_LABEL = {
  revert: "Restore",
  trash: "Move to Trash",
  untrash: "Restore from Trash",
  uncomment: "Delete comment",
} as const;
const RESTORE_HINT = {
  revert: "Put things back as they were before this change",
  trash: "Undo this by moving the page to Trash",
  untrash: "Bring the page back from Trash",
  uncomment: "Delete this comment (you can restore it from the Inbox)",
} as const;

/**
 * One entry in "All updates": who did what to which page (and the agent, when
 * one did it as them), a peek at what changed that expands to every line, and
 * Restore to take it back.
 */
function ActivityEntry(props: { item: ActivityItem; author?: User; you: boolean; onOpen: () => void }) {
  const { author } = props;
  // The entry with every changed line, once asked for.
  const [full, setFull] = useState<ActivityItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const item = full ?? props.item;
  const name = props.you ? "You" : (author?.name ?? "Someone");
  const seeAll = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (full) return setFull(null);
    void api
      .get<{ item: ActivityItem }>(`/api/activity/${props.item.id}`)
      .then((r) => setFull(r.item))
      .catch(() => setError("Couldn't load the changes."));
  };
  const restore = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const action = props.item.restore;
    if (!action || busy) return;
    const what = { values: "this row's properties", column: "these columns", view: "these views", comment: "these comments" }[
      props.item.kind as "values" | "column" | "view" | "comment"
    ];
    if (
      action === "revert" &&
      !confirm(
        what
          ? `Put ${what} in “${props.item.pageTitle || "Untitled"}” back as they were before this change?`
          : `Put “${props.item.pageTitle || "Untitled"}” back as it was before this change?`,
      )
    )
      return;
    if (action === "uncomment" && !confirm("Delete this comment?")) return;
    setBusy(true);
    setError("");
    try {
      const conflict = await restoreActivity(props.item.id);
      if (conflict) {
        const n = conflict.later;
        if (
          confirm(
            `The page changed ${n} more time${n === 1 ? "" : "s"} after this. Restoring takes ${n === 1 ? "that" : "those"} back too. You can undo the restore from the Inbox. Restore anyway?`,
          )
        )
          await restoreActivity(props.item.id, true);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const page = (
    <b>
      {iconText(item.pageIcon) && `${iconText(item.pageIcon)} `}
      {item.pageTitle || "Untitled"}
    </b>
  );
  const line =
    item.kind === "created" ? (
      <>created {page}</>
    ) : item.kind === "trashed" ? (
      <>moved {page} to Trash</>
    ) : item.kind === "restored" ? (
      <>restored {page}</>
    ) : item.kind === "commented" ? (
      <>commented in {page}</>
    ) : item.kind === "values" ? (
      <>changed {page}</>
    ) : item.kind === "column" ? (
      <>changed the columns of {page}</>
    ) : item.kind === "view" ? (
      <>changed the views of {page}</>
    ) : item.kind === "comment" ? (
      <>changed comments in {page}</>
    ) : item.title && !item.diff ? (
      <>renamed {page}</>
    ) : (
      <>edited {page}</>
    );
  const diff = item.diff;
  const more = diff
    ? diff.addedCount - diff.added.length + diff.removedCount - diff.removed.length
    : (item.more ?? 0);
  return (
    <div
      role="button"
      tabIndex={0}
      className={`inbox-item activity-item${item.inTrash ? " is-resolved" : ""}`}
      onClick={props.onOpen}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          props.onOpen();
        }
      }}
    >
      {item.via ? (
        <span className="avatar is-agent" title={`${item.via}, an agent acting as ${name}`}>
          <Bot size={14} strokeWidth={2} />
        </span>
      ) : (
        <span className="avatar" style={{ background: author?.color ?? "#999" }}>
          {(author?.name ?? "?")[0]?.toUpperCase()}
        </span>
      )}
      <span className="inbox-body">
        <span className="inbox-line">
          {item.via ? (
            <>
              <b>{item.via}</b> <span className="activity-as">as {props.you ? "you" : name}</span> {line}
            </>
          ) : (
            <>
              <b>{name}</b> {line}
            </>
          )}
        </span>
        {item.title && (
          <span className="activity-diff">
            <s>{item.title.from || "Untitled"}</s> → {item.title.to || "Untitled"}
          </span>
        )}
        {item.kind === "commented" && (
          <>
            {item.quote && <span className="inbox-quote">{item.quote}</span>}
            <span className="inbox-text">{item.body}</span>
          </>
        )}
        {item.lines && (
          <span className="activity-diff">
            {item.lines.map((l, i) => (
              <span key={i} className="is-changed">
                {l}
              </span>
            ))}
            {more > 0 && (
              <span className="activity-more">
                {more} more change{more === 1 ? "" : "s"}
              </span>
            )}
          </span>
        )}
        {diff && (
          <span className="activity-diff">
            {diff.added.map((l, i) => (
              <span key={`a${i}`} className="is-added">
                {l}
              </span>
            ))}
            {diff.removed.map((l, i) => (
              <span key={`r${i}`} className="is-removed">
                {l}
              </span>
            ))}
            {more > 0 && (
              <span className="activity-more">
                {more} more line{more === 1 ? "" : "s"} changed
              </span>
            )}
          </span>
        )}
        <span className="inbox-time activity-foot">
          <span>
            {timeAgo(item.at)}
            {item.inTrash ? " · In Trash" : ""}
          </span>
          {(more > 0 || full) && (
            <button className="activity-action" onClick={seeAll}>
              {full ? "Show less" : "See all changes"}
            </button>
          )}
          {props.item.restore && (
            <button
              className="activity-action"
              title={RESTORE_HINT[props.item.restore]}
              disabled={busy}
              onClick={(e) => void restore(e)}
            >
              {busy ? "Restoring…" : RESTORE_LABEL[props.item.restore]}
            </button>
          )}
        </span>
        {error && <span className="activity-error">{error}</span>}
      </span>
    </div>
  );
}

function timeAgo(t: number): string {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return "Just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return new Date(t).toLocaleDateString();
}

function groupByDate(chats: ChatSummary[]): [string, ChatSummary[]][] {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  const today = day.getTime();
  const buckets: [string, (t: number) => boolean][] = [
    ["Today", (t) => t >= today],
    ["Yesterday", (t) => t >= today - 86400_000],
    ["Previous 7 days", (t) => t >= today - 7 * 86400_000],
    ["Previous 30 days", (t) => t >= today - 30 * 86400_000],
    ["Older", () => true],
  ];
  const out = new Map<string, ChatSummary[]>();
  for (const c of [...chats].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const label = buckets.find(([, test]) => test(c.updatedAt))![0];
    out.set(label, [...(out.get(label) ?? []), c]);
  }
  return [...out];
}

/**
 * Where the desktop app's workspace lives, with a 3-color status dot:
 *   • Green  — connected and synced
 *   • Yellow — reconnecting to the server or syncing local changes
 *   • Red    — offline / server unreachable (edits stay saved on this device)
 */
function WorkspaceWhere() {
  const { offline, reconnecting, pending, unsyncedDocs } = useOffline();
  const unsynced = pending + unsyncedDocs;
  if (isLocalWorkspace()) {
    if (offline) {
      return (
        <span
          role="button"
          tabIndex={0}
          className="sb-ws-where is-offline is-clickable"
          title="Local workspace server isn't answering. Click to retry."
          onClick={(e) => {
            e.stopPropagation();
            reconnectNow();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              reconnectNow();
            }
          }}
        >
          Offline
        </span>
      );
    }
    return (
      <span className="sb-ws-where is-local" title="Local workspace, private to this Mac">
        Local
      </span>
    );
  }
  if (offline) {
    const unsyncedNote = unsynced ? ` (${unsynced} change${unsynced === 1 ? "" : "s"} saved locally)` : "";
    return (
      <span
        role="button"
        tabIndex={0}
        className="sb-ws-where is-offline is-clickable"
        title={`Can't reach ${location.host}${unsyncedNote}. Everything you write is saved on this device and will sync automatically. Click to retry now.`}
        onClick={(e) => {
          e.stopPropagation();
          reconnectNow();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            reconnectNow();
          }
        }}
      >
        Offline
      </span>
    );
  }
  if (reconnecting || unsynced > 0) {
    const label = reconnecting ? "Reconnecting" : "Syncing";
    const title = reconnecting
      ? `Reconnecting to ${location.host}… Everything you write is saved on this device. Click to retry now.`
      : `Syncing ${unsynced} change${unsynced === 1 ? "" : "s"} to ${location.host}…`;
    return (
      <span
        role="button"
        tabIndex={0}
        className="sb-ws-where is-reconnecting is-clickable"
        title={title}
        onClick={(e) => {
          e.stopPropagation();
          reconnectNow();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            reconnectNow();
          }
        }}
      >
        {label}
      </span>
    );
  }
  return (
    <span className="sb-ws-where is-server" title={`Connected to ${location.host}`}>
      Server
    </span>
  );
}

// ── A database's views in the tree ──
// Expanding a database shows its views, each a row with a bullet, as in
// sidebar ("Notes" → "List"). A click opens the database on that view;
// the one showing is highlighted while the database is open.
function DatabaseViewRows(props: {
  databaseId: string;
  ws: Workspace;
  active: boolean;
  mobile: boolean;
  paddingLeft: number;
  onOpen: () => void;
}) {
  const { databaseId } = props;
  const [views, setViews] = useState<DbView[] | null>(null);
  const version = props.ws.dbVersion[databaseId] ?? 0;
  const [activeView] = useLocalPref<string | null>(`kv-dbview-${databaseId}`, null);
  useEffect(() => {
    let live = true;
    const loadViews = () => {
      api
        .get<{ database: { views: DbView[] } }>(`/api/databases/${databaseId}`)
        .then((r) => live && setViews([...r.database.views].sort((a, b) => a.position - b.position)))
        .catch(() => live && setViews([]));
    };
    loadViews();
    addEventListener(OFFLINE_FLUSHED, loadViews);
    return () => {
      live = false;
      removeEventListener(OFFLINE_FLUSHED, loadViews);
    };
  }, [databaseId, version]);
  if (!views) return null;
  if (!views.length)
    return (
      <div className="tree-empty" style={{ paddingLeft: props.paddingLeft + (props.mobile ? 36 : 22) }}>
        No views
      </div>
    );
  const showing = views.find((v) => v.id === activeView) ?? views[0]!;
  return (
    <div>
      {views.map((v) => {
        return (
          <div
            key={v.id}
            className={`tree-row tree-view-row${props.active && v.id === showing.id ? " is-active" : ""}`}
            style={{ paddingLeft: props.paddingLeft }}
            onClick={() => {
              setLocalPref(`kv-dbview-${databaseId}`, v.id);
              props.onOpen();
            }}
          >
            <span className="tree-toggle tree-view-icon" title={`${v.type[0]!.toUpperCase()}${v.type.slice(1)} view`}>
              <span className="tree-view-bullet" />
            </span>
            <span className="tree-title">{v.name}</span>
          </div>
        );
      })}
    </div>
  );
}
