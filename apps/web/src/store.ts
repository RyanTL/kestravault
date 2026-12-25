import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { api, uuid, type Page, type User } from "./api";
import { DESKTOP_RESUME, OFFLINE_FLUSHED, RECONNECT_KICK, reportLiveChannel } from "./offline/net";
import { refreshSynced } from "./synced";
import { ROUTINES_CHANGED } from "./routines";
import { REMINDER_DUE } from "./reminders";

// ── Routing ──────────────────────────────────────────────────────────────────
// Routes: /p/<pageId>, /tasks (My Tasks), /skills (Skills), /routines (Routines), /invite/<token>, and / (home → first
// page; on a phone, the home screen with the page list).

export function usePath(): [string, (to: string, replace?: boolean) => void] {
  const [path, setPath] = useState(() => openViewParam(location.pathname + location.search));
  useEffect(() => {
    // Back from the app's own back button slides; the iOS swipe-back gesture
    // already animated, so it doesn't slide again.
    const onPop = () => withTransition(() => setPath(location.pathname), takeDirection() ?? "none");
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);
  const navigate = useCallback((to: string, replace = false) => {
    // A link to a block (/p/<page>#<block>, jump.ts): PageView reads the # when the page opens, or here when it's already open.
    const [path, block] = to.split("#") as [string, string?];
    if (path === location.pathname) {
      if (block) {
        history.replaceState(history.state, "", to);
        dispatchEvent(new HashChangeEvent("hashchange"));
      }
      return;
    }
    // Each entry records how deep into the app it is, so "Back" knows whether
    // there's an in-app page behind it (see `canGoBack`).
    if (replace) history.replaceState(history.state, "", to);
    else history.pushState({ kvDepth: historyDepth() + 1 }, "", to);
    withTransition(() => setPath(path), takeDirection() ?? (replace ? "none" : "forward"));
  }, []);
  return [path, navigate];
}

// ── Screen transitions (phone) ──
// Opening a page slides it in from the right and going back slides it away,
// like a navigation stack on iOS: a view transition between the two screens.
type Direction = "forward" | "back" | "none";
let nextDirection: Direction | null = null;
const takeDirection = () => {
  const d = nextDirection;
  nextDirection = null;
  return d;
};

/** The next navigation (or popstate) animates as `dir`. */
export const setNextDirection = (dir: Direction) => {
  nextDirection = dir;
};

function withTransition(update: () => void, dir: Direction) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };
  if (
    dir === "none" ||
    !doc.startViewTransition ||
    !matchMedia(MOBILE_QUERY).matches ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    return update();
  const root = document.documentElement;
  root.dataset.nav = dir;
  doc
    .startViewTransition(() => flushSync(update))
    .finished.finally(() => {
      if (root.dataset.nav === dir) delete root.dataset.nav;
    });
}

/** Back one screen, sliding: the previous in-app page, or home. */
export function goBackAnimated(navigate: (to: string) => void) {
  setNextDirection("back");
  if (canGoBack()) history.back();
  else navigate("/");
}

const historyDepth = (): number => (history.state as { kvDepth?: number } | null)?.kvDepth ?? 0;
/** True when the previous history entry is still inside the app. */
export const canGoBack = (): boolean => historyDepth() > 0;

