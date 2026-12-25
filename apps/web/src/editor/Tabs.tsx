import { createBlockSpec, createExtension } from "@blocknote/core";
import { createReactBlockSpec } from "@blocknote/react";
import { ArrowLeft, ArrowRight, Link, Plus, Smile, SquarePen, Trash2 } from "lucide-react";
import { Plugin, Selection, TextSelection } from "prosemirror-state";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal, flushSync } from "react-dom";
import { EmojiPicker } from "../components/EmojiPicker";
import { PageIcon, iconText } from "../components/PageIcon";
import { PopMenu } from "../components/PopMenu";
import { copyText } from "../copyText";
import { useSuggesting } from "../suggesting";
import { blockLink, isTextBlock } from "./blockActions";
import { hiddenTabAt, openTab, openTabsAt, shownTab, useShownTab } from "./openTabs";
import type { Editor, EditorBlock } from "./schema";
import { SyncedHostContext } from "./syncedHost";

// ── Tabs ─────────────────────────────────────────────────────────────────────
// a `tabs` block holds one or more `tab`s, each with a name, an icon
// and blocks of its own, and shows one at a time (openTabs.ts). Every tab stays
// in the page: search, agents and the page's Markdown see them all.
//
//   • Click a tab to open it; click the open one (or right-click any) for its
//     menu. Drag one to move it. + adds one, to name right there.
//   • An emptied tab stays. Deleting the last one deletes the block.

interface Tab {
  id: string;
  name: string;
  icon: string;
}
const tabsOf = (block: EditorBlock): Tab[] =>
  (block.children as EditorBlock[]).map((t) => {
    const { name, icon } = t.props as unknown as { name: string; icon: string };
    return { id: t.id, name, icon };
  });

export const blankTab = (n: number) => ({ type: "tab", props: { name: `Tab ${n}` }, children: [{ type: "paragraph" }] });

/** `/tabs`: three to start with, in place of an empty line or below the block, the cursor in the first. */
export function insertTabs(editor: Editor, blockId: string): void {
  const block = editor.getBlock(blockId) as EditorBlock | undefined;
  if (!block) return;
  const empty = block.type === "paragraph" && Array.isArray(block.content) && !block.content.length && !block.children.length;
  const tabs = { type: "tabs", children: [1, 2, 3].map(blankTab) } as never;
  editor.transact(() => {
    const [made] = empty ? editor.replaceBlocks([blockId], [tabs]).insertedBlocks : editor.insertBlocks([tabs], blockId, "after");
    const first = (made as unknown as EditorBlock | undefined)?.children[0]?.children[0];
    if (first) editor.setTextCursorPosition(first.id, "start");
  });
}

/** Put a tab where another one is now. */
export function moveTab(editor: Editor, tabsId: string, tabId: string, to: number): void {
  const tabs = (editor.getBlock(tabsId)?.children ?? []) as EditorBlock[];
  const tab = tabs.find((t) => t.id === tabId);
  const rest = tabs.filter((t) => t.id !== tabId);
  const at = Math.max(0, Math.min(rest.length, to));
  if (!tab || !rest.length || tabs[at]?.id === tabId) return;
  editor.transact(() => {
    editor.removeBlocks([tabId]);
    if (at < rest.length) editor.insertBlocks([tab] as never, rest[at]!.id, "before");
    else editor.insertBlocks([tab] as never, rest.at(-1)!.id, "after");
  });
}

/** Delete a tab with what's in it; the one after it shows next. The last one takes the block with it. */
export function deleteTab(editor: Editor, tabsId: string, tabId: string): void {
  const ids = ((editor.getBlock(tabsId)?.children ?? []) as EditorBlock[]).map((t) => t.id);
  const at = ids.indexOf(tabId);
  if (at < 0) return;
  if (ids.length === 1) return void editor.removeBlocks([tabsId]);
  if (shownTab(tabsId, ids) === tabId) openTab(tabsId, ids[at + 1] ?? ids[at - 1]!);
  editor.removeBlocks([tabId]);
}

