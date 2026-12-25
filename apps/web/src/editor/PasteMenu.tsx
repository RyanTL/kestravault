import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getDirectory } from "../directory";
import { webAddress } from "../../shared/links.ts";
import { formsFor } from "./LinkBlocks";
import { canHoldBlock, turnInline } from "./linkForms";
import type { Editor } from "./schema";

// "Paste as": a link on its own goes in as the address, and a
// small menu under it offers what else it can be. Paste a page's link and Enter
// makes it a mention; a link to a site can also be a bookmark or an embed.
// Typing on, Esc or a click elsewhere keeps the address.

export interface PastedLink {
  url: string;
  /** Where the address sits in the document. */
  from: number;
  to: number;
}

const menus = new WeakMap<Editor, (link: PastedLink) => void>();

/** The page a link to this workspace goes to. A link to one of its blocks stays a link: a mention would lose the block. */
export function pastedPageId(text: string): string | null {
  const id = /^https?:\/\/[^\s/]+\/p\/([\w-]{36})(?:\?v=[\w-]+)?$/.exec(text.trim())?.[1];
  if (!id) return null;
  const { pages, ws } = getDirectory();
  return pages.has(id) || ws?.archived.some((p) => p.id === id) ? id : null;
}

/** Paste a link as an address, then offer the menu. False when there's no menu for it, and nothing was pasted. */
export function pasteLink(editor: Editor, text: string, paste: () => boolean | undefined): boolean {
  const view = editor.prosemirrorView;
  const open = menus.get(editor);
  const url = text.trim();
  if (!view || !open || !view.state.selection.empty || view.state.selection.$from.parent.type.spec.code) return false;
  // A link to something else here (one block of a page, say) is only a link.
  if (!pastedPageId(url) && (!webAddress(url) || new URL(url).origin === location.origin)) return false;
  const from = view.state.selection.from;
  if (!paste()) return false;
  const to = view.state.selection.to;
  if (view.state.doc.textBetween(from, to) === url) open({ url, from, to });
  return true;
}

export function PasteMenu({ editor, suggesting }: { editor: Editor; suggesting: boolean }) {
  const [link, setLink] = useState<PastedLink | null>(null);
  const [index, setIndex] = useState(0);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setLink(null), []);

  useEffect(() => {
    menus.set(editor, (l) => {
      setIndex(0);
      setAt(null);
      setLink(l);
    });
    return () => void menus.delete(editor);
  }, [editor]);

  const options: { label: string; run: () => void }[] = [];
  if (link && pastedPageId(link.url))
    options.push(
      {
        label: "Mention",
        run: () => {
          const id = pastedPageId(link.url);
          if (!id) return;
          const view = editor.prosemirrorView!;
          view.dispatch(view.state.tr.delete(link.from, link.to));
          editor.insertInlineContent([{ type: "mention", props: { kind: "page", id, date: "" } }, " "] as never);
        },
      },
      { label: "URL", run: () => {} },
    );
  else if (link) {
    // A card can't go in a table's cell, and isn't something to suggest.
    const text = suggesting || !canHoldBlock(editor, link.from);
    for (const { form, label } of formsFor(link.url))
      if (!text || form === "mention" || form === "url") options.push({ label, run: () => void (form !== "url" && turnInline(editor, link, form)) });
  }
  const choose = (i: number) => {
    close();
    options[i]?.run();
    editor.focus();
  };

  // The keys go to the menu first: the editor keeps the focus, as with the / menu.
  const latest = useRef({ choose, index, count: options.length });
  latest.current = { choose, index, count: options.length };
  useEffect(() => {
    if (!link) return;
    const onKey = (e: KeyboardEvent) => {
      const { choose, index, count } = latest.current;
      if (e.isComposing || e.metaKey || e.ctrlKey) return close();
      if (e.key === "ArrowDown") setIndex((index + 1) % count);
      else if (e.key === "ArrowUp") setIndex((index + count - 1) % count);
      else if (e.key === "Enter") choose(index);
      else {
        close();
        if (e.key !== "Escape") return;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    // Someone else's edit can move the link: what the menu would replace isn't where it was.
    const stop = editor.onChange(close, false);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("scroll", close, true);
    return () => {
      stop?.();
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("scroll", close, true);
    };
  }, [link, editor, close]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!link || !el) return;
    const end = editor.prosemirrorView!.coordsAtPos(link.to);
    const above = end.bottom + 6 + el.offsetHeight > innerHeight - 8;
    setAt({
      left: Math.max(8, Math.min(end.left, innerWidth - el.offsetWidth - 8)),
      top: above ? end.top - 6 - el.offsetHeight : end.bottom + 6,
    });
  }, [link, editor]);

  if (!link) return null;
  return createPortal(
    <div ref={ref} className="kv-slash kv-paste-menu" role="listbox" aria-label="Paste as" style={{ ...at, visibility: at ? "visible" : "hidden" }}>
      <div className="kv-slash-label">Paste as</div>
      {options.map((o, i) => (
        <div
          key={o.label}
          role="option"
          aria-selected={i === index}
          className={`kv-slash-item${i === index ? " is-selected" : ""}`}
          onMouseDown={(e) => e.preventDefault()}
          onMouseEnter={() => setIndex(i)}
          onClick={() => choose(i)}
        >
          <span className="kv-slash-title">{o.label}</span>
        </div>
      ))}
    </div>,
    document.body,
  );
}
