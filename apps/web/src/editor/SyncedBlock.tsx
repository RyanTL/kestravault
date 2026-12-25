import { createExtension } from "@blocknote/core";
import { createReactBlockSpec } from "@blocknote/react";
import type { Node as PmNode } from "prosemirror-model";
import { Plugin } from "prosemirror-state";
import { Suspense, lazy, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Copy, CornerDownLeft, Ellipsis, FileText, Lock, Table } from "lucide-react";
import { aiLockSource } from "../aiLock";
import type { Page } from "../api";
import { PageIcon } from "../components/PageIcon";
import { useDirectory } from "../directory";
import { pageTitle } from "../store";
import { syncedEditorOpened, syncedInfo, useSynced, type SyncedInfo } from "../synced";
import { ENTER_SYNCED, SyncedHostContext, takeFocus, type SyncedHost } from "./syncedHost";
import { shortcutAction } from "./blockActions";
import type { Editor, EditorBlock } from "./schema";

// ── Synced blocks ────────────────────────────────────────────────────────────
// the same content on several pages, edited in any of them. The page
// holds only an id; the content is a document of its own (server/synced.ts),
// open here in an editor within the page's editor. Hovering shows the outline,
// and with the cursor inside, a bar over it says where else it shows, copies
// it for another page, and opens the block menu.

// The page editor draws its blocks with the schema this block is part of: loaded later, it isn't a circle.
const PageEditor = lazy(() => import("./PageEditor").then((m) => ({ default: m.PageEditor })));
const AiBlockPreview = lazy(() => import("./AiBlockPreview").then((m) => ({ default: m.AiBlockPreview })));

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The clipboard's HTML for a synced block: its id for Kestra, its words for everything else. */
export const syncedHtml = (id: string, text: string): string =>
  `<div data-kv-synced="${id}">${text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => `<p>${escapeHtml(l)}</p>`)
    .join("")}</div>`;

/** The id in copied HTML that's one synced block and nothing else. */
export function syncedIdInHtml(html: string): string | null {
  if (!html.includes("data-kv-synced")) return null;
  const { body } = new DOMParser().parseFromString(html, "text/html");
  const only = body.children.length === 1 ? (body.children[0] as HTMLElement) : null;
  return only?.dataset.kvSynced || null;
}

function copySynced(id: string): boolean {
  const text = syncedInfo(id)?.text ?? "";
  const onCopy = (e: ClipboardEvent) => {
    e.preventDefault();
    e.stopImmediatePropagation(); // the editor would put its own selection there
    e.clipboardData?.setData("text/html", syncedHtml(id, text));
    e.clipboardData?.setData("text/plain", text || " ");
  };
  addEventListener("copy", onCopy, true);
  try {
    return document.execCommand("copy");
  } finally {
    removeEventListener("copy", onCopy, true);
  }
}

const holds = (node: PmNode, ids: string[]): boolean => {
  let found = false;
  node.descendants((n) => {
    if (n.type.name === "syncedBlock" && ids.includes(String(n.attrs.syncedId))) found = true;
    return !found;
  });
  return found;
};

/** A synced block's own editor takes no copy of the block it's in: it would hold itself. */
export const NoLoops = (within: string[]) =>
  createExtension(() => ({
    key: "syncedNoLoops",
    prosemirrorPlugins: [new Plugin({ filterTransaction: (tr, state) => !tr.docChanged || !holds(tr.doc, within) || holds(state.doc, within) })],
  }))();

