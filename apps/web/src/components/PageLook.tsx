import { ALargeSmall, MoveHorizontal, TableOfContents } from "lucide-react";
import type { ReactNode } from "react";
import type { Page, PageFont } from "../api";

// ── Appearance & layout ──────────────────────────────────────────────────────
// part of a page's ••• menu: its font, small text, full width and the
// outline at its edge. The first three are the page's own, the same for
// everyone who opens it.

export interface Look {
  font: PageFont;
  smallText: boolean;
  fullWidth: boolean;
}

const chosenHere = (key: string, id: string): boolean => {
  try {
    return !!(JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, boolean>)[id];
  } catch {
    return false;
  }
};
/** How a page looks. One nobody chose for since that's kept with the page looks as this device had it. */
export const lookOf = (page: Page): Look => ({
  font: page.font ?? "default",
  smallText: page.smallText ?? chosenHere("kv-smalltext", page.id),
  fullWidth: page.fullWidth ?? chosenHere("kv-fullwidth", page.id),
});

const FONTS: { id: PageFont; name: string }[] = [
  { id: "default", name: "Default" },
  { id: "serif", name: "Serif" },
  { id: "mono", name: "Mono" },
];

export interface PageLookProps {
  look: Look;
  onLook: (next: Partial<Look>) => void;
  /** The outline at the page's edge; not given where there's none to show. */
  outline?: { on: boolean; toggle: () => void };
}

export function PageLook({ look, onLook, outline }: PageLookProps) {
  const row = (label: string, icon: ReactNode, on: boolean, toggle: () => void) => (
    <button key={label} type="button" className="menu-item" role="switch" aria-checked={on} onClick={toggle}>
      {icon} {label}
      <span className={`kv-switch${on ? " is-on" : ""}`} aria-hidden />
    </button>
  );
  return (
    <div className="page-look">
      <div className="menu-label">Font style</div>
      <div className="page-look-fonts" role="radiogroup" aria-label="Font style">
        {FONTS.map(({ id, name }) => (
          <button key={id} type="button" role="radio" aria-checked={look.font === id} data-font={id} onClick={() => onLook({ font: id })}>
            <span aria-hidden>Ag</span>
            {name}
          </button>
        ))}
      </div>
      <div className="menu-label">Appearance</div>
      <div className="page-look-rows">
        {row("Small text", <ALargeSmall size={15} />, look.smallText, () => onLook({ smallText: !look.smallText }))}
        {row("Full width", <MoveHorizontal size={15} />, look.fullWidth, () => onLook({ fullWidth: !look.fullWidth }))}
        {outline && row("Table of contents", <TableOfContents size={15} />, outline.on, outline.toggle)}
      </div>
    </div>
  );
}
