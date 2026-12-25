import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from "react";

/** Where a fixed card goes: under what it's for, or above it near the bottom of the window. It follows when either moves or changes size. */
export function useAnchored(anchor: Element, card: RefObject<HTMLElement | null>, gap: number): { top: number; left: number } {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const place = useCallback(() => {
    const r = anchor.getBoundingClientRect();
    const el = card.current;
    if (!el) return;
    const height = el.offsetHeight;
    const above = r.bottom + gap + height > innerHeight - 8 && r.top - gap - height >= 8;
    const top = above ? r.top - gap - height : Math.min(r.bottom + gap, innerHeight - height - 8);
    const left = Math.max(8, Math.min(r.left, innerWidth - el.offsetWidth - 8));
    setPos((p) => (p?.top === top && p.left === left ? p : { top, left }));
  }, [anchor, card, gap]);
  useLayoutEffect(place, [place]);
  useEffect(() => {
    const seen = new ResizeObserver(place);
    seen.observe(anchor);
    if (card.current) seen.observe(card.current);
    addEventListener("scroll", place, true);
    addEventListener("resize", place);
    return () => {
      seen.disconnect();
      removeEventListener("scroll", place, true);
      removeEventListener("resize", place);
    };
  }, [anchor, card, place]);
  return pos ?? { top: -9999, left: -9999 }; // measured off-screen first
}
