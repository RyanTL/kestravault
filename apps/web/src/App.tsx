import { applyContrast } from "./contrast";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseId } from "../shared/dbschema.ts";
import { AI_REVIEW_CHANGED, api, ApiError, type AiModel, type AiModelInfo, type InboxItem, type Page, type User } from "./api";
import type { Workspace } from "./store";
import {
  applyTheme,
  goBackAnimated,
  isTyping,
  pageIdFromPath,
  pageTitle,
  useIsMobile,
  useLocalPref,
  usePath,
  useWorkspace,
  type Theme,
} from "./store";
import { setDirectory } from "./directory";
import {
  closeNativeScreen,
  inNativeShell,
  nativeChat,
  nativeComments,
  nativeNavigate,
  nativePanel,
  nativeScreenReady,
} from "./nativeShell";
import { iconText } from "./components/PageIcon";
import { clearAllPageCaches } from "./editor/pageCache";
import { clearPageScrolls } from "./pageScroll";
import { AUTH_EXPIRED, clearOfflineCopy, rememberAuth, setOfflineUser } from "./offline/net";
import { AuthScreen } from "./components/AuthScreen";
import { FormScreen } from "./form/FormScreen";
import { PlaceAnswer } from "./database/PlaceAnswer";
import { Sidebar } from "./components/Sidebar";
import { PageView } from "./components/PageView";
import { ChatPanel } from "./components/ChatPanel";
import { ASK_AI } from "./aiSelection";
import { AI_REPLY_DONE, OPEN_CHAT, changesSummary, type ReplyDone } from "./aiWatch";
import { goToComment } from "./comments";
import { useCommentsContext } from "./components/Comments";
import { CommentsPanel } from "./components/CommentsPanel";
import { PagePreview } from "./components/PagePreview";
import { SearchModal } from "./components/SearchModal";
import { TabBar, PAGE_DRAG, tabIds, type TabItem } from "./components/TabBar";
import { MyTasks, TASKS_PATH, TASKS_TAB } from "./components/MyTasks";
import { SkillsView } from "./components/SkillsView";
import { RoutinesView } from "./components/RoutinesView";
import { RoutineForm } from "./components/RoutineForm";
import { SKILLS_PATH, SKILLS_TAB, useSkillsSync } from "./skills";
import { ASK_IN_CHAT, EDIT_ROUTINE, ROUTINES_PATH, ROUTINES_TAB, useRoutinesSync } from "./routines";
import { NewTab, NEW_PATH, NEW_TAB } from "./components/NewTab";
import { UpdateReadyToast, UpdatedToast, WhatsNewModal } from "./components/WhatsNew";
import { ImportScreen } from "./components/ImportScreen";
import { closeCsvDialog, useCsvDialog } from "./database/csvDialogs";
import { useUpdateReady } from "./appUpdate";
import { LATEST_RELEASE } from "./changelog";
import { openReminder, useDueReminders } from "./reminders";
import { AlarmClock, ArrowLeftRight, ChevronsRight, Columns2, Maximize2, X } from "lucide-react";
import { catchPageLinks } from "./openLink";
import { setPeekHandler } from "./peek";
import { AiAvatar } from "./components/AiAvatar";
import { OfflineFailedToast, OfflinePill, useOfflineToast } from "./components/OfflineNotice";
import type { Editor } from "./editor/schema";

// Opened now and then, and a sizeable chunk of UI: loaded on first open.
const settingsModule = () => import("./components/SettingsModal");
const ButtonSetupHost = lazy(() => import("./database/ButtonDialog"));
const AutomationSetupHost = lazy(() => import("./database/AutomationDialog"));
const CsvImport = lazy(() => import("./database/CsvImport").then((m) => ({ default: m.CsvImport })));
const CsvExport = lazy(() => import("./database/CsvExport").then((m) => ({ default: m.CsvExport })));
const SettingsModal = lazy(() => settingsModule().then((m) => ({ default: m.SettingsModal })));
const ArchiveModal = lazy(() => settingsModule().then((m) => ({ default: m.ArchiveModal })));
const TrashModal = lazy(() => settingsModule().then((m) => ({ default: m.TrashModal })));

interface AuthState {
  needsSetup: boolean;
  user: User | null;
  workspaceName: string;
}