const MOBILE_QUERY = "(max-width: 640px)";
/** Phone-sized screen: the home screen and pages become separate views. */
export function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(() => matchMedia(MOBILE_QUERY).matches);
  useEffect(() => {
    const mq = matchMedia(MOBILE_QUERY);
    const onChange = () => setMobile(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return mobile;
}

/** Focus is somewhere text goes: inputs, the editor, a database cell. */
export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el?.closest?.(
    "input, textarea, select, [contenteditable]:not([contenteditable='false'])",
  );
}

export const pageIdFromPath = (path: string): string | undefined =>
  /^\/p\/([\w-]+)/.exec(path)?.[1];

/**
 * `/p/<database>?v=<view>` opens the database on that view (links
) * do (the iOS app's sidebar opens views this way): it picks the view and
 * answers the path without `?v=`. Any other path comes back as it is.
 */
export function openViewParam(path: string): string {
  const m = /^(\/p\/([\w-]+)[^?]*)\?(.*)$/.exec(path);
  const view = m && new URLSearchParams(m[3]).get("v");
  if (!m || !view) return path;
  setLocalPref(`kv-dbview-${m[2]}`, view);
  return m[1]!;
}

// ── Workspace data ───────────────────────────────────────────────────────────

export interface TreeNode {
  page: Page;
  children: TreeNode[];
}

/** The sidebar tree of live pages; `byId` also knows archived ones, so they still open by link. */
export function buildTree(
  pages: Page[],
  archived: Page[] = [],
): {
  workspace: TreeNode[];
  private: TreeNode[];
  byId: Map<string, Page>;
} {
  const byId = new Map([...archived, ...pages].map((p) => [p.id, p]));
  const nodes = new Map(pages.map((p) => [p.id, { page: p, children: [] as TreeNode[] }]));
  const roots: TreeNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.page.parentId ? nodes.get(node.page.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const sort = (list: TreeNode[]) => {
    list.sort((a, b) => a.page.position - b.page.position || a.page.createdAt - b.page.createdAt);
    list.forEach((n) => sort(n.children));
  };
  sort(roots);
  return {
    workspace: roots.filter((n) => !n.page.private),
    private: roots.filter((n) => n.page.private),
    byId,
  };
}

export interface Workspace {
  loaded: boolean;
  /** Every live page; archived ones are in `archived`, not here. */
  pages: Page[];
  archived: Page[];
  favorites: string[];
  members: User[];
  tree: ReturnType<typeof buildTree>;
  refresh: () => Promise<void>;
  /** Changes to comments on a page bump this counter so panels refetch. */
  commentsVersion: Record<string, number>;
  /** Same for a database's schema, views and row values. */
  dbVersion: Record<string, number>;
  /** Bumps when any page's history (the Inbox's "All updates") changes. */
  activityVersion: number;
  /** Per page, bumps when its history changes (the page header's Edited button). */
  pageActivityVersion: Record<string, number>;
  /** Bumped per page when it gains or loses a backlink. */
  backlinksVersion: Record<string, number>;
  createPage: (opts?: {
    parentId?: string | null;
    private?: boolean;
    title?: string;
    markdown?: string;
    icon?: string;
    /**
     * The caller puts the page block in the parent's body itself. Otherwise a
     * page made inside another gets one at the end of it.
     */
    placed?: boolean;
  }) => Promise<Page>;
  createDatabase: (opts?: {
    parentId?: string | null;
    private?: boolean;
    title?: string;
    tasks?: boolean;
    /** Start as a form (/form). */
    form?: boolean;
  }) => Promise<Page>;
  updatePage: (
    id: string,
    patch: Partial<Pick<Page, "title" | "titleMd" | "icon" | "parentId" | "position" | "private" | "aiLocked" | "locked" | "cover" | "description" | "skill" | "font" | "smallText" | "fullWidth">>,
    /** `placed`: a move whose page block the caller already put in the new parent. */
    opts?: { placed?: boolean },
  ) => Promise<void>;
  trashPage: (id: string) => Promise<void>;
  /** Move several pages to Trash at once (sub-pages go with their parent). */
  trashPages: (ids: string[]) => Promise<void>;
  /** `placed`: the caller put the pages' blocks back in their parents itself (undo in the editor). */
  restorePages: (ids: string[], opts?: { placed?: boolean }) => Promise<void>;
  /** Archive pages (with their sub-pages): out of the sidebar and hidden from AI. */
  archivePages: (ids: string[]) => Promise<void>;
  unarchivePage: (id: string) => Promise<void>;
  /** The most recent move to Trash, for the "Undo" toast. */
  lastTrashed: { ids: string[]; at: number } | null;
  dismissTrashed: () => void;
  /** `placed`: the caller puts the copy's page block in the parent's body itself. `empty`: a database without its rows. */
  duplicatePage: (id: string, opts?: { placed?: boolean; empty?: boolean }) => Promise<Page | undefined>;
  toggleFavorite: (id: string) => Promise<void>;
}

export function useWorkspace(): Workspace {
  const [pages, setPages] = useState<Page[]>([]);
  const [archived, setArchived] = useState<Page[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [members, setMembers] = useState<User[]>([]);
  const [commentsVersion, setCommentsVersion] = useState<Record<string, number>>({});
  const [dbVersion, setDbVersion] = useState<Record<string, number>>({});
  const [activityVersion, setActivityVersion] = useState(0);
  const [pageActivityVersion, setPageActivityVersion] = useState<Record<string, number>>({});
  const [backlinksVersion, setBacklinksVersion] = useState<Record<string, number>>({});
  const [lastTrashed, setLastTrashed] = useState<Workspace["lastTrashed"]>(null);

  const refresh = useCallback(async () => {
    const data = await api.get<{ pages: Page[]; archived?: Page[]; favorites: string[] }>("/api/pages");
    setPages(data.pages);
    setArchived(data.archived ?? []);
    setFavorites(data.favorites);
    setLoaded(true);
  }, []);
  const refreshMembers = useCallback(async () => {
    const data = await api.get<{ members: User[] }>("/api/members");
    setMembers(data.members);
  }, []);

  useEffect(() => {
    void refresh().catch(() => {});
    void refreshMembers().catch(() => {});
    // Live metadata channel: the server nudges, we refetch.
    // The server sends a `ping` every 25s; if nothing arrives for 45s (half-open
    // TCP socket after sleep/wake or a Tailscale drop), force-close and reconnect.
    const SSE_STALE_MS = 45_000;
    let es: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let retryMs = 3_000;
    let lastAlive = Date.now();
    let everConnected = false;
    let disposed = false;

    const scheduleConnect = () => {
      if (disposed || retry) return;
      const delay = retryMs;
      retryMs = Math.min(retryMs * 2, 15_000);
      retry = setTimeout(() => {
        retry = undefined;
        connect();
      }, delay);
    };

    const connect = () => {
      if (disposed) return;
      if (retry) {
        clearTimeout(retry);
        retry = undefined;
      }
      es?.close();
      lastAlive = Date.now();
      es = new EventSource("/api/events");
      es.addEventListener("ping", () => {
        lastAlive = Date.now();
      });
      es.addEventListener("change", (ev) => {
        lastAlive = Date.now();
        const events = JSON.parse((ev as MessageEvent).data) as { type: string; pageId?: string }[];
        if (events.some((e) => e.type === "pages")) void refresh().catch(() => {});
        if (events.some((e) => e.type === "members")) void refreshMembers().catch(() => {});
        if (events.some((e) => e.type === "synced" || e.type === "pages")) refreshSynced();
        const bump = (type: string, set: typeof setCommentsVersion) => {
          const touched = events.filter((e) => e.type === type && e.pageId).map((e) => e.pageId!);
          if (touched.length)
            set((v) => {
              const next = { ...v };
              for (const id of touched) next[id] = (next[id] ?? 0) + 1;
              return next;
            });
        };
        bump("comments", setCommentsVersion);
        bump("database", setDbVersion);
        bump("activity", setPageActivityVersion);
        bump("backlinks", setBacklinksVersion);
        if (events.some((e) => e.type === "activity")) setActivityVersion((v) => v + 1);
        if (events.some((e) => e.type === "routines")) dispatchEvent(new Event(ROUTINES_CHANGED));
        if (events.some((e) => e.type === "reminder")) dispatchEvent(new Event(REMINDER_DUE));
      });
      es.onerror = () => {
        es?.close();
        es = undefined;
        reportLiveChannel("reconnecting");
        scheduleConnect();
      };
      es.addEventListener("ready", () => {
        lastAlive = Date.now();
        retryMs = 3_000;
        const wasReconnecting = everConnected;
        everConnected = true;
        reportLiveChannel("connected");
        void refresh().catch(() => {});
        if (wasReconnecting) dispatchEvent(new Event(OFFLINE_FLUSHED));
      });
    };
    connect();

    // Detect half-open SSE sockets that never fire `onerror` after sleep/wake.
    const watchdog = setInterval(() => {
      if (disposed || !es) return;
      if (Date.now() - lastAlive > SSE_STALE_MS) {
        es.close();
        es = undefined;
        reportLiveChannel("reconnecting");
        connect();
      }
    }, 10_000);

    // Kick an immediate reconnect when the network/desktop resumes or the user clicks retry.
    const onKick = () => {
      if (disposed) return;
      retryMs = 3_000;
      if (!es || es.readyState === EventSource.CLOSED || Date.now() - lastAlive > 25_000) {
        connect();
      }
    };
    // Writes made offline just reached the server (or it's back): catch up.
    const onFlushed = () => void refresh().catch(() => {});
    addEventListener(OFFLINE_FLUSHED, onFlushed);
    addEventListener(RECONNECT_KICK, onKick);
    addEventListener(DESKTOP_RESUME, onKick);
    return () => {
      disposed = true;
      es?.close();
      if (retry) clearTimeout(retry);
      clearInterval(watchdog);
      removeEventListener(OFFLINE_FLUSHED, onFlushed);
      removeEventListener(RECONNECT_KICK, onKick);
      removeEventListener(DESKTOP_RESUME, onKick);
    };
  }, [refresh, refreshMembers]);

  const tree = useMemo(() => buildTree(pages, archived), [pages, archived]);

  // Optimistic local patch + server write (applies transactions locally first).
  const pagesRef = useRef(pages);
  pagesRef.current = pages;

  // The id is chosen here, so a page made offline can be opened and edited before the server has it.
  const createPage: Workspace["createPage"] = useCallback(async (opts = {}) => {
    const { page } = await api.post<{ page: Page }>("/api/pages", { id: uuid(), ...opts });
    setPages((ps) => (ps.some((p) => p.id === page.id) ? ps : [...ps, page]));
    return page;
  }, []);

  const createDatabase: Workspace["createDatabase"] = useCallback(async (opts = {}) => {
    const { page } = await api.post<{ page: Page }>("/api/databases", opts);
    setPages((ps) => [...ps, page]);
    return page;
  }, []);

  const updatePage: Workspace["updatePage"] = useCallback(
    async (id, patch, opts) => {
      setPages((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch } : p)));
      let failed = false;
      try {
        await api.patch(`/api/pages/${id}`, opts?.placed ? { ...patch, placed: true } : patch);
      } catch (err) {
        failed = true; // undo the optimistic patch
        throw err;
      } finally {
        if (failed || patch.parentId !== undefined || patch.private !== undefined) void refresh();
      }
    },
    [refresh],
  );

  const trashPages = useCallback(
    async (ids: string[]) => {
      // Skip pages whose ancestor is also going: the server trashes whole subtrees.
      const byId = new Map(pagesRef.current.map((p) => [p.id, p]));
      const chosen = new Set(ids);
      const roots = ids.filter((id) => {
        for (let p = byId.get(byId.get(id)?.parentId ?? ""); p; p = byId.get(p.parentId ?? ""))
          if (chosen.has(p.id)) return false;
        return true;
      });
      try {
        await Promise.all(roots.map((id) => api.del(`/api/pages/${id}`)));
      } finally {
        await refresh();
      }
      setLastTrashed({ ids: roots, at: Date.now() });
    },
    [refresh],
  );
  const trashPage = useCallback((id: string) => trashPages([id]), [trashPages]);

  const restorePages = useCallback(
    async (ids: string[], opts?: { placed?: boolean }) => {
      setLastTrashed(null);
      try {
        await Promise.all(ids.map((id) => api.post(`/api/pages/${id}/restore`, opts?.placed ? { placed: true } : {})));
      } finally {
        await refresh();
      }
    },
    [refresh],
  );
  const dismissTrashed = useCallback(() => setLastTrashed(null), []);

  const archivePages = useCallback(
    async (ids: string[]) => {
      try {
        await Promise.all(ids.map((id) => api.post(`/api/pages/${id}/archive`)));
      } finally {
        await refresh();
      }
    },
    [refresh],
  );
  const unarchivePage = useCallback(
    async (id: string) => {
      try {
        await api.post(`/api/pages/${id}/unarchive`);
      } finally {
        await refresh();
      }
    },
    [refresh],
  );

  const duplicatePage = useCallback(
    async (id: string, opts: { placed?: boolean; empty?: boolean } = {}) => {
      const res = await api.post<{ page?: Page }>(`/api/pages/${id}/duplicate`, opts);
      await refresh();
      return res.page;
    },
    [refresh],
  );

  const toggleFavorite = useCallback(
    async (id: string) => {
      const on = favorites.includes(id);
      setFavorites((f) => (on ? f.filter((x) => x !== id) : [...f, id]));
      try {
        if (on) await api.del(`/api/favorites/${id}`);
        else await api.put(`/api/favorites/${id}`);
      } catch (err) {
        void refresh();
        throw err;
      }
    },
    [favorites, refresh],
  );

  // One stable object per change, so effects and memoized children that take
  // `ws` don't rerun on every render of the app.
  return useMemo(
    () => ({
      loaded,
      pages,
      archived,
      favorites,
      members,
      tree,
      refresh,
      commentsVersion,
      dbVersion,
      activityVersion,
      pageActivityVersion,
      backlinksVersion,
      createPage,
      createDatabase,
      updatePage,
      trashPage,
      trashPages,
      restorePages,
      archivePages,
      unarchivePage,
      lastTrashed,
      dismissTrashed,
      duplicatePage,
      toggleFavorite,
    }),
    [
      loaded,
      pages,
      archived,
      favorites,
      members,
      tree,
      refresh,
      commentsVersion,
      dbVersion,
      activityVersion,
      pageActivityVersion,
      backlinksVersion,
      createPage,
      createDatabase,
      updatePage,
      trashPage,
      trashPages,
      restorePages,
      archivePages,
      unarchivePage,
      lastTrashed,
      dismissTrashed,
      duplicatePage,
      toggleFavorite,
    ],
  );
}

// ── Preferences (per browser) ────────────────────────────────────────────────

// Every hook on the same key hears a change, so the sidebar's view list and
// the database it opens agree on which view is showing.
const PREF_CHANGED = "kv-pref-changed";
const prefMemory = new Map<string, unknown>();

/** Set a `useLocalPref` value from outside a component; every hook on `key` follows. */
export function setLocalPref<T>(key: string, v: T): void {
  prefMemory.set(key, v);
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage unavailable — keep it in memory */
  }
  dispatchEvent(new CustomEvent(PREF_CHANGED, { detail: { key, value: v } }));
}