/**
 * Put the cursor in a tab: left in one that's now hidden, typing and ⌘Z would go astray.
 * On a phone only if it was in the page already, so the keyboard doesn't come up.
 */
function enterTab(editor: Editor, tabId: string): void {
  const view = editor.prosemirrorView;
  if (matchMedia("(pointer: coarse)").matches && !view.hasFocus()) return;
  flushSync(() => {}); // a tab only just opened has to show before the cursor can go in it
  let first = editor.getBlock(tabId)?.children[0] as EditorBlock | undefined;
  while (first && !Array.isArray(first.content) && first.children.length) first = first.children[0] as EditorBlock;
  if (!first) return;
  editor.setTextCursorPosition(first.id, "end");
  view.focus();
}

/** A tab's name, being written. */
function NameField({ name, onDone }: { name: string; onDone: (name: string | null) => void }) {
  const [draft, setDraft] = useState(name);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    onDone(save ? draft.trim() : null);
  };
  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.select();
  }, []);
  return (
    <span className="kv-tab-name is-writing" data-value={draft || " "}>
      <input
        ref={ref}
        value={draft}
        aria-label="Tab name"
        maxLength={200}
        size={1}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            finish(e.key === "Enter");
          }
        }}
      />
    </span>
  );
}

function TabStrip({ block, editor }: { block: EditorBlock; editor: Editor }) {
  const tabs = tabsOf(block);
  const open = useShownTab(
    block.id,
    tabs.map((t) => t.id),
  );
  const host = useContext(SyncedHostContext);
  const list = useRef<HTMLDivElement>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; anchor: DOMRect } | null>(null);
  const [icon, setIcon] = useState<{ id: string; at: { top: number; left: number } } | null>(null);
  /** While a tab is dragged: the order they'd be in. */
  const [order, setOrder] = useState<string[] | null>(null);
  const dragged = useRef(false);
  // A tab can't be suggested, only what's written in one.
  const suggesting = useSuggesting(host?.commentsPage ?? "");
  const editable = editor.isEditable && !suggesting;

  // The open tab stays in sight when there are more than fit.
  const place = tabs.findIndex((t) => t.id === open);
  useEffect(() => {
    list.current?.querySelector(`[data-tab="${CSS.escape(open ?? "")}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [open, place, naming]);

  const elementOf = (id: string) => list.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(id)}"]`);
  const openMenu = (id: string) => {
    openTab(block.id, id);
    const el = elementOf(id);
    if (el) setMenu({ id, anchor: el.getBoundingClientRect() });
  };
  const add = () => {
    const [made] = editor.insertBlocks([blankTab(tabs.length + 1)] as never, tabs.at(-1)!.id, "after");
    if (!made || !editor.getBlock(made.id)) return; // suggesting, where it can't be
    openTab(block.id, made.id);
    setNaming(made.id);
  };
  const rename = (tab: Tab, name: string | null) => {
    setNaming(null);
    if (name && name !== tab.name) editor.updateBlock(tab.id, { props: { name } } as never);
    // Named with Enter, not by a click somewhere else: it's ready to be written in.
    if (list.current?.contains(document.activeElement)) enterTab(editor, tab.id);
  };

  const startDrag = (e: ReactPointerEvent, id: string) => {
    dragged.current = false;
    if (!editable || e.button !== 0 || e.pointerType !== "mouse" || naming || tabs.length < 2) return;
    const from = e.clientX;
    let next = tabs.map((t) => t.id);
    const move = (m: PointerEvent) => {
      if (!dragged.current && Math.abs(m.clientX - from) < 5) return;
      dragged.current = true;
      const others = next.filter((x) => x !== id);
      const at = others.filter((x) => {
        const r = elementOf(x)!.getBoundingClientRect();
        return m.clientX > r.left + r.width / 2;
      }).length;
      next = others.toSpliced(at, 0, id);
      setOrder(next);
    };
    const end = (save: boolean) => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("keydown", key, true);
      setOrder(null);
      if (save && dragged.current) {
        openTab(block.id, id);
        moveTab(editor, block.id, id, next.indexOf(id));
        enterTab(editor, id);
      }
    };
    const up = () => end(true);
    const key = (k: globalThis.KeyboardEvent) => {
      if (k.key !== "Escape") return;
      k.preventDefault();
      k.stopPropagation();
      end(false);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("keydown", key, true);
  };

  const onKey = (e: KeyboardEvent, i: number) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault(); // the browser's own undo knows nothing of the page's
      if (e.shiftKey) editor.redo();
      else editor.undo();
      return;
    }
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const next = step && tabs[(i + step + tabs.length) % tabs.length];
    if (!next) return;
    e.preventDefault();
    openTab(block.id, next.id);
    elementOf(next.id)?.focus();
  };

  const drawn = order ? order.flatMap((id) => tabs.find((t) => t.id === id) ?? []) : tabs;
  const chosen = menu && tabs.find((t) => t.id === menu.id);
  const at = chosen ? tabs.indexOf(chosen) : -1;
  const pick = (fn: () => void) => () => {
    setMenu(null);
    fn();
  };
  return (
    <div className="kv-tabs-bar" contentEditable={false}>
      {/* The others' blocks are in the page, out of sight. */}
      <style>{tabs.flatMap((t) => (t.id === open ? [] : [`.kv-tab[data-id="${CSS.escape(t.id)}"]`])).join(",") + "{display:none}"}</style>
      <div ref={list} className={`kv-tabs-list${order ? " is-dragging" : ""}`} role="tablist">
        {drawn.map((tab, i) => (
          <div
            key={tab.id}
            role="tab"
            tabIndex={tab.id === open ? 0 : -1}
            aria-selected={tab.id === open}
            data-tab={tab.id}
            className={`kv-tab-chip${tab.id === open ? " is-open" : ""}`}
            onPointerDown={(e) => startDrag(e, tab.id)}
            // A click here leaves the cursor where it is.
            onMouseDown={(e) => naming !== tab.id && e.preventDefault()}
            onClick={(e) => {
              if (dragged.current || naming === tab.id) return;
              if (tab.id !== open) {
                openTab(block.id, tab.id);
                if (editor.isEditable) enterTab(editor, tab.id);
              }
              else if (editable || host) setMenu({ id: tab.id, anchor: e.currentTarget.getBoundingClientRect() });
            }}
            onContextMenu={(e) => {
              if (!editable && !host) return;
              e.preventDefault();
              e.stopPropagation();
              openMenu(tab.id);
            }}
            onKeyDown={(e) => {
              if (naming === tab.id) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                openMenu(tab.id);
              } else onKey(e, i);
            }}
          >
            {tab.icon && (
              <span className="kv-tab-icon">
                <PageIcon icon={tab.icon} size={16} />
              </span>
            )}
            {naming === tab.id ? <NameField name={tab.name} onDone={(name) => rename(tab, name)} /> : <span className="kv-tab-name">{tab.name || "Untitled"}</span>}
          </div>
        ))}
      </div>
      {editable && (
        <button type="button" className="kv-tab-add" aria-label="Add tab" title="Add tab" onMouseDown={(e) => e.preventDefault()} onClick={add}>
          <Plus size={16} />
        </button>
      )}
      {menu && chosen && (
        <PopMenu anchor={menu.anchor} align="left" onClose={() => setMenu(null)}>
          {editable && (
            <>
              <button className="menu-item" onClick={pick(() => setNaming(chosen.id))}>
                <SquarePen size={15} /> Rename
              </button>
              <button className="menu-item" onClick={pick(() => setIcon({ id: chosen.id, at: { top: menu.anchor.bottom + 4, left: menu.anchor.left } }))}>
                <Smile size={15} /> Edit icon
              </button>
              {/* Dragging a tab with a finger scrolls the row. */}
              {matchMedia("(pointer: coarse)").matches && (
                <>
                  {at > 0 && (
                    <button className="menu-item" onClick={pick(() => moveTab(editor, block.id, chosen.id, at - 1))}>
                      <ArrowLeft size={15} /> Move left
                    </button>
                  )}
                  {at < tabs.length - 1 && (
                    <button className="menu-item" onClick={pick(() => moveTab(editor, block.id, chosen.id, at + 1))}>
                      <ArrowRight size={15} /> Move right
                    </button>
                  )}
                </>
              )}
            </>
          )}
          {host && (
            <button
              className="menu-item"
              onClick={pick(() => {
                copyText(blockLink(host.pageId, chosen.id));
                host.toast("Copied link to tab");
              })}
            >
              <Link size={15} /> Copy link
            </button>
          )}
          {editable && (
            <button
              className="menu-item"
              onClick={pick(() => {
                deleteTab(editor, block.id, chosen.id);
                const left = ((editor.getBlock(block.id)?.children ?? []) as EditorBlock[]).map((t) => t.id);
                const next = shownTab(block.id, left);
                if (next) enterTab(editor, next);
                else editor.focus();
              })}
            >
              <Trash2 size={15} /> Delete
            </button>
          )}
        </PopMenu>
      )}
      {icon &&
        createPortal(
          <EmojiPicker
            anchor={icon.at}
            onClose={() => setIcon(null)}
            onPick={(picked) => {
              setIcon(null);
              editor.updateBlock(icon.id, { props: { icon: picked ?? "" } } as never);
              enterTab(editor, icon.id);
            }}
          />,
          document.querySelector(".app") ?? document.body,
        )}
    </div>
  );
}

