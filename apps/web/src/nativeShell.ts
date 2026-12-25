// The native SwiftUI app (apps/ios-native) draws the sidebar,
// page list and navigation itself and shows each page in its own web view.
// It adds "KestraVault-Native" to the user agent. In that app this web view is
// one screen of a native navigation stack: opening another page asks the app
// to push a new screen, and leaving this screen asks the app to pop it.
//
// The app draws each screen's bar (back, title, and for a page Share and •••),
// so the web app's own top bar is hidden; the bar's ••• calls kvAction.
//
// Screens are a page (/p/<id>, or /p/<id>/comments with its comments open),
// My Tasks (/tasks), Skills (/skills), Routines (/routines), Kestra AI (/chat, /chat/<id>, /chat?q=<question>), or one
// of the panels below (Settings, its Members tab, Trash, Archive, What's new,
// Import), which the web app otherwise opens from its own sidebar.

import { openViewParam, pageIdFromPath } from "./store";

export const inNativeShell = () => navigator.userAgent.includes("KestraVault-Native");

/** Native-only routes: the panel the web view opens, as a whole screen. */
export const NATIVE_PANELS = {
  "/settings": "settings",
  "/settings/members": "members",
  "/trash": "trash",
  "/archive": "archive",
  "/whats-new": "whats-new",
  "/import": "import",
} as const;
export type NativePanel = (typeof NATIVE_PANELS)[keyof typeof NATIVE_PANELS];

export const nativePanel = (path: string): NativePanel | null =>
  inNativeShell() ? (NATIVE_PANELS[path as keyof typeof NATIVE_PANELS] ?? null) : null;

/** Kestra AI as a screen: a saved chat, or a new one (asked `question` straight away). */
export function nativeChat(path: string): { id: string | null; question: string | null } | null {
  if (!inNativeShell()) return null;
  const url = new URL(path, location.href);
  const m = /^\/chat(?:\/([\w-]+))?\/?$/.exec(url.pathname);
  if (!m) return null;
  // `path` has the query when the app switched a warm web view to it; a fresh load has it in the address.
  const question = url.searchParams.get("q") ?? new URLSearchParams(location.search).get("q");
  return { id: m[1] ?? null, question: question?.trim() || null };
}

/** A page opened from the app's Inbox: its comments open with it. */
export const nativeComments = (path: string) => inNativeShell() && /^\/p\/[\w-]+\/comments\/?$/.test(path);

type NativeMessage =
  | { type: "open"; id: string }
  | { type: "close" }
  | { type: "title"; title: string }
  | { type: "status"; status: string }
  // Sent by haptic() in mobile.ts, which the app plays on the Taptic Engine.
  | { type: "haptic"; style: string };

/**
 * What the app's own bar asks of a page's screen. The app draws the page's
 * header (title, Share, •••), so the web app's top bar is hidden there:
 * "menu" opens the page's Actions sheet, "comments" its comments.
 */
export type NativeAction = "menu" | "comments";

interface NativeWindow {
  webkit?: { messageHandlers?: { kv?: { postMessage: (m: NativeMessage) => void } } };
  /** Called by the app to show a screen (a path) in a web view it loaded ahead of time. */
  kvOpen?: (path: string) => void;
  /** Called by the app when a button in its bar is tapped. */
  kvAction?: (action: NativeAction) => void;
}

const tellNative = (m: NativeMessage) => (window as NativeWindow).webkit?.messageHandlers?.kv?.postMessage(m);

/** This web view's screen is done (a panel closed, its page was trashed): back one screen. */
export const closeNativeScreen = () => tellNative({ type: "close" });

let onAction: ((action: NativeAction) => void) | null = null;
/** The open page handles the app's bar buttons (null when it closes). */
export function handleNativeActions(handler: ((action: NativeAction) => void) | null) {
  onAction = handler;
}

/** The page's sync status ("offline" while it's saved only on this device), for the app's bar. */
export const tellNativeStatus = (status: string) => inNativeShell() && tellNative({ type: "status", status });

type Navigate = (to: string, replace?: boolean) => void;

/**
 * `navigate` for the native app: this web view keeps showing its own screen,
 * other pages open as native screens, and going home closes the screen.
 * The blank web view the app loads ahead of time navigates as usual.
 */
export function nativeNavigate(navigate: Navigate): Navigate {
  (window as NativeWindow).kvAction = (action) => onAction?.(action);
  (window as NativeWindow).kvOpen = (path) => {
    navigate(openViewParam(path), true);
    // The title may not change (a panel's screen): say it anyway, so the app knows it's showing.
    setTimeout(sendTitle, 50);
  };
  watchTitle();
  return (to, replace) => {
    const here = location.pathname;
    if (here === "/") return navigate(to, replace);
    const next = pageIdFromPath(to);
    if (next && next !== pageIdFromPath(here)) return tellNative({ type: "open", id: next });
    if (to === "/") return closeNativeScreen();
    navigate(to, replace);
  };
}

/** The app titles its navigation bar after the page (renames included) and shows the screen once it has one. */
let lastTitle = "";
/** A screen whose title the app already knows (Kestra AI): say it's showing. */
export const nativeScreenReady = (title: string) => tellNative({ type: "title", title });
function sendTitle() {
  const title = document.title.replace(/ · KestraVault$/, "");
  if (location.pathname === "/" || title === lastTitle) return;
  lastTitle = title;
  tellNative({ type: "title", title });
}

let watching = false;
function watchTitle() {
  if (watching) return;
  watching = true;
  new MutationObserver(sendTitle).observe(document.head, { subtree: true, childList: true, characterData: true });
}