export function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [bootError, setBootError] = useState("");
  /** A form for the workspace that someone who isn't signed in opened. */
  const [signInFor, setSignInFor] = useState<string | null>(null);
  const [path, routerNavigate] = usePath();
  // In the native app, other pages open as native screens (nativeShell.ts).
  const navigate = useMemo(
    () => (inNativeShell() ? nativeNavigate(routerNavigate) : routerNavigate),
    [routerNavigate],
  );

  const loadAuth = useCallback(() => {
    api.get<AuthState>("/api/auth/state").then(
      (a) => {
        setBootError("");
        setAuth(a);
      },
      // A network failure is a bare TypeError ("Failed to fetch"); say it plainly.
      (err: unknown) => setBootError(err instanceof ApiError ? err.message : "The server didn't answer."),
    );
  }, []);
  useEffect(loadAuth, [loadAuth]);
  // If any request or WebSocket gets a 401/unauthenticated, re-verify auth state
  // so the user gets a clean sign-in prompt instead of a broken session.
  useEffect(() => {
    const onExpired = () => loadAuth();
    addEventListener(AUTH_EXPIRED, onExpired);
    return () => removeEventListener(AUTH_EXPIRED, onExpired);
  }, [loadAuth]);
  // The server may just be restarting (an update): keep trying.
  useEffect(() => {
    if (!bootError) return;
    const t = setTimeout(loadAuth, 4000);
    return () => clearTimeout(t);
  }, [bootError, loadAuth]);

  if (!auth)
    return bootError ? (
      <div className="boot boot-error" role="alert">
        <p>Can't reach your workspace right now.</p>
        <p className="boot-detail">{bootError} Retrying in a moment…</p>
        <button className="btn" onClick={loadAuth}>
          Try again
        </button>
      </div>
    ) : (
      <div className="boot" />
    );

  // A form to fill out has the window to itself, and one shared on the web opens for someone who isn't signed in.
  const formId = auth.needsSetup || inNativeShell() ? undefined : /^\/form\/([\w-]+)/.exec(path)?.[1];
  if (formId && (auth.user || signInFor !== formId))
    return <FormScreen place={auth.user ? PlaceAnswer : undefined} key={`${formId} ${auth.user?.id ?? ""}`} id={formId} onSignIn={() => setSignInFor(formId)} onOpenResponse={auth.user ? (id) => navigate(`/p/${id}`) : undefined} />;

  const invite = /^\/invite\/([\w-]+)/.exec(path)?.[1];
  // A password reset link opens its form even in a browser that's signed in (maybe as someone else).
  const reset = auth.needsSetup ? undefined : /^\/reset\/([\w-]+)/.exec(path)?.[1];
  if (!auth.user || reset) {
    return (
      <AuthScreen
        key={reset ? "reset" : "auth"}
        mode={auth.needsSetup ? "setup" : reset ? "reset" : invite ? "invite" : "login"}
        inviteToken={invite}
        resetToken={reset}
        workspaceName={auth.workspaceName}
        onStale={loadAuth}
        onAuthed={(user) => {
          setAuth({ ...auth, needsSetup: false, user });
          rememberAuth({ ...auth, needsSetup: false, user });
          if (invite || reset) navigate("/", true);
        }}
      />
    );
  }
  // Keep this account's offline copy (offline/net.ts) before the workspace first reads.
  setOfflineUser(auth.user.id);
  return (
    <WorkspaceApp
      user={auth.user}
      workspaceName={auth.workspaceName}
      onWorkspaceName={(workspaceName) => setAuth({ ...auth, workspaceName })}
      path={path}
      navigate={navigate}
      onLogout={async () => {
        await api.post("/api/auth/logout");
        setAuth({ ...auth, user: null });
        navigate("/", true);
        // Signed out: no page content stays behind in this browser.
        clearPageScrolls();
        void clearAllPageCaches();
        void clearOfflineCopy();
      }}
    />
  );
}

/** Tabs that aren't a page. */
const SCREEN_TABS = [TASKS_TAB, SKILLS_TAB, ROUTINES_TAB, NEW_TAB];