/** Up and down go through a synced block as if its lines were the page's; so do undo, once there's nothing left to undo in it, and Backspace when it's empty. */
export function syncedKeys(e: KeyboardEvent, editor: Editor, host: SyncedHost, blockId: string): boolean {
  if (e.nativeEvent.isComposing || e.altKey) return false;
  const outer = host.editor;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === "z") {
    if (!(e.shiftKey ? editor.redo() : editor.undo())) {
      if (e.shiftKey) outer.redo();
      else outer.undo();
      if (!outer.getBlock(blockId)) outer.focus(); // the block itself was what got undone
    }
    return true;
  }
  if (shortcutAction(e.nativeEvent) === "unsync") {
    host.unsync(blockId);
    outer.focus();
    return true;
  }
  if (mod || e.shiftKey) return false;
  const view = editor.prosemirrorView;
  if (!view.state.selection.empty) return false;
  if (e.key === "ArrowUp" || e.key === "ArrowDown") {
    const up = e.key === "ArrowUp";
    const here = editor.getTextCursorPosition().block;
    if (here.id !== edgeBlock(editor.document as EditorBlock[], up)?.id || !view.endOfTextblock(up ? "up" : "down")) return false;
    const next = up ? outer.getPrevBlock(blockId) : outer.getNextBlock(blockId);
    if (!next) return false;
    if (next.type === "syncedBlock") return enterSynced(outer, next.id, up ? "end" : "start");
    outer.setTextCursorPosition(next.id, up ? "end" : "start");
    outer.focus();
    return true;
  }
  if (e.key === "Backspace" && editor.document.length === 1) {
    const [only] = editor.document as EditorBlock[];
    if (only?.type !== "paragraph" || only.children.length || (only.content as unknown[]).length) return false;
    const next = outer.getPrevBlock(blockId) ?? outer.getNextBlock(blockId);
    outer.removeBlocks([blockId]);
    if (next && outer.getBlock(next.id)) outer.setTextCursorPosition(next.id, "end");
    outer.focus();
    return true;
  }
  return false;
}
const edgeBlock = (blocks: EditorBlock[], first: boolean): EditorBlock | undefined => {
  let b = first ? blocks[0] : blocks.at(-1);
  while (!first && b?.children.length) b = b.children.at(-1) as EditorBlock;
  return b;
};

/** Put the cursor in the synced block `blockId`, if it's drawn. */
export function enterSynced(outer: Editor, blockId: string, at: "start" | "end"): boolean {
  const el = outer.domElement?.querySelector(`.bn-block-outer[data-id="${CSS.escape(blockId)}"] .kv-synced.is-open`);
  el?.dispatchEvent(new CustomEvent(ENTER_SYNCED, { detail: at }));
  return !!el;
}

/** ↑ or ↓ from the line next to a synced block goes into it. */
export function arrowIntoSynced(e: KeyboardEvent, editor: Editor): boolean {
  if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return false;
  const view = editor.prosemirrorView;
  const up = e.key === "ArrowUp";
  if (!view.state.selection.empty || !view.endOfTextblock(up ? "up" : "down")) return false;
  const here = editor.getTextCursorPosition().block;
  if (!up && here.children.length) return false;
  const next = up ? editor.getPrevBlock(here.id) : editor.getNextBlock(here.id);
  return next?.type === "syncedBlock" && !next.children.length && enterSynced(editor, next.id, up ? "end" : "start");
}

function Note({ children }: { children: string }) {
  return (
    <div className="kv-synced is-note" contentEditable={false}>
      <Lock size={14} strokeWidth={1.8} /> {children}
    </div>
  );
}

function SyncedView({ id, blockId }: { id: string; blockId: string }) {
  const host = useContext(SyncedHostContext);
  const info = useSynced(id);
  // Copying a page draws its blocks for an instant: no editor is started for that.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSettled(true));
    return () => clearTimeout(t);
  }, []);

  if (host?.within.includes(id)) return <Note>A synced block can't be shown inside itself</Note>;
  if (info?.missing) return <Note>This synced block was deleted</Note>;
  if (info && !info.access) return <Note>This synced block is on a page you can't open</Note>;
  if (!host || !settled)
    return (
      <div className="kv-synced" contentEditable={false}>
        {settled && info?.text && (
          <Suspense>
            <AiBlockPreview markdown={info.text} streaming={false} />
          </Suspense>
        )}
      </div>
    );
  return <SyncedBody key={id} id={id} blockId={blockId} host={host} info={info} />;
}

