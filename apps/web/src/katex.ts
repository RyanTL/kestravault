import { useEffect, useSyncExternalStore } from "react";
import type Katex from "katex";

// ── KaTeX, loaded the first time something shows an equation ─────────────────
// It draws the TeX of equations in pages (editor/Equation.tsx) and in chat
// (components/Markdown.tsx). Its files are in the offline copy with the rest.

let katex: typeof Katex | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function load(): Promise<void> {
  loading ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")])
    .then(([m]) => {
      katex = m.default;
      listeners.forEach((l) => l());
    })
    .catch(() => {
      loading = null; // the next equation tries again; until then its TeX shows
    });
  return loading;
}

export type Drawn = { html: string } | { error: string };

/** TeX as HTML. KaTeX builds it from the parsed TeX, with links, images and HTML commands off (`trust`). */
export function draw(lib: typeof Katex, tex: string, display: boolean): Drawn {
  try {
    return { html: lib.renderToString(tex, { displayMode: display, throwOnError: true, trust: false, strict: "ignore", maxSize: 50, maxExpand: 500 }) };
  } catch (err) {
    return { error: (err as Error).message.replace(/^KaTeX parse error: /, "").replace(/[\u0332]/g, "") };
  }
}

/** The equation drawn, or null while KaTeX loads (or when it can't be reached). */
export function useTex(tex: string, display: boolean): Drawn | null {
  const lib = useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => katex,
  );
  const wanted = !!tex.trim();
  useEffect(() => {
    if (wanted && !lib) void load();
  }, [wanted, lib]);
  return lib && wanted ? draw(lib, tex, display) : null;
}
