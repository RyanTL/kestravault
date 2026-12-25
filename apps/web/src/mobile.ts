import { useEffect, useState, type MouseEvent as ReactMouseEvent, type TouchEvent as ReactTouchEvent } from "react";

// Touch screens (iPhone, iPad, the iOS app): no hover, a finger for a pointer.
// Here the editor drops its drag handles and floating toolbar for a bar that
// sits on top of the on-screen keyboard, the way mobile does.

const TOUCH_QUERY = "(hover: none) and (pointer: coarse)";

export const isTouch = () => matchMedia(TOUCH_QUERY).matches;

export function useIsTouch(): boolean {
  const [touch, setTouch] = useState(isTouch);
  useEffect(() => {
    const mq = matchMedia(TOUCH_QUERY);
    const onChange = () => setTouch(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return touch;
}

/** True while the on-screen keyboard is up. */
export function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(() => "keyboard" in document.documentElement.dataset);
  useEffect(() => {
    const onChange = () => setOpen("keyboard" in document.documentElement.dataset);
    addEventListener(KEYBOARD_EVENT, onChange);
    return () => removeEventListener(KEYBOARD_EVENT, onChange);
  }, []);
  return open;
}

const KEYBOARD_EVENT = "kv-keyboard";

/**
 * Follows the on-screen keyboard. iOS doesn't shrink the page for it: the
 * keyboard covers the bottom of the layout and Safari pans the view to keep
 * the caret visible, which drags the header off screen. So while it's up,
 * `<html data-keyboard>` is set and `--vv-top` / `--vv-h` describe the part of
 * the screen you can still see; the CSS pins the app to exactly that box, and
 * the keyboard toolbar sits on its bottom edge.
 */
export function trackKeyboard() {
  const vv = window.visualViewport;
  if (!vv || !isTouch()) return;
  const root = document.documentElement;
  let frame = 0;
  const update = () => {
    frame = 0;
    // A pinch-zoom shrinks the visual viewport too; that isn't the keyboard.
    const covered = innerHeight - vv.height * Math.min(1, vv.scale);
    const open = vv.scale < 1.05 && covered > 120 && isTyping(document.activeElement);
    root.style.setProperty("--vv-top", `${Math.max(0, vv.offsetTop)}px`);
    root.style.setProperty("--vv-h", `${vv.height}px`);
    if (open !== "keyboard" in root.dataset) {
      if (open) root.dataset.keyboard = "";
      else delete root.dataset.keyboard;
      dispatchEvent(new Event(KEYBOARD_EVENT));
    }
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };
  vv.addEventListener("resize", schedule);
  vv.addEventListener("scroll", schedule);
  addEventListener("focusin", schedule);
  // Blur can land before the keyboard animates away; check again once it has.
  addEventListener("focusout", () => setTimeout(schedule, 50));
  update();
}

function isTyping(el: Element | null): boolean {
  return !!el?.closest?.(
    "input:not([type=checkbox]):not([type=radio]):not([type=button]), textarea, [contenteditable]:not([contenteditable='false'])",
  );
}

/** Scrolls `el`'s nearest scroll box so `rect` (on screen) sits above the keyboard toolbar. */
export function keepInView(rect: DOMRect | { top: number; bottom: number }, el: Element | null, margin = 72) {
  const scroller = el?.closest(".page-scroll, .rp-scroll, .chat-scroll") as HTMLElement | null;
  if (!scroller) return;
  const box = scroller.getBoundingClientRect();
  if (rect.bottom > box.bottom - margin) scroller.scrollBy({ top: rect.bottom - box.bottom + margin, behavior: "smooth" });
  else if (rect.top < box.top + 8) scroller.scrollBy({ top: rect.top - box.top - 8, behavior: "smooth" });
}

// ── Native touches (the iOS app) ────────────────────────────────────────────

// The app's web view has Capacitor's bridge, also on pages from your server.
type ShellPlugin = { haptic?: (options: { style: string }) => Promise<unknown> };

const HOLD_MS = 450;
const HOLD_SLOP = 8;
// One finger at a time, so the gesture's state can live here (rows are drawn in a loop, where hooks can't go).
let holdTimer = 0;
let holdFired = false;
let holdDown = false;
let holdX = 0;
let holdY = 0;

/** A hold just opened something and the finger that did it is still on the screen. */
export const holdingStill = () => holdDown;

/**
 * Touch and hold, the way mobile opens a row's actions. Spread the
 * result onto the row: a swipe (a scroll) cancels it, and the tap that would
 * follow the release is swallowed so the row doesn't also open.
 */
export function holdProps(onHold: (x: number, y: number) => void) {
  return {
    onTouchStart(e: ReactTouchEvent) {
      clearTimeout(holdTimer);
      holdFired = false;
      if (e.touches.length !== 1) return;
      holdX = e.touches[0]!.clientX;
      holdY = e.touches[0]!.clientY;
      const [x, y] = [holdX, holdY];
      holdTimer = window.setTimeout(() => {
        holdFired = true;
        holdDown = true;
        haptic("medium");
        onHold(x, y);
      }, HOLD_MS);
    },
    onTouchMove(e: ReactTouchEvent) {
      const t = e.touches[0];
      if (t && Math.hypot(t.clientX - holdX, t.clientY - holdY) > HOLD_SLOP) clearTimeout(holdTimer);
    },
    onTouchEnd(e: ReactTouchEvent) {
      clearTimeout(holdTimer);
      holdDown = false;
      if (!holdFired) return;
      e.preventDefault();
      setTimeout(() => (holdFired = false), 500);
    },
    onTouchCancel() {
      clearTimeout(holdTimer);
      holdDown = false;
    },
    onClickCapture(e: ReactMouseEvent) {
      if (!holdFired) return;
      holdFired = false;
      e.stopPropagation();
      e.preventDefault();
    },
  };
}

type HapticWindow = {
  Capacitor?: { Plugins?: { Shell?: ShellPlugin } };
  // The native app (apps/ios-native): its "kv" message handler, see nativeShell.ts.
  webkit?: { messageHandlers?: { kv?: { postMessage: (m: { type: "haptic"; style: string }) => void } } };
};

/** A light tap of the Taptic Engine in the iOS apps; nothing elsewhere. */
export function haptic(style: "light" | "medium" | "selection" | "success" = "light") {
  const w = window as HapticWindow;
  w.webkit?.messageHandlers?.kv?.postMessage({ type: "haptic", style });
  w.Capacitor?.Plugins?.Shell?.haptic?.({ style }).catch(() => {
    /* an older build of the app, without haptics */
  });
}