function WorkspaceApp(props: {
  user: User;
  workspaceName: string;
  onWorkspaceName: (n: string) => void;
  path: string;
  navigate: (to: string, replace?: boolean) => void;
  onLogout: () => void;
}) {
  const { navigate } = props;
  const ws = useWorkspace();
  useSkillsSync(ws);
  useRoutinesSync();
  const offlineToast = useOfflineToast();
  // The native app is a phone-style stack on iPad too: one page per screen.
  const mobile = useIsMobile() || inNativeShell();
  const [theme, setTheme] = useLocalPref<Theme>("kv-theme-pref", "system");
  const [savedModel, setModel] = useLocalPref<AiModel>("kv-model", "sonnet");
  const [sidebarOpen, setSidebarOpen] = useLocalPref("kv-sidebar", true);
  const [rightPanel, setRightPanel] = useState<"chat" | "comments" | null>(null);
  const [search, setSearch] = useState(false);
  const [settings, setSettings] = useState<string | null>(null);
  const [trash, setTrash] = useState(false);
  const [archive, setArchive] = useState(false);
  // What's new: the release last seen here, and which release the screen opens at.
  const [seenRelease, setSeenRelease] = useLocalPref<string | null>("kv-whats-new-seen", null);
  const [whatsNew, setWhatsNew] = useState<string | null>(null);
  const openWhatsNew = (id?: string) => {
    setSeenRelease(LATEST_RELEASE);
    setWhatsNew(id ?? LATEST_RELEASE);
  };
  // A newer build is live on the server: offer a restart (until dismissed for that build).
  const updateReady = useUpdateReady();
  const [updateDismissed, setUpdateDismissed] = useState<string | null>(null);
  const [leftEditor, setLeftEditor] = useState<Editor | null>(null);
  const [rightEditor, setRightEditor] = useState<Editor | null>(null);
  const [models, setModels] = useState<AiModelInfo[]>([]);
  // A saved model whose provider was disconnected falls back to the first one available.
  const model =
    models.length && !models.some((m) => m.id === savedModel) ? models[0]!.id : savedModel;
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  const [chatToOpen, setChatToOpen] = useState<{ id: string | null; n: number }>({
    id: null,
    n: 0,
  });
  // A reply that finished while the chat was closed: "Kestra AI finished · Review".
  const reminder = useDueReminders(navigate);
  const [aiDone, setAiDone] = useState<ReplyDone | null>(null);
  // The routine whose form is open; its id is null for a new one.
  const [routineForm, setRoutineForm] = useState<{ id: string | null } | null>(null);
  const closeRoutineForm = useCallback(() => setRoutineForm(null), []);
  useEffect(() => {
    const onDone = (e: Event) => {
      const d = (e as CustomEvent<ReplyDone>).detail;
      if (d.background) setAiDone(d);
    };
    const onOpen = (e: Event) => {
      setChatToOpen((c) => ({ id: (e as CustomEvent<string>).detail, n: c.n + 1 }));
      setRightPanel("chat");
    };
    const onReviewed = () => setAiDone(null);
    addEventListener(AI_REPLY_DONE, onDone);
    const onAsk = () => setRightPanel("chat");
    const onQuestion = (e: Event) => {
      setPendingQuestion((e as CustomEvent<string>).detail);
      setChatToOpen((c) => ({ id: null, n: c.n + 1 }));
      setRightPanel("chat");
    };
    const onRoutine = (e: Event) => setRoutineForm({ id: (e as CustomEvent<string | null>).detail });
    addEventListener(ASK_IN_CHAT, onQuestion);
    addEventListener(EDIT_ROUTINE, onRoutine);
    addEventListener(OPEN_CHAT, onOpen);
    addEventListener(ASK_AI, onAsk);
    addEventListener(AI_REVIEW_CHANGED, onReviewed);
    return () => {
      removeEventListener(AI_REVIEW_CHANGED, onReviewed);
      removeEventListener(AI_REPLY_DONE, onDone);
      removeEventListener(OPEN_CHAT, onOpen);
      removeEventListener(ASK_AI, onAsk);
      removeEventListener(ASK_IN_CHAT, onQuestion);
      removeEventListener(EDIT_ROUTINE, onRoutine);
    };
  }, []);
  // Tabs: each is one page, or two pages grouped in a split view (left, right).
  const legacyTabs = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem("kv-tabs") ?? "[]") as string[];
    } catch {
      return [];
    }
  }, []);
  const [items, setItems] = useLocalPref<TabItem[]>("kv-tab-items", legacyTabs);
  const [splitRatio, setSplitRatio] = useLocalPref("kv-split-ratio", 0.5);
  const [dropSide, setDropSide] = useState<"left" | "right" | null>(null);
  const panesRef = useRef<HTMLDivElement>(null);
  const [systemDark, setSystemDark] = useState(
    () => matchMedia("(prefers-color-scheme: dark)").matches,
  );

  useEffect(() => {
    applyTheme(theme);
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      setSystemDark(mq.matches);
      applyTheme(theme);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [theme]);
  useEffect(() => applyContrast(), []);
  const effectiveTheme: "light" | "dark" =
    theme === "system" ? (systemDark ? "dark" : "light") : theme;

  useEffect(() => {
    void api.get<{ models: AiModelInfo[] }>("/api/ai/config").then((c) => setModels(c.models));
  }, []);

  const pageId = pageIdFromPath(props.path);
  const page: Page | undefined = pageId ? ws.tree.byId.get(pageId) : undefined;
  // A database row open in the side peek (desktop only; a phone opens the row as a page).
  const [peekId, setPeekId] = useState<string | null>(null);
  const peekPage = peekId ? ws.tree.byId.get(peekId) : undefined;
  // The peek's width, dragged from its left edge (saved when the drag ends; double-click resets).
  const [peekWidth, setPeekWidth] = useLocalPref<number | null>("kv-peek-width", null);
  const [peekDrag, setPeekDrag] = useState<number | null>(null);
  const peekRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (mobile) return;
    setPeekHandler(setPeekId);
    return () => setPeekHandler(null);
  }, [mobile]);
  // Opening another page (or going back) closes the peek, as does Escape.
  useEffect(() => setPeekId(null), [props.path]);
  useEffect(() => {
    if (!peekId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector(".popover")) setPeekId(null);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [peekId]);
  const onTasks = props.path === TASKS_PATH;
  const onSkills = props.path === SKILLS_PATH;
  const onRoutines = props.path === ROUTINES_PATH;
  // In the native app, Settings, Trash and Archive are screens of their own, and closing one goes back.
  const panel = nativePanel(props.path);
  const closePanel = (close: () => void) => () => {
    close();
    if (panel) closeNativeScreen();
  };
  useEffect(() => {
    if (panel === "settings") setSettings("general");
    else if (panel === "members") setSettings("members");
    else if (panel === "trash") setTrash(true);
    else if (panel === "archive") setArchive(true);
    else if (panel === "whats-new") openWhatsNew();
    else if (panel === "import") nativeScreenReady("Import");
  }, [panel]);
  // The native app's Kestra AI screen, and a page it opened from its Inbox with the comments showing.
  const chatScreen = nativeChat(props.path);
  const onChatScreen = !!chatScreen;
  useEffect(() => {
    if (onChatScreen) nativeScreenReady("Kestra AI");
  }, [onChatScreen]);
  useEffect(() => {
    if (nativeComments(props.path)) setRightPanel("comments");
  }, [props.path]);
  const onNew = !mobile && props.path === NEW_PATH;
  const namedRow = parseId(props.path.slice(1)) ? props.path.slice(1) : null;
  // The URL is the focused page (or My Tasks, or the blank tab); its tab is the
  // active one. In a split, the URL follows whichever side you're working in.
  const tabId = onTasks ? TASKS_TAB : onSkills ? SKILLS_TAB : onRoutines ? ROUTINES_TAB : onNew ? NEW_TAB : pageId;
  const pathOf = (id: string) =>
    id === TASKS_TAB ? TASKS_PATH : id === SKILLS_TAB ? SKILLS_PATH : id === ROUTINES_TAB ? ROUTINES_PATH : id === NEW_TAB ? NEW_PATH : `/p/${id}`;
  const activeIndex = tabId ? items.findIndex((t) => tabIds(t).includes(tabId)) : -1;
  const activeItem = items[activeIndex];
  const pair = !mobile && Array.isArray(activeItem) ? activeItem : null;
  const focusSide: "left" | "right" = pair && pair[1] === tabId ? "right" : "left";
  const pageOf = (id: string | undefined) =>
    id && !SCREEN_TABS.includes(id) ? ws.tree.byId.get(id) : undefined;
  const editor = focusSide === "right" ? rightEditor : leftEditor;

  /** `list` without `id`; a split that loses a side becomes a plain tab. */
  const without = (list: TabItem[], id: string): TabItem[] =>
    list.flatMap((t): TabItem[] =>
      typeof t === "string"
        ? t === id
          ? []
          : [t]
        : t.includes(id)
          ? [t[0] === id ? t[1] : t[0]]
          : [t],
    );
  /** Put a split group where tab `at` is (or at the end); its pages leave other tabs. */
  const placePair = (at: number, left: string, right: string, focusId: string) => {
    const SLOT = "\u0000slot";
    const replaced = items[at]
      ? tabIds(items[at]!).filter((id) => id !== left && id !== right)
      : [];
    let list: TabItem[] = items.map((t, i) => (i === at ? SLOT : t));
    list = without(without(list, left), right);
    const j = list.indexOf(SLOT);
    const group: TabItem[] = [[left, right], ...replaced];
    if (j >= 0) list.splice(j, 1, ...group);
    else list.push(...group);
    setItems(list);
    navigate(pathOf(focusId));
  };
  const swap = (i = activeIndex) => {
    const t = items[i];
    if (Array.isArray(t)) setItems(items.map((x, j) => (j === i ? [t[1], t[0]] : x)));
  };
  /** Break a split back into two tabs. */
  const separate = (i = activeIndex) => {
    const t = items[i];
    if (Array.isArray(t))
      setItems(items.flatMap((x, j): TabItem[] => (j === i ? [t[0], t[1]] : [x])));
  };
  const openInSplit = (id: string) => {
    if (pair) {
      if (pair.includes(id)) return swap();
      return placePair(activeIndex, pair[0], id, id);
    }
    if (tabId && id !== tabId) return placePair(activeIndex, tabId, id, id);
    // The active page itself: pair it with the tab next to it.
    const other = items[activeIndex - 1] ?? items[activeIndex + 1];
    if (typeof other === "string") placePair(activeIndex, other, id, id);
  };
  const dropOnSide = (id: string, side: "left" | "right") => {
    if (pair) {
      if (pair.includes(id)) {
        if ((pair[0] === id) !== (side === "left")) swap();
        return navigate(pathOf(id), true);
      }
      return side === "left"
        ? placePair(activeIndex, id, pair[1], id)
        : placePair(activeIndex, pair[0], id, id);
    }
    if (!tabId) return navigate(pathOf(id));
    if (id === tabId) return;
    if (side === "left") placePair(activeIndex, id, tabId, id);
    else placePair(activeIndex, tabId, id, id);
  };
  /** A tab dropped onto another tab: the two become a split. */
  const dropOnTab = (target: number, id: string) => {
    const t = items[target];
    if (typeof t !== "string" || t === id) return;
    placePair(target, t, id, id);
  };
  /** Close one side of the active split; the other side keeps the tab. */
  const closeSide = (side: "left" | "right") => {
    if (!pair) return;
    const keep = side === "left" ? pair[1] : pair[0];
    setItems(items.map((t, i) => (i === activeIndex ? keep : t)));
    navigate(pathOf(keep));
  };
  // Each split remembers the side you were last on.
  const lastSide = useRef(new Map<string, string>());
  useEffect(() => {
    if (pair && tabId) lastSide.current.set(pair.join("|"), tabId);
    const p = pageOf(tabId);
    if (tabId === NEW_TAB) document.title = "New tab · KestraVault";
    else if (p)
      document.title = `${iconText(p.icon) ? iconText(p.icon) + " " : ""}${pageTitle(p)} · KestraVault`;
  }, [tabId, pair?.join("|")]);
  const activateTab = (i: number) => {
    const t = items[i];
    if (!t) return;
    const ids = tabIds(t);
    const remembered = lastSide.current.get(ids.join("|"));
    navigate(pathOf(remembered && ids.includes(remembered) ? remembered : ids[0]!));
  };
  const focusPane = (id: string | undefined) => {
    if (id && id !== tabId) navigate(pathOf(id), true);
  };

  // Give custom editor blocks access to pages + navigation.
  useEffect(() => {
    setDirectory({
      pages: ws.tree.byId,
      navigate,
      // The editor puts the page block where the cursor is, so the server doesn't.
      createSubpage: (parentId) => ws.createPage({ parentId, placed: true }),
      createDatabase: (parentId, opts) => ws.createDatabase({ parentId, ...opts }),
      ws,
      user: props.user,
    });
  }, [ws.tree, navigate, ws, props.user]);

  // Links to pages open in this window (openLink.ts).
  useEffect(catchPageLinks, []);

  // Tabs: a page opened normally replaces the focused page in the active tab
  // (one side of a split); "+" opens the blank New tab.
  const prevTabId = useRef<string | undefined>(undefined);
  const nextInNewTab = useRef(false);
  useEffect(() => {
    const prev = prevTabId.current;
    prevTabId.current = tabId;
    const inNew = nextInNewTab.current;
    nextInNewTab.current = false;
    if (!tabId || items.some((t) => tabIds(t).includes(tabId))) return;
    const i = prev && !inNew ? items.findIndex((t) => tabIds(t).includes(prev)) : -1;
    if (i < 0) return setItems([...items, tabId]);
    setItems(
      items.map((t, j) =>
        j !== i
          ? t
          : typeof t === "string"
            ? tabId
            : (t.map((x) => (x === prev ? tabId : x)) as [string, string]),
      ),
    );
  }, [tabId]);
  // Drop tabs whose pages were deleted or became invisible.
  useEffect(() => {
    if (!ws.loaded) return;
    const dead = items
      .flatMap(tabIds)
      .filter((id) => !SCREEN_TABS.includes(id) && !ws.tree.byId.has(id));
    if (dead.length) setItems(dead.reduce(without, items));
  }, [ws.loaded, ws.tree, items]);

  const closeTab = (i: number) => {
    const rest = items.filter((_, j) => j !== i);
    setItems(rest);
    if (i === activeIndex) {
      const next = rest[Math.max(0, i - 1)];
      if (next) navigate(pathOf(tabIds(next)[0]!));
      else navigate("/");
    }
  };

  // New pages start private; move them to Workspace to share.
  const newPage = useCallback(
    async (inNewTab = false) => {
      const created = await ws.createPage({ private: true });
      nextInNewTab.current = inNewTab;
      navigate(`/p/${created.id}`);
    },
    [ws, navigate],
  );
  const newDatabase = async () => {
    const created = await ws.createDatabase({ private: true });
    navigate(`/p/${created.id}`);
  };
  /** "+" opens the blank tab (one at a time: a second click just returns to it). */
  const openNewTab = () => {
    if (!items.flatMap(tabIds).includes(NEW_TAB)) nextInNewTab.current = true;
    navigate(NEW_PATH);
  };

  // A page this list doesn't have yet may have been made a moment ago (the iOS
  // app's New page opens in a web view loaded earlier): ask the server once more
  // before treating it as unknown.
  const [recheckedPage, setRecheckedPage] = useState<string>();
  useEffect(() => {
    if (!ws.loaded || !pageId || page || recheckedPage === pageId) return;
    void ws
      .refresh()
      .catch(() => {})
      .finally(() => setRecheckedPage(pageId));
  }, [ws.loaded, pageId, page, recheckedPage, ws]);

  // A row by its ID: /TASK-42 opens it.
  useEffect(() => {
    if (!namedRow) return;
    let live = true;
    api
      .get<{ page: { id: string } }>(`/api/ids/${namedRow}`)
      .then((r) => live && navigate(`/p/${r.page.id}`, true))
      .catch(() => live && navigate("/", true));
    return () => {
      live = false;
    };
  }, [namedRow, navigate]);

  // Home → first page; unknown page → home once the tree has loaded.
  // On a phone, home is its own screen (the page list).
  useEffect(() => {
    if (!ws.loaded || (pageId && page) || onTasks || onSkills || onRoutines || onNew || namedRow) return;
    if (pageId && recheckedPage !== pageId) return;
    if (mobile) {
      if (pageId) navigate("/", true);
      return;
    }
    const first = ws.tree.workspace[0]?.page ?? ws.tree.private[0]?.page;
    if (first) navigate(`/p/${first.id}`, true);
  }, [pageId, page, onTasks, onSkills, onRoutines, onNew, namedRow, ws.loaded, ws.tree, navigate, mobile, recheckedPage]);

  /** Move pages to Trash; if the open page went with them, step out to the nearest survivor. */
  const trashPages = useCallback(
    async (ids: string[]) => {
      if (!ids.length) return;
      const gone = new Set(ids);
      let leaveTo: string | undefined;
      for (
        let p = pageId ? ws.tree.byId.get(pageId) : undefined;
        p;
        p = ws.tree.byId.get(p.parentId ?? "")
      )
        if (gone.has(p.id)) leaveTo = p.parentId ? `/p/${p.parentId}` : "/";
      // The parent itself may be trashed too; walk up until one isn't.
      while (leaveTo && leaveTo !== "/" && gone.has(leaveTo.slice(3))) {
        const parent = ws.tree.byId.get(leaveTo.slice(3))?.parentId;
        leaveTo = parent ? `/p/${parent}` : "/";
      }
      await ws.trashPages(ids);
      if (leaveTo) navigate(leaveTo, true);
    },
    [ws, pageId, navigate],
  );

  // Global shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      // ⌘⌫ trashes the open page, unless you're typing (where it deletes to the line start).
      if ((e.key === "Backspace" || e.key === "Delete") && !e.altKey && !e.shiftKey) {
        if (isTyping(e.target) || !page) return;
        e.preventDefault();
        void trashPages([page.id]);
        return;
      }
      if (e.key === "k" || e.key === "p") {
        e.preventDefault();
        setSearch(true);
      } else if (e.key === "j") {
        e.preventDefault();
        setRightPanel((p) => (p === "chat" ? null : "chat"));
        // Closing it from its message box puts the cursor back in the page.
        if (e.target instanceof Element && e.target.closest(".right-panel.chat")) editor?.focus();
      } else if (e.key === "\\") {
        e.preventDefault();
        setSidebarOpen(!sidebarOpen);
      } else if (e.key === "n" && e.altKey) {
        e.preventDefault();
        void newPage();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [sidebarOpen, setSidebarOpen, newPage, page, trashPages, editor]);

  // Phone: the home screen and an open page are separate views.
  const mobileHome = mobile && !page && !onTasks && !onSkills && !onRoutines;
  const goBack = () => goBackAnimated(navigate);
  // The native app draws its own home screen; a web view it loads ahead of time stays blank.
  const sidebarShown = mobile ? mobileHome && !inNativeShell() : sidebarOpen;
  useEffect(() => {
    if (mobileHome) document.title = "KestraVault";
  }, [mobileHome]);

  const newTab = (
    <NewTab
      onNewPage={() => void newPage()}
      onNewDatabase={() => void newDatabase()}
      onMyTasks={() => navigate(TASKS_PATH)}
      onSearch={() => setSearch(true)}
    />
  );

  const recent = useMemo(
    () => [...ws.pages].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8),
    [ws.pages],
  );

  const csv = useCsvDialog();
  return (
    <div className={`app${mobile ? " is-mobile" : ""}${inNativeShell() ? " in-native-shell" : ""}`}>
      {sidebarShown && (
        <Sidebar
          ws={ws}
          user={props.user}
          workspaceName={props.workspaceName}
          currentId={pageId}
          onTasks={onTasks}
          onSkills={onSkills}
          onRoutines={onRoutines}
          onNavigate={navigate}
          onSplit={openInSplit}
          onTrashPages={trashPages}
          onSearch={() => setSearch(true)}
          onNewPage={() => void newPage()}
          onOpenChat={(id) => {
            setChatToOpen((c) => ({ id, n: c.n + 1 }));
            setRightPanel("chat");
          }}
          onOpenComments={(id, commentId) => {
            navigate(`/p/${id}`);
            goToComment(id, commentId);
          }}
          onSettings={(tab) => setSettings(tab ?? "general")}
          onTrash={() => setTrash(true)}
          onArchive={() => setArchive(true)}
          onWhatsNew={openWhatsNew}
          whatsNewUnseen={seenRelease !== LATEST_RELEASE}
          onLogout={props.onLogout}
          onCollapse={() => setSidebarOpen(false)}
          theme={theme}
          onTheme={setTheme}
          mobile={mobile}
        />
      )}
      <main className="main" hidden={mobileHome}>
        {!mobile && (
          <TabBar
            ws={ws}
            items={items}
            activeIndex={activeIndex}
            focusId={tabId}
            sidebarOpen={sidebarOpen}
            onOpenSidebar={() => setSidebarOpen(true)}
            onSelect={(id) => navigate(pathOf(id))}
            onActivate={activateTab}
            onClose={closeTab}
            onSplit={openInSplit}
            onDropOnTab={dropOnTab}
            onSwap={swap}
            onSeparate={separate}
            onNew={openNewTab}
          />
        )}
        <div
          className={`panes${pair ? " is-split" : ""}`}
          ref={panesRef}
          onDragOverCapture={(e) => {
            if (!e.dataTransfer.types.includes(PAGE_DRAG)) return;
            // A database takes the page as a row instead of opening it beside.
            if ((e.target as Element).closest?.("[data-page-drop]")) return setDropSide(null);
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = "move";
            const r = e.currentTarget.getBoundingClientRect();
            const edge = pair ? splitRatio : 0.5;
            setDropSide((e.clientX - r.left) / r.width < edge ? "left" : "right");
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropSide(null);
          }}
          onDropCapture={(e) => {
            const id = e.dataTransfer.getData(PAGE_DRAG);
            if (!id || (e.target as Element).closest?.("[data-page-drop]")) return;
            e.preventDefault();
            e.stopPropagation();
            const side = dropSide;
            setDropSide(null);
            if (side) dropOnSide(id, side);
          }}
        >
          {pair ? (
            <>
              {(["left", "right"] as const).map((side) => {
                const id = side === "left" ? pair[0] : pair[1];
                const p = pageOf(id);
                return (
                  <div
                    key={side}
                    className={`pane is-${side}${focusSide === side ? " is-focused" : ""}`}
                    style={side === "left" ? { flexBasis: `${splitRatio * 100}%` } : undefined}
                    onPointerDownCapture={() => focusPane(id)}
                  >
                    {side === "right" && (
                      <div
                        className="split-divider"
                        title="Drag to resize · double-click to even out"
                        onDoubleClick={() => setSplitRatio(0.5)}
                        onPointerDown={(e) => {
                          e.preventDefault();
                          const r = panesRef.current!.getBoundingClientRect();
                          const move = (ev: PointerEvent) =>
                            setSplitRatio(
                              Math.min(0.8, Math.max(0.2, (ev.clientX - r.left) / r.width)),
                            );
                          const up = () => {
                            removeEventListener("pointermove", move);
                            removeEventListener("pointerup", up);
                            document.body.classList.remove("is-resizing");
                          };
                          document.body.classList.add("is-resizing");
                          addEventListener("pointermove", move);
                          addEventListener("pointerup", up);
                        }}
                      />
                    )}
                    <div className="pane-tools">
                      <button className="icon-btn" title="Swap sides" onClick={() => swap()}>
                        <ArrowLeftRight size={14} />
                      </button>
                      <button
                        className="icon-btn"
                        title="Separate into two tabs"
                        onClick={() => separate()}
                      >
                        <Columns2 size={14} />
                      </button>
                      <button
                        className="icon-btn"
                        title="Close this side"
                        onClick={() => closeSide(side)}
                      >
                        <X size={14} />
                      </button>
                    </div>
                    {id === TASKS_TAB ? (
                      <MyTasks ws={ws} onNavigate={navigate} />
                    ) : id === SKILLS_TAB ? (
                      <SkillsView ws={ws} onNavigate={navigate} />
                    ) : id === ROUTINES_TAB ? (
                      <RoutinesView />
                    ) : id === NEW_TAB ? (
                      newTab
                    ) : p ? (
                      <PageView
                        key={p.id}
                        page={p}
                        ws={ws}
                        user={props.user}
                        model={model}
                        theme={effectiveTheme}
                        onNavigate={navigate}
                        rightPanel={focusSide === side ? rightPanel : null}
                        onRightPanel={setRightPanel}
                        onEditor={side === "left" ? setLeftEditor : setRightEditor}
                      />
                    ) : null}
                  </div>
                );
              })}
            </>
          ) : (
            <div className="pane is-focused">
              {onTasks ? (
                <MyTasks ws={ws} onNavigate={navigate} onBack={mobile ? goBack : undefined} />
              ) : onSkills ? (
                <SkillsView ws={ws} onNavigate={navigate} onBack={mobile ? goBack : undefined} />
              ) : onRoutines ? (
                <RoutinesView onBack={mobile ? goBack : undefined} />
              ) : onNew ? (
                newTab
              ) : page ? (
                <PageView
                  key={page.id}
                  page={page}
                  ws={ws}
                  user={props.user}
                  model={model}
                  theme={effectiveTheme}
                  onNavigate={navigate}
                  rightPanel={rightPanel}
                  onRightPanel={setRightPanel}
                  onEditor={setLeftEditor}
                  onBack={mobile ? goBack : undefined}
                />
              ) : (
                <div className="empty-state">
                  {ws.loaded ? (
                    <>
                      <p>Nothing here yet.</p>
                      <button className="btn btn-primary" onClick={() => void newPage()}>
                        Create a page
                      </button>
                    </>
                  ) : null}
                </div>
              )}
            </div>
          )}
          {/* Kestra AI stays at the far right, whichever pane is focused. */}
          {rightPanel !== "chat" && (page || pair || onSkills || onRoutines) && (
            <button className="ai-fab" title="Kestra AI (⌘J)" onClick={() => setRightPanel("chat")}>
              <AiAvatar size={36} />
            </button>
          )}
          {dropSide && (
            <div
              className={`drop-zone is-${dropSide}`}
              style={{
                width: `${(dropSide === "left" ? (pair ? splitRatio : 0.5) : pair ? 1 - splitRatio : 0.5) * 100}%`,
              }}
            >
              <span className="drop-zone-label">
                <Columns2 size={15} /> Open on the {dropSide}
              </span>
            </div>
          )}
        </div>
      </main>
      {peekPage && !mobile && (
        <aside
          className="peek"
          aria-label="Side peek"
          ref={peekRef}
          style={(peekDrag ?? peekWidth) ? { width: clampPeekWidth((peekDrag ?? peekWidth)!) } : undefined}
        >
          <div
            className="peek-resize"
            title="Drag to resize · double-click to reset"
            onDoubleClick={() => setPeekWidth(null)}
            onPointerDown={(e) => {
              e.preventDefault();
              let w = peekRef.current!.offsetWidth;
              const move = (ev: PointerEvent) => {
                w = clampPeekWidth(innerWidth - ev.clientX);
                setPeekDrag(w);
              };
              const up = () => {
                removeEventListener("pointermove", move);
                removeEventListener("pointerup", up);
                document.body.classList.remove("is-resizing");
                setPeekWidth(w);
                setPeekDrag(null);
              };
              document.body.classList.add("is-resizing");
              addEventListener("pointermove", move);
              addEventListener("pointerup", up);
            }}
          />
          <div className="peek-bar">
            <button className="icon-btn" title="Close (Esc)" onClick={() => setPeekId(null)}>
              <ChevronsRight size={16} />
            </button>
            <button className="icon-btn" title="Open as full page" onClick={() => navigate(`/p/${peekPage.id}`)}>
              <Maximize2 size={14} />
            </button>
          </div>
          <PageView
            key={peekPage.id}
            page={peekPage}
            ws={ws}
            user={props.user}
            model={model}
            theme={effectiveTheme}
            onNavigate={navigate}
            rightPanel={null}
            onRightPanel={() => navigate(`/p/${peekPage.id}`)}
            onEditor={() => {}}
            peek
          />
        </aside>
      )}
      {rightPanel === "chat" && (
        <ChatPanel
          // A new key opens a fresh chat; handing over the question mustn't remount it mid-send.
          key={chatToOpen.n}
          initialChatId={chatToOpen.id ?? undefined}
          page={page}
          editor={editor}
          model={model}
          models={models}
          onModel={setModel}
          sheet={mobile}
          onClose={() => setRightPanel(null)}
          onNavigate={navigate}
          initialQuestion={pendingQuestion ?? undefined}
          onInitialQuestionUsed={() => setPendingQuestion(null)}
        />
      )}
      {chatScreen && (
        <ChatPanel
          key={props.path}
          initialChatId={chatScreen.id ?? undefined}
          initialQuestion={chatScreen.question ?? undefined}
          editor={null}
          model={model}
          models={models}
          onModel={setModel}
          sheet
          screen
          onClose={closeNativeScreen}
          onNavigate={navigate}
        />
      )}
      {rightPanel === "comments" && page && (
        <Discussions key={page.id} page={page} ws={ws} user={props.user} model={model} onNavigate={navigate} onClose={() => setRightPanel(null)} />
      )}
      {search && (
        <SearchModal
          recent={recent}
          onClose={() => setSearch(false)}
          onOpen={(id) => {
            setSearch(false);
            navigate(`/p/${id}`);
          }}
          onAskAi={(q) => {
            setSearch(false);
            setPendingQuestion(q);
            setChatToOpen((c) => ({ id: null, n: c.n + 1 }));
            setRightPanel("chat");
          }}
        />
      )}
      {routineForm && <RoutineForm id={routineForm.id} models={models} onClose={closeRoutineForm} />}
      <PagePreview theme={effectiveTheme} />
      <Suspense fallback={null}>
        <ButtonSetupHost theme={effectiveTheme} />
        <AutomationSetupHost theme={effectiveTheme} />
      </Suspense>
      <OfflinePill />
      {offlineToast ? (
        <OfflineFailedToast />
      ) : ws.lastTrashed ? (
        <TrashedToast ws={ws} />
      ) : reminder.due ? (
        <ReminderToast
          item={reminder.due}
          onOpen={() => {
            openReminder(reminder.due!, navigate);
            reminder.dismiss();
          }}
          onDismiss={reminder.dismiss}
        />
      ) : aiDone ? (
        <AiDoneToast
          done={aiDone}
          onOpen={() => {
            setChatToOpen((c) => ({ id: aiDone.threadId, n: c.n + 1 }));
            setRightPanel("chat");
            setAiDone(null);
          }}
          onDismiss={() => setAiDone(null)}
        />
      ) : updateReady && updateReady !== updateDismissed ? (
        <UpdateReadyToast onRestart={() => location.reload()} onDismiss={() => setUpdateDismissed(updateReady)} />
      ) : (
        seenRelease !== LATEST_RELEASE &&
        !whatsNew &&
        // The native app has What's new in its account menu; a toast on every page screen would be noise.
        !inNativeShell() && (
          <UpdatedToast onOpen={() => openWhatsNew()} onDismiss={() => setSeenRelease(LATEST_RELEASE)} />
        )
      )}
      {whatsNew && <WhatsNewModal focus={whatsNew} onClose={closePanel(() => setWhatsNew(null))} />}
      {panel === "import" && <ImportScreen ws={ws} onOpen={(id) => navigate(`/p/${id}`)} />}
      <Suspense fallback={null}>
        {settings && (
          <SettingsModal
            initialTab={settings}
            user={props.user}
            ws={ws}
            workspaceName={props.workspaceName}
            onWorkspaceName={props.onWorkspaceName}
            theme={theme}
            onTheme={setTheme}
            model={model}
            models={models}
            onModel={setModel}
            onModels={setModels}
            onClose={closePanel(() => setSettings(null))}
          />
        )}
        {archive && <ArchiveModal ws={ws} onClose={closePanel(() => setArchive(false))} onOpen={(id) => navigate(`/p/${id}`)} />}
        {csv?.kind === "import" && <CsvImport key={csv.n} request={csv} ws={ws} onNavigate={navigate} onClose={closeCsvDialog} />}
        {csv?.kind === "export" && <CsvExport key={csv.n} databaseId={csv.databaseId} linkId={csv.linkId} ws={ws} onClose={closeCsvDialog} />}
        {trash && (
          <TrashModal
            onClose={closePanel(() => setTrash(false))}
            onOpen={(id) => navigate(`/p/${id}`)}
            onChanged={() => void ws.refresh()}
          />
        )}
      </Suspense>
    </div>
  );
}