export const tabsConfig = { type: "tabs", propSchema: {}, content: "none", layoutOnly: true, children: { allow: ["tab"], min: 1, dissolve: false } } as const;
const tabsSpec = createReactBlockSpec(tabsConfig, {
  renderFrame: ({ block, editor, slotRef }) => (
    <div className="kv-tabs">
      <TabStrip block={block as unknown as EditorBlock} editor={editor as unknown as Editor} />
      <div className="kv-tabs-body" ref={slotRef} />
    </div>
  ),
})();
// Copied to another app: each tab's name, then what's in it.
const Tabs: typeof tabsSpec = {
  ...tabsSpec,
  implementation: {
    ...tabsSpec.implementation,
    toExternalHTML: () => {
      const dom = document.createElement("div");
      return { dom, childrenDOM: dom };
    },
  },
};

/** Only an empty line: "Empty tab. Click or drop blocks inside." */
const isEmpty = (children: { type: string; content?: unknown; children: unknown[] }[]) =>
  children.length === 1 && children[0]!.type === "paragraph" && Array.isArray(children[0]!.content) && !children[0]!.content.length && !children[0]!.children.length;

const TabPane = createBlockSpec(
  {
    type: "tab",
    propSchema: { name: { default: "" }, icon: { default: "" } },
    content: "none",
    layoutOnly: true,
    children: { allow: "blocks" },
    placeable: "namedOnly",
  },
  {
    // Enter on an empty line adds another, rather than leaving the tab.
    experimental_keyboard: { emptyChildEnter: "stay" },
    toExternalHTML: (block) => {
      const dom = document.createElement("div");
      const name = dom.appendChild(document.createElement("p"));
      name.textContent = [iconText(block.props.icon), block.props.name].filter(Boolean).join(" ");
      return { dom, childrenDOM: dom };
    },
    renderFrame: (block) => {
      const dom = document.createElement("div");
      dom.className = "kv-tab";
      const slot = document.createElement("div");
      dom.append(slot);
      const update = (b: { children: unknown[] }) => {
        dom.toggleAttribute("data-empty", isEmpty(b.children as Parameters<typeof isEmpty>[0]));
        return true;
      };
      update(block);
      return { dom, slot, update };
    },
  },
);