function SyncedBody({ id, blockId, host, info }: { id: string; blockId: string; host: SyncedHost; info: SyncedInfo | undefined }) {
  const { pages } = useDirectory();
  const ref = useRef<HTMLDivElement>(null);
  // Its editor, once its content is there.
  const inner = useRef<Editor | null>(null);
  const [focused, setFocused] = useState(false);
  const home = info?.homeId ? pages.get(info.homeId) : undefined;
  const latest = useRef(host);
  latest.current = host;

  const enter = useCallback((at: "start" | "end") => {
    const editor = inner.current;
    const target = editor && (at === "start" ? editor.document[0] : edgeBlock(editor.document as EditorBlock[], false));
    if (!editor || !target) return;
    editor.setTextCursorPosition(target.id, at);
    editor.focus();
  }, []);

  const onOpen = useCallback(
    (editor: Editor, synced: () => Promise<boolean>) => {
      const close = syncedEditorOpened(id, editor, synced);
      return () => {
        close();
        if (inner.current === editor) inner.current = null;
      };
    },
    [id],
  );
  const onLoaded = useCallback(
    (editor: Editor) => {
      inner.current = editor;
      if (takeFocus(id)) requestAnimationFrame(() => enter("end"));
    },
    [id, enter],
  );
  const onKey = useCallback((e: KeyboardEvent, editor: Editor) => syncedKeys(e, editor, latest.current, blockId), [blockId]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onEnter = (e: Event) => enter((e as CustomEvent<"start" | "end">).detail);
    const onIn = () => setFocused(true);
    // A menu or a dialog of its own keeps it lit; the page or another field doesn't.
    const onOut = () =>
      setTimeout(() => {
        const now = document.activeElement;
        if (now && now !== document.body && !el.contains(now) && !now.closest(".kv-bm-layer, .kv-slash, .ai-card")) setFocused(false);
      }, 0);
    const onDown = (e: MouseEvent) => {
      if (e.target instanceof Element && !el.contains(e.target) && e.target.closest(".page-scroll")) setFocused(false);
    };
    // The block itself, dragged over its own content, has nowhere to land in it.
    const onDrag = (e: DragEvent) => {
      const dragged = latest.current.editor.prosemirrorView.dragging?.slice.content;
      if (!dragged || !(e.target instanceof Node) || !el.contains(e.target)) return;
      let own = false;
      dragged.descendants((n) => void (own ||= n.type.name === "syncedBlock" && n.attrs.syncedId === id));
      if (own) e.stopImmediatePropagation();
    };
    el.addEventListener(ENTER_SYNCED, onEnter);
    el.addEventListener("focusin", onIn);
    el.addEventListener("focusout", onOut);
    addEventListener("mousedown", onDown, true);
    addEventListener("dragover", onDrag, true);
    addEventListener("drop", onDrag, true);
    return () => {
      el.removeEventListener(ENTER_SYNCED, onEnter);
      el.removeEventListener("focusin", onIn);
      el.removeEventListener("focusout", onOut);
      removeEventListener("mousedown", onDown, true);
      removeEventListener("dragover", onDrag, true);
      removeEventListener("drop", onDrag, true);
    };
  }, [id, enter]);

  const synced = useMemo(() => ({ id, within: [...host.within, id], onOpen, onLoaded, onKey }), [id, host.within, onOpen, onLoaded, onKey]);

  return (
    <div ref={ref} className={`kv-synced is-open${focused ? " is-focused" : ""}`} contentEditable={false}>
      {info && <SyncedBar id={id} blockId={blockId} host={host} info={info} />}
      <Suspense>
        <PageEditor
          pageId={home?.id ?? host.pageId}
          synced={synced}
          user={host.user}
          model={host.model}
          theme={host.theme}
          aiLocked={host.aiLocked || !!aiLockSource(pages, home)}
          commentsPage={host.commentsPage}
          locked={host.locked || !!home?.locked}
        />
      </Suspense>
    </div>
  );
}

function SyncedBar({ id, blockId, host, info }: { id: string; blockId: string; host: SyncedHost; info: SyncedInfo }) {
  const [list, setList] = useState<DOMRect | null>(null);
  const others = (info.pages ?? []).filter((p) => p !== host.pageId).length + (info.hidden ?? 0);
  const label = others ? `Synced to ${others} other ${others === 1 ? "page" : "pages"}` : "Editing original";
  return (
    <div className="kv-synced-bar" onMouseDown={(e) => e.preventDefault()}>
      <button className="kv-synced-where" aria-haspopup="menu" aria-expanded={!!list} onClick={(e) => setList(e.currentTarget.getBoundingClientRect())}>
        {others > 0 && <CornerDownLeft size={14} strokeWidth={1.8} />}
        {label}
        <ChevronDown size={13} strokeWidth={1.8} />
      </button>
      <button
        title="Copy and sync"
        aria-label="Copy and sync"
        onClick={() => host.toast(copySynced(id) ? "Copied! Now paste in any page to sync content." : "This browser didn't allow the copy.")}
      >
        <Copy size={15} strokeWidth={1.8} />
      </button>
      <button title="More actions" aria-label="More actions" onClick={(e) => host.openMenu(blockId, e.currentTarget.getBoundingClientRect())}>
        <Ellipsis size={16} strokeWidth={1.8} />
      </button>
      {list && <SyncedPages info={info} here={host.pageId} anchor={list} onClose={() => setList(null)} />}
    </div>
  );
}

