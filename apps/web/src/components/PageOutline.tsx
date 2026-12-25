import { useEffect, useRef, useState, type RefObject } from "react";
import type { Editor } from "../editor/schema";
import type { PageHeading } from "../editor/headings";
import { revealBlock } from "../reveal";

// outline at the right edge of a page with two or more headings: a
// short line for each, the one you're reading brighter. Hovering it (or
// reaching it with Tab) opens the headings' names; a click goes to one.

/** How far down the window a heading can be and still be the one you're reading. */
const READING = 120;

export function PageOutline({ editor, headings, scroller }: { editor: Editor; headings: PageHeading[]; scroller: RefObject<HTMLElement | null> }) {
  const [active, setActive] = useState<string | null>(null);
  const picked = useRef<{ id: string; at: number } | null>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const root = editor.domElement;
      if (!root) return;
      // The one just clicked stays the one, even where the page can't scroll far enough to it.
      if (picked.current && performance.now() - picked.current.at < 1000) return setActive(picked.current.id);
      const from = el.getBoundingClientRect().top + READING;
      let now = headings[0]?.id ?? null;
      for (const h of headings) {
        const block = root.querySelector(`.bn-block-outer[data-id="${CSS.escape(h.id)}"]`);
        if (!block || block.getBoundingClientRect().top > from) break;
        now = h.id;
      }
      setActive(now);
    };
    const onScroll = () => void (frame ||= requestAnimationFrame(read));
    read();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll", onScroll);
    };
  }, [editor, headings, scroller]);

  return (
    <nav
      className="page-outline"
      aria-label="Table of contents"
      tabIndex={0}
      onPointerEnter={() => list.current?.querySelector(".is-active")?.scrollIntoView({ block: "nearest" })}
    >
      <div className="page-outline-lines" aria-hidden="true">
        {headings.map((h) => (
          <span key={h.id} className={h.id === active ? "is-active" : undefined} style={{ width: Math.max(4, 16 - h.depth * 4) }} />
        ))}
      </div>
      <div className="page-outline-card" ref={list}>
        {headings.map((h) => (
          <button
            key={h.id}
            className={h.id === active ? "is-active" : undefined}
            style={{ paddingLeft: 10 + h.depth * 12 }}
            onMouseDown={(e) => e.preventDefault()} // the cursor stays where it was
            onClick={() => {
              picked.current = { id: h.id, at: performance.now() };
              setActive(h.id);
              revealBlock(editor.domElement, h.id, "start");
            }}
          >
            <span>{h.text}</span>
          </button>
        ))}
      </div>
    </nav>
  );
}
