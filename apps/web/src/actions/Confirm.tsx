import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export interface Ask {
  message: string;
  yes: string;
  no: string;
  answer: (yes: boolean) => void;
  /** Escape, or a click outside; without it, that's a no. */
  dismiss?: () => void;
}

/** "Show confirmation": stops a button until it's answered. */
export function Confirm({ message, yes, no, answer, dismiss }: Ask) {
  const leave = dismiss ?? (() => answer(false));
  const latest = useRef(leave);
  latest.current = leave;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      latest.current();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, []);
  return createPortal(
    <div className="modal-backdrop" onMouseDown={leave} onClick={(e) => e.stopPropagation()}>
      <div className="modal kv-confirm" role="alertdialog" aria-modal="true" aria-label={message} onMouseDown={(e) => e.stopPropagation()}>
        <p>{message}</p>
        <button type="button" className="btn btn-primary" autoFocus onClick={() => answer(true)}>
          {yes}
        </button>
        <button type="button" className="btn btn-outline" onClick={() => answer(false)}>
          {no}
        </button>
      </div>
    </div>,
    document.querySelector(".app") ?? document.body,
  );
}
