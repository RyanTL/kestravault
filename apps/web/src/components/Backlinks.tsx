import { useEffect, useRef, useState } from "react";
import { ArrowDownLeft, EyeOff, FileText, Lock, PanelTopOpen, Table } from "lucide-react";
import { api, type Backlink } from "../api";
import { requestJump } from "../jump";
import { useLocalPref, type Workspace } from "../store";
import { PageIcon } from "./PageIcon";
import { PopMenu } from "./PopMenu";

// ── Backlinks ────────────────────────────────────────────────────────────────
// "2 backlinks" under a page's title: every page that mentions or
// links to this one, with the lines that do. Clicking a line opens that page
// there. Each page can show them in a popover (as it starts), always open under
// the title, or not at all.

type Show = "open" | "off";

/** The pages linking to this one, and how this page shows them. */
export function useBacklinks(pageId: string, ws: Workspace) {
  const [got, setGot] = useState<{ pageId: string; list: Backlink[] }>({ pageId, list: [] });
  const [shows, setShows] = useLocalPref<Record<string, Show>>("kv-backlinks", {});
  const version = ws.backlinksVersion[pageId];
  useEffect(() => {
    let current = true;
    void api
      .get<{ backlinks: Backlink[] }>(`/api/pages/${pageId}/backlinks`)
      .then((r) => current && setGot({ pageId, list: r.backlinks }))
      .catch(() => {}); // offline, or a page only this device has yet
    return () => {
      current = false;
    };
  }, [pageId, version]);
  const list = got.pageId === pageId ? got.list : [];
  const setShow = (show: Show | null) => {
    const { [pageId]: _was, ...rest } = shows;
    setShows(show ? { ...rest, [pageId]: show } : rest);
  };
  return { list, show: shows[pageId] ?? null, setShow };
}

export function Backlinks(props: ReturnType<typeof useBacklinks> & { onNavigate: (path: string) => void }) {
  const { list, show, setShow, onNavigate } = props;
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  if (!list.length || show === "off") return null;

  const open = (b: Backlink, line?: string) => {
    setAnchor(null);
    if (line) requestJump(b.id, line.replace(/…$/, ""));
    onNavigate(`/p/${b.id}`);
  };
  const rows = list.map((b) => (
    <div key={b.id} className="backlink">
      <button className="backlink-page" onClick={() => open(b, b.lines[0])}>
        <span className="backlink-icon">
          <PageIcon icon={b.icon} size={16} fallback={b.isDatabase ? <Table size={15} strokeWidth={1.7} /> : <FileText size={15} strokeWidth={1.7} />} />
        </span>
        <span className="backlink-title">{b.title || "New page"}</span>
        {b.private && (
          <span className="backlink-private">
            <Lock size={11} /> Private
          </span>
        )}
      </button>
      {b.lines.map((line, i) => (
        <button key={i} className="backlink-line" onClick={() => open(b, line)}>
          {line}
        </button>
      ))}
    </div>
  ));

  return (
    <div className="backlinks">
      <button
        ref={button}
        className={`ghost-btn${anchor || show === "open" ? " is-on" : ""}`}
        aria-expanded={!!anchor || show === "open"}
        onClick={() => (show === "open" ? setShow(null) : setAnchor(button.current!.getBoundingClientRect()))}
      >
        <ArrowDownLeft size={14} /> {list.length} {list.length === 1 ? "backlink" : "backlinks"}
      </button>
      {show === "open" && <div className="backlinks-open">{rows}</div>}
      {anchor && show !== "open" && (
        <PopMenu anchor={anchor} align="left" className="backlinks-pop" onClose={() => setAnchor(null)}>
          <div className="backlinks-list">{rows}</div>
          <div className="menu-sep" />
          <button className="menu-item" onClick={() => (setAnchor(null), setShow("open"))}>
            <PanelTopOpen size={15} /> Keep open on this page
          </button>
          <button className="menu-item" onClick={() => (setAnchor(null), setShow("off"))}>
            <EyeOff size={15} /> Hide on this page
          </button>
        </PopMenu>
      )}
    </div>
  );
}

/** The page menu's way back from hidden, and to it. */
export function BacklinksMenuItem({ list, show, setShow, onDone }: ReturnType<typeof useBacklinks> & { onDone: () => void }) {
  if (!list.length) return null;
  const off = show === "off";
  return (
    <button className="menu-item" onClick={() => (onDone(), setShow(off ? null : "off"))}>
      {off ? <PanelTopOpen size={15} /> : <EyeOff size={15} />} {off ? "Show backlinks" : "Hide backlinks"}
    </button>
  );
}