/** "Synced to": every page showing it. */
function SyncedPages({ info, here, anchor, onClose }: { info: SyncedInfo; here: string; anchor: DOMRect; onClose: () => void }) {
  const { pages, navigate } = useDirectory();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const below = anchor.bottom + 6;
    setPos({
      left: Math.max(8, Math.min(anchor.right - el.offsetWidth, innerWidth - el.offsetWidth - 8)),
      top: below + el.offsetHeight > innerHeight - 8 ? Math.max(8, anchor.top - el.offsetHeight - 6) : below,
    });
  }, [anchor]);
  const placed = !!pos;
  useEffect(() => {
    if (placed) ref.current?.focus({ preventScroll: true });
  }, [placed]);
  const shown = (info.pages ?? []).map((id) => pages.get(id)).filter((p): p is Page => !!p);
  const parent = (p: Page) => (p.parentId ? pages.get(p.parentId) : undefined);
  return createPortal(
    <div className="kv-bm-layer" onKeyDown={(e) => (e.stopPropagation(), e.key === "Escape" && onClose())}>
      <div className="kv-bm-backdrop" onMouseDown={(e) => e.preventDefault()} onClick={onClose} />
      <div
        ref={ref}
        tabIndex={-1}
        className="kv-slash kv-bm kv-synced-pages"
        role="menu"
        aria-label="Synced to"
        style={{ ...pos, visibility: pos ? "visible" : "hidden" }}
      >
        <div className="kv-slash-list">
          <div className="kv-slash-label">Synced to</div>
          {shown.map((p) => (
            <button
              key={p.id}
              role="menuitem"
              className="kv-slash-item"
              onClick={() => {
                onClose();
                if (p.id !== here) navigate(`/p/${p.id}`);
              }}
            >
              <span className="kv-slash-icon">
                <PageIcon icon={p.icon} size={17} fallback={p.isDatabase ? <Table size={17} strokeWidth={1.6} /> : <FileText size={17} strokeWidth={1.6} />} />
              </span>
              <span className="kv-slash-title">
                {pageTitle(p)}
                {parent(p) && <span className="dim"> — {pageTitle(parent(p))}</span>}
              </span>
              {p.id === info.homeId && <span className="kv-synced-tag is-original">Original</span>}
              {p.id === here && <span className="kv-synced-tag">This page</span>}
            </button>
          ))}
          {!!info.hidden && (
            <div className="kv-synced-more">
              {info.hidden} more {info.hidden === 1 ? "page" : "pages"} you can't open
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

const spec = createReactBlockSpec(
  {
    type: "syncedBlock",
    propSchema: { syncedId: { default: "" } },
    content: "none",
  },
  {
    render: ({ block }) => <SyncedView id={block.props.syncedId} blockId={block.id} />,
    parse: (el) => (el.dataset.kvSynced ? { syncedId: el.dataset.kvSynced } : undefined),
    toExternalHTML: ({ block }) => (
      <div data-kv-synced={block.props.syncedId}>
        {(syncedInfo(block.props.syncedId)?.text ?? "")
          .split("\n")
          .filter((l) => l.trim())
          .map((l, i) => (
            <p key={i}>{l}</p>
          ))}
      </div>
    ),
  },
)();

// What happens inside is the inner editor's: the page's leaves all of it alone,
// presses on its buttons and checkboxes included, which it would take as a
// click on the block.
type Render = NonNullable<typeof spec.implementation.render>;
const render = spec.implementation.render as Render;
export const syncedBlockSpec: typeof spec = {
  ...spec,
  implementation: {
    ...spec.implementation,
    render(this: ThisParameterType<Render>, ...args: Parameters<Render>) {
      const view = render.apply(this, args) as ReturnType<Render> & { stopEvent?: (e: Event) => boolean };
      const stop = view.stopEvent?.bind(view);
      if (stop) view.stopEvent = (e: Event) => (e.target instanceof Element && !!e.target.closest(".kv-synced")) || stop(e);
      return view;
    },
  } as typeof spec.implementation,
};
