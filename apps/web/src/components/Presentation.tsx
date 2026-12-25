import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, X } from "lucide-react";

// ── Presentation mode ────────────────────────────────────────────────────────
// A page as slides (slides.ts), over the whole window: arrows, Space, a click
// or a swipe move, Esc leaves.

export function Presentation({ slides, start, onClose }: { slides: HTMLElement[]; start: number; onClose: () => void }) {
  const [at, setAt] = useState(start);
  const stage = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const touch = useRef<number | null>(null);
  const go = useCallback((by: number) => setAt((i) => Math.min(slides.length - 1, Math.max(0, i + by))), [slides.length]);

  // As big as fits, down to the page's own size; what's longer scrolls.
  useLayoutEffect(() => {
    const el = stage.current!;
    const slide = slides[at]!;
    el.replaceChildren(slide);
    el.scrollTop = 0;
    const fit = () => {
      const most = Math.min(2.2, Math.max(1, innerWidth / 860));
      for (let zoom = most; ; zoom -= 0.1) {
        slide.style.zoom = String(Math.max(1, zoom));
        if (zoom <= 1 || el.scrollHeight <= el.clientHeight + 1) break;
      }
    };
    fit();
    // Pictures take their space once they've loaded.
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    const imgs = [...slide.querySelectorAll("img")];
    imgs.forEach((i) => i.addEventListener("load", fit));
    return () => {
      watch.disconnect();
      imgs.forEach((i) => i.removeEventListener("load", fit));
    };
  }, [at, slides]);

  useEffect(() => {
    root.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const by = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, " ": e.shiftKey ? -1 : 1, Enter: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1, Backspace: -1, Home: -Infinity, End: Infinity }[e.key];
      if (e.key !== "Escape" && by === undefined) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") onClose();
      else go(by!);
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [go, onClose]);

  return createPortal(
    <div
      ref={root}
      className="kv-present"
      role="dialog"
      aria-modal="true"
      aria-label="Presentation"
      tabIndex={-1}
      onClick={(e) => {
        if (!(e.target as Element).closest("a, button, video, audio, iframe, summary")) go(1);
      }}
      onTouchStart={(e) => (touch.current = e.touches[0]!.clientX)}
      onTouchEnd={(e) => {
        const moved = e.changedTouches[0]!.clientX - (touch.current ?? 0);
        if (Math.abs(moved) < 50) return;
        e.preventDefault(); // or it would count as a tap too
        go(moved < 0 ? 1 : -1);
      }}
    >
      <div ref={stage} className="kv-present-stage" />
      <div className="kv-present-bar">
        <button type="button" className="icon-btn" title="Previous" aria-label="Previous slide" disabled={at === 0} onClick={() => go(-1)}>
          <ChevronLeft size={18} />
        </button>
        <span aria-live="polite">
          {at + 1} / {slides.length}
        </span>
        <button type="button" className="icon-btn" title="Next" aria-label="Next slide" disabled={at === slides.length - 1} onClick={() => go(1)}>
          <ChevronRight size={18} />
        </button>
        <button type="button" className="icon-btn" title="Exit (Esc)" aria-label="Exit" onClick={onClose}>
          <X size={18} />
        </button>
      </div>
    </div>,
    document.body,
  );
}