/** "Trip · Call the hotel", when a reminder goes off. It stays until it's opened or dismissed. */
function ReminderToast(props: { item: InboxItem; onOpen: () => void; onDismiss: () => void }) {
  const { item } = props;
  return (
    <div className="toast toast-reminder" role="alert">
      <AlarmClock size={16} strokeWidth={1.9} />
      <span className="toast-reminder-text">
        <b>{item.pageTitle || "Untitled"}</b>
        {item.quote && ` · ${item.quote}`}
      </span>
      <button className="toast-action" onClick={props.onOpen}>
        Open
      </button>
      <button className="toast-close" title="Dismiss" onClick={props.onDismiss}>
        <X size={14} />
      </button>
    </div>
  );
}

/** "Kestra AI finished · Edited 2 pages · Review", when a reply ends while its chat is closed. */
function AiDoneToast(props: { done: ReplyDone; onOpen: () => void; onDismiss: () => void }) {
  const { done, onDismiss } = props;
  useEffect(() => {
    // Changes wait for review, so that toast stays until dismissed; a plain answer goes after a while.
    if (done.changes?.review === "pending") return;
    const t = setTimeout(onDismiss, 10_000);
    return () => clearTimeout(t);
  }, [done, onDismiss]);
  const text = done.title
    ? done.status === "error"
      ? `${done.title} couldn't finish`
      : done.changes
        ? `${done.title} is ready · ${changesSummary(done.changes)}`
        : `${done.title} is ready`
    : done.status === "error"
      ? "Kestra AI ran into an error"
      : done.status === "stopped"
        ? "Kestra AI stopped"
        : done.changes
          ? `Kestra AI finished · ${changesSummary(done.changes)}`
          : "Kestra AI finished answering";
  return (
    <div className="toast" role="status">
      <span>{text}</span>
      <button className="toast-action" onClick={props.onOpen}>
        {done.changes?.review === "pending" ? "Review" : "Open"}
      </button>
      <button className="toast-close" title="Dismiss" onClick={onDismiss}>
        <X size={14} />
      </button>
    </div>
  );
}

