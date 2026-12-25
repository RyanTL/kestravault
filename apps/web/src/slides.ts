// ── Pages out of the app: slides and paper ───────────────────────────────────
// Presentation mode and Export to PDF both show a page as it looks now, without
// what's there to edit it: a still copy of what's on screen.

/** Show this page as slides, from the one with this block when there's one. */
export const PRESENT = "kv-present";
export const present = (pageId: string, blockId?: string): void => void dispatchEvent(new CustomEvent(PRESENT, { detail: { pageId, blockId } }));

export interface Line {
  type: string;
  level?: number;
}

/**
 * Where a page breaks into slides: at its dividers, which aren't shown
 * themselves; without any, before each of its biggest headings. The first
 * slide has the title and what comes before that. Gives the lines of each.
 */
export function slidesOf(lines: Line[]): number[][] {
  const byDivider = lines.some((l) => l.type === "divider");
  const top = Math.min(...lines.map((l) => (l.type === "heading" ? (l.level ?? 1) : Infinity)));
  const slides: number[][] = [[]];
  lines.forEach((l, i) => {
    if (byDivider ? l.type === "divider" : l.type === "heading" && l.level === top) slides.push([]);
    if (l.type !== "divider") slides.at(-1)!.push(i);
  });
  // Two dividers in a row, or one at the end, make no empty slide.
  return slides.filter((s, i) => i === 0 || s.length);
}

const TOOLS = ".page-head-tools, .page-cover-tools, .page-backlinks, .page-discussion, .comments-layer, .db-tools, .db-new-split, .db-add-row, .kv-block-comments, .ProseMirror-widget, .ProseMirror-gapcursor";

/** A copy that nothing can be done with: what a canvas shows and what's typed in fields come along, tools don't. */
export function still(el: HTMLElement): HTMLElement {
  const copy = el.cloneNode(true) as HTMLElement;
  const [from, to] = [el.querySelectorAll("canvas"), copy.querySelectorAll("canvas")];
  from.forEach((canvas, i) => {
    const img = document.createElement("img");
    try {
      img.src = canvas.toDataURL();
    } catch {
      return; // drawn from another site: it can't be copied
    }
    img.className = canvas.className;
    img.style.cssText = canvas.style.cssText;
    to[i]!.replaceWith(img);
  });
  const typed = el.querySelectorAll("textarea");
  copy.querySelectorAll("textarea").forEach((field, i) => {
    const div = document.createElement("div");
    div.className = field.className;
    div.textContent = typed[i]!.value;
    field.replaceWith(div);
  });
  for (const e of [copy, ...copy.querySelectorAll<HTMLElement>("[contenteditable], [id]")]) {
    e.removeAttribute("contenteditable");
    e.removeAttribute("id");
  }
  copy.querySelectorAll(TOOLS).forEach((e) => e.remove());
  return copy;
}

export const linesOf = (article: HTMLElement): HTMLElement[] => {
  const group = article.querySelector(".kv-editor .bn-editor > .bn-block-group");
  return group ? ([...group.children].filter((e) => e.classList.contains("bn-block-outer")) as HTMLElement[]) : [];
};
const lineOf = (el: HTMLElement): Line => {
  const content = el.querySelector<HTMLElement>(".bn-block-content");
  return { type: content?.dataset.contentType ?? "paragraph", level: Number(content?.dataset.level ?? 1) };
};

/** The page's slides, each inside the same elements as on the page so it looks the same, and which one a block is on. */
export function buildSlides(article: HTMLElement, blockId?: string): { slides: HTMLElement[]; start: number } {
  const lines = linesOf(article);
  const parts = slidesOf(lines.map(lineOf));
  const last = parts[0]!.at(-1);
  // The empty line pages end with isn't worth a slide's space.
  if (last !== undefined && !lines[last]!.textContent?.trim() && !lines[last]!.querySelector("img, video, iframe, svg, canvas")) parts[0]!.pop();
  const chain: HTMLElement[] = [];
  for (let e = lines[0]?.parentElement; e && e !== article; e = e.parentElement) chain.push(e);
  const head = article.querySelector<HTMLElement>(".page-head");
  const slides = parts.map((part, i) => {
    let body = document.createElement("div");
    body.append(...part.map((at) => still(lines[at]!)));
    for (const e of chain) {
      const around = e.cloneNode(false) as HTMLDivElement;
      around.removeAttribute("contenteditable");
      around.append(...(body.className ? [body] : body.childNodes));
      body = around;
    }
    const slide = article.cloneNode(false) as HTMLElement;
    slide.classList.add("is-full", "kv-slide");
    if (i === 0) {
      slide.classList.add("is-first");
      if (head) slide.append(still(head));
    }
    if (part.length) slide.append(body);
    return slide;
  });
  const on = blockId ? lines.findIndex((l) => l.querySelector(`[data-id="${CSS.escape(blockId)}"]`) || l.dataset.id === blockId) : -1;
  let start = parts.findIndex((p) => p.includes(on));
  // From a divider: the slide it begins.
  if (on >= 0 && start < 0) start = parts.findIndex((p) => (p[0] ?? -1) > on);
  return { slides, start: Math.max(0, start) };
}

/** Puts the page on paper by itself, in light colors, for as long as the print dialog needs it. */
export function printing(article: () => HTMLElement | null): () => void {
  let paper: HTMLElement | null = null;
  let theme: string | undefined;
  const before = () => {
    const page = article();
    if (!page || paper) return;
    paper = document.createElement("div");
    paper.className = "kv-print";
    const cover = page.parentElement?.querySelector<HTMLElement>(":scope > .page-cover");
    if (cover) paper.append(still(cover));
    paper.append(still(page));
    paper.querySelectorAll("[data-color-scheme]").forEach((e) => e.setAttribute("data-color-scheme", "light"));
    document.body.append(paper);
    theme = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = "light";
  };
  const after = () => {
    if (!paper) return;
    paper.remove();
    paper = null;
    if (theme === undefined) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
  };
  addEventListener("beforeprint", before);
  addEventListener("afterprint", after);
  return () => {
    after();
    removeEventListener("beforeprint", before);
    removeEventListener("afterprint", after);
  };
}
