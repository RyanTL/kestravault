import { useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { isTouch } from "../mobile";

const MIN_WIDTH = 220;
const MIN_HEIGHT = 80;

interface Size {
  width?: number;
  height?: number;
}

/** The marks on the sides of a frame that make it narrower or taller (`.kv-embed-grip`), for a mouse, and its size while one is dragged. `room` is how wide it can get: as wide as what it's in. */
export function useResize(box: RefObject<HTMLElement | null>, onResize: (size: Size) => void, room?: () => number): { size: Size | null; grips: (tall: boolean) => ReactNode } {
  const [size, setSize] = useState<Size | null>(null);

  const drag = (side: "left" | "right" | "bottom") => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button || !box.current) return;
    e.preventDefault();
    e.stopPropagation();
    const start = box.current.getBoundingClientRect();
    const most = room?.() ?? box.current.parentElement!.clientWidth;
    const { clientX, clientY, currentTarget: grip, pointerId } = e;
    let now: Size = {};
    grip.setPointerCapture(pointerId);
    const move = (m: PointerEvent) => {
      // It's centered, so each side moves by the same.
      const by = (m.clientX - clientX) * (side === "left" ? -2 : 2);
      now = side === "bottom" ? { height: Math.round(Math.max(MIN_HEIGHT, start.height + m.clientY - clientY)) } : { width: Math.round(Math.max(MIN_WIDTH, Math.min(start.width + by, most))) };
      setSize(now);
    };
    const done = (end: PointerEvent) => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", done);
      grip.removeEventListener("pointercancel", done);
      setSize(null);
      if (end.type === "pointercancel") return;
      // All the way out is "as wide as the page", whatever that comes to be.
      if (now.width !== undefined) onResize({ width: now.width >= most - 4 ? 0 : now.width });
      else if (now.height !== undefined) onResize({ height: now.height });
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", done);
    grip.addEventListener("pointercancel", done);
  };

  const grips = (tall: boolean) =>
    !isTouch() && (
      <>
        <span className="kv-embed-grip is-left" onPointerDown={drag("left")} />
        <span className="kv-embed-grip is-right" onPointerDown={drag("right")} />
        {tall && <span className="kv-embed-grip is-bottom" onPointerDown={drag("bottom")} />}
      </>
    );
  return { size, grips };
}
