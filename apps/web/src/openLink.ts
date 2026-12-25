import { getDirectory } from "./directory";
import { withScheme } from "./editor/linkHref";
import { openViewParam } from "./store";

// A link to one of the workspace's own pages opens here, like a page block
// does; only links to other places open outside. ⌘/Ctrl/Shift-click still
// opens a page in a new window.

/** The path of the page a link points at ("/p/<id>", with its ?view and #block), or null when it goes anywhere else. */
export function pagePath(href: string, base: string): string | null {
  let url: URL;
  try {
    url = new URL(withScheme(href), base);
  } catch {
    return null;
  }
  if (url.origin !== new URL(base).origin || !/^\/p\/[\w-]+\/?$/.test(url.pathname)) return null;
  return url.pathname.replace(/\/$/, "") + url.search + url.hash;
}

type Keys = Pick<MouseEvent, "metaKey" | "ctrlKey" | "shiftKey" | "button">;
const wantsNewWindow = (e: Keys) => e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1;

export function openLink(href: string, event?: Keys): void {
  const path = event && wantsNewWindow(event) ? null : pagePath(href, location.href);
  if (!path) return void window.open(withScheme(href), "_blank", "noopener,noreferrer");
  getDirectory().navigate(path.includes("?v=") ? openViewParam(path) : path);
}

/** Links drawn as plain `<a target="_blank">` (comments, URL properties, bookmarks) follow the same rule. */
export function catchPageLinks(): () => void {
  const onClick = (e: MouseEvent) => {
    if (e.button !== 0 || wantsNewWindow(e)) return;
    const a = (e.target as Element | null)?.closest?.<HTMLAnchorElement>('a[target="_blank"][href]');
    // In an editor's text, the editor opens its own links (openLink).
    if (!a || a.isContentEditable || a.hasAttribute("download")) return;
    const href = a.getAttribute("href")!;
    if (!pagePath(href, location.href)) return;
    e.preventDefault();
    openLink(href);
  };
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}