export function useLocalPref<T>(key: string, initial: T): [T, (v: T) => void] {
  const read = useCallback((): T => {
    if (prefMemory.has(key)) return prefMemory.get(key) as T;
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
    // `initial` is only the first-run default, so it isn't a dependency.
  }, [key]);
  const [value, setValue] = useState<T>(read);
  useEffect(() => {
    setValue(read());
    const onChange = (e: Event) => {
      const d = (e as CustomEvent<{ key: string; value: T }>).detail;
      if (d.key === key) setValue(d.value);
    };
    addEventListener(PREF_CHANGED, onChange);
    return () => removeEventListener(PREF_CHANGED, onChange);
  }, [key, read]);
  const set = useCallback((v: T) => setLocalPref(key, v), [key]);
  return [value, set];
}

export type Theme = "system" | "light" | "dark";

export function applyTheme(theme: Theme): void {
  const dark =
    theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  try {
    localStorage.setItem("kv-theme", theme);
  } catch {
    /* ignore */
  }
}

/** The path to a page: the pages it's in from the top, then itself. */
export function trailOf(pages: ReadonlyMap<string, Page>, id: string | null | undefined): Page[] {
  const trail: Page[] = [];
  for (let p = id ? pages.get(id) : undefined; p && trail.length < 20; p = p.parentId ? pages.get(p.parentId) : undefined) trail.unshift(p);
  return trail;
}

export const pageTitle = (p: Pick<Page, "title"> | undefined): string => p?.title || "New page";
