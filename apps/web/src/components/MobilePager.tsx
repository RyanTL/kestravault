import { Children, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { haptic } from "../mobile";

// The phone home screen's Home / Chats / Inbox, side by side: swipe left or
// right to move between them, the way mobile does. It's a native
// scroll-snap strip, so the page follows your finger with iOS's own momentum;
// the tab pills switch as soon as the next page is more than half in view.

export function MobilePager(props: { index: number; onIndex: (i: number) => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  /** The page the strip is on (or heading to). */
  const at = useRef(props.index);
  /** Set while a tab tap scrolls the strip, so the pages it passes don't count as picks. */
  const gliding = useRef(false);
  const onIndex = useRef(props.onIndex);
  onIndex.current = props.onIndex;

  // Open on the remembered tab, without sliding there.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) el.scrollLeft = props.index * el.clientWidth;
  }, []);

  // A tab tapped: glide to its page.
  useEffect(() => {
    const el = ref.current;
    if (!el || at.current === props.index) return;
    at.current = props.index;
    gliding.current = true;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: props.index * el.clientWidth, behavior: reduce ? "auto" : "smooth" });
  }, [props.index]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onScroll = () => {
      const w = el.clientWidth;
      if (!w) return;
      if (gliding.current) {
        if (Math.abs(el.scrollLeft - at.current * w) < 2) gliding.current = false;
        return;
      }
      const i = Math.round(el.scrollLeft / w);
      if (i !== at.current && i >= 0 && i < el.children.length) {
        at.current = i;
        haptic("selection");
        onIndex.current(i);
      }
    };
    // A finger on the strip takes over from a glide still under way.
    const onTouch = () => (gliding.current = false);
    const onEnd = () => (gliding.current = false);
    // Rotating or resizing keeps the same page in view.
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      el.scrollLeft = at.current * width;
    });
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("touchstart", onTouch, { passive: true });
    el.addEventListener("scrollend", onEnd);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("touchstart", onTouch);
      el.removeEventListener("scrollend", onEnd);
      ro.disconnect();
    };
  }, []);

  return (
    <div className="m-pager" ref={ref}>
      {Children.map(props.children, (child) => (
        <div className="m-page">{child}</div>
      ))}
    </div>
  );
}