/** "Moved to Trash · Undo", for a few seconds after any move to Trash. */
function TrashedToast(props: { ws: ReturnType<typeof useWorkspace> }) {
  const { ws } = props;
  const last = ws.lastTrashed!;
  useEffect(() => {
    const t = setTimeout(ws.dismissTrashed, 6000);
    return () => clearTimeout(t);
  }, [last, ws.dismissTrashed]);
  const n = last.ids.length;
  return (
    <div className="toast" role="status">
      <span>{n === 1 ? "Moved to Trash" : `Moved ${n} pages to Trash`}</span>
      <button className="toast-action" onClick={() => void ws.restorePages(last.ids)}>
        Undo
      </button>
      <button className="toast-close" title="Dismiss" onClick={ws.dismissTrashed}>
        <X size={14} />
      </button>
    </div>
  );
}

/** The side peek keeps at least 420px and leaves at least 240px of the page beside it. */
function clampPeekWidth(w: number): number {
  return Math.round(Math.max(420, Math.min(w, innerWidth - 240)));
}

function Discussions(props: { page: Page; ws: Workspace; user: User; model: AiModel; onNavigate: (path: string) => void; onClose: () => void }) {
  const cx = useCommentsContext(props.page, props.ws, props.user, props.model, props.onNavigate);
  return <CommentsPanel cx={cx} onClose={props.onClose} />;
}