export const tabBlocks = { tabs: Tabs, tab: TabPane() };

/** Where the cursor goes, its tab opens: undo, a jump from the comments, Backspace after the block. */
export const TabsExtension = createExtension(({ editor }) => ({
  key: "kv-tabs",
  keyboardShortcuts: {
    // A tab's first line doesn't join the tab before it, nor its last the one after.
    Backspace: () => atEdge(editor as unknown as Editor, "start") || joinOver(editor as unknown as Editor),
    Delete: () => atEdge(editor as unknown as Editor, "end"),
    ArrowLeft: () => stepOver(editor as unknown as Editor, -1),
    ArrowRight: () => stepOver(editor as unknown as Editor, 1),
  },
  prosemirrorPlugins: [
    new Plugin({
      view: () => ({
        update(view, before) {
          const { selection, doc } = view.state;
          if (selection.eq(before.selection) || !view.hasFocus()) return;
          openTabsAt(doc, selection.head);
        },
      }),
    }),
  ],
}));

/** Backspace at the start of a line below tabs: it joins the line above them, not one in a tab. */
function joinOver(editor: Editor): boolean {
  const { selection } = editor.prosemirrorState;
  if (!selection.empty || !selection.$from.parent.isTextblock || selection.$from.parentOffset) return false;
  const { block, prevBlock } = editor.getTextCursorPosition() as unknown as { block: EditorBlock; prevBlock?: EditorBlock };
  if (block.type !== "paragraph" || (prevBlock?.type as string) !== "tabs") return false;
  let above = prevBlock;
  while ((above?.type as string) === "tabs") above = editor.getPrevBlock(above!.id) as EditorBlock | undefined;
  if (!above || !isTextBlock(above) || above.children.length || block.children.length) return true;
  const target = above;
  const words = block.content as unknown[];
  editor.transact((tr) => {
    editor.removeBlocks([block.id]);
    editor.setTextCursorPosition(target.id, "end");
    const at = tr.selection.head;
    if (words.length) {
      editor.updateBlock(target.id, { content: [...(target.content as unknown[]), ...words] } as never);
      tr.setSelection(TextSelection.create(tr.doc, at));
    }
  });
  return true;
}

