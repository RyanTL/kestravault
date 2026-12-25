import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** A small menu under what opened it, kept on screen; a click elsewhere or Escape closes it. `align`: which edges line up. */
export function PopMenu(props: { anchor: DOMRect; onClose: () => void; children: ReactNode; align?: "left" | "right"; className?: string }) {
  const { anchor, onClose, align } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>();
  useLayoutEffect(() => {
    const el = ref.current!;
    setPos({
      left: Math.max(8, Math.min(align === "left" ? anchor.left : anchor.right - el.offsetWidth, innerWidth - el.offsetWidth - 8)),
      top: Math.max(8, Math.min(anchor.bottom + 4, innerHeight - el.offsetHeight - 8)),
    });
  }, [anchor, align]);
  useEffect(() => {
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("mousedown", onDown, true);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("mousedown", onDown, true);
      removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  return createPortal(
    <div ref={ref} className={`popover page-menu${props.className ? ` ${props.className}` : ""}`} style={{ ...pos, visibility: pos ? "visible" : "hidden" }}>
      {props.children}
    </div>,
    document.querySelector(".app") ?? document.body,
  );
}