/** ← and → at the end of a line pass over the tabs that are hidden. */
function stepOver(editor: Editor, dir: 1 | -1): boolean {
  const { selection, doc } = editor.prosemirrorState;
  const { $head } = selection;
  if (!selection.empty || !$head.parent.isTextblock || $head.parentOffset !== (dir < 0 ? 0 : $head.parent.content.size)) return false;
  let passed = false;
  for (let from = dir < 0 ? $head.before() : $head.after(); ; passed = true) {
    const next = Selection.findFrom(doc.resolve(from), dir);
    if (!next) return passed;
    const hidden = hiddenTabAt(next.$head);
    if (hidden === null) {
      if (passed) editor.prosemirrorView.dispatch(editor.prosemirrorState.tr.setSelection(next).scrollIntoView());
      return passed;
    }
    from = dir < 0 ? next.$head.before(hidden) : next.$head.after(hidden);
  }
}

function atEdge(editor: Editor, edge: "start" | "end"): boolean {
  const { selection } = editor.prosemirrorState;
  const { $from } = selection;
  if (!selection.empty || !$from.parent.isTextblock || $from.parentOffset !== (edge === "start" ? 0 : $from.parent.content.size)) return false;
  const { block } = editor.getTextCursorPosition() as unknown as { block: EditorBlock };
  if (edge === "start") {
    // A heading or a list item becomes text first.
    if (block.type !== "paragraph") return false;
    const parent = editor.getParentBlock(block.id) as EditorBlock | undefined;
    return (parent?.type as string) === "tab" && parent!.children[0]?.id === block.id;
  }
  if (block.children.length) return false;
  // The last line of a tab, however deep.
  let at = block;
  for (;;) {
    const parent = editor.getParentBlock(at.id) as EditorBlock | undefined;
    if (!parent || parent.children.at(-1)?.id !== at.id) return false;
    if ((parent.type as string) === "tab") return true;
    at = parent;
  }
}
