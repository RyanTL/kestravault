import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileText, Table } from "lucide-react";
import { api } from "../api";
import { useDirectory } from "../directory";
import { closePartialMarkdown } from "../editor/partialMarkdown";
import { isTouch } from "../mobile";
import { pageTitle } from "../store";
import { PageIcon } from "./PageIcon";

const AiBlockPreview = lazy(() => import("../editor/AiBlockPreview").then((m) => ({ default: m.AiBlockPreview })));

// ── Page preview ─────────────────────────────────────────────────────────────
// Resting the mouse on a link to a page (a mention, a sub-page's row, a link in
// the text, the chat or a comment) shows a card with its first lines, as in
//. It listens on the document, so it works wherever such a link is, and
// goes away as soon as the mouse leaves or anything else happens.

/** How long the mouse rests on a link first. */
const DELAY = 450;

interface Shown {
  id: string;
  /** The piece of the link under the mouse: a link can wrap over two lines. */
  at: DOMRect;
}

/** The page a link goes to, for the element under the mouse. */
function linkUnder(target: EventTarget | null): { el: Element; id: string } | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest("[data-preview-page], a[href]");
  if (!el) return null;
  const marked = el.getAttribute("data-preview-page");
  if (marked) return { el, id: marked };
  if (!URL.canParse((el as HTMLAnchorElement).href)) return null;
  const url = new URL((el as HTMLAnchorElement).href);
  const id = url.origin === location.origin ? /^\/p\/([\w-]+)$/.exec(url.pathname)?.[1] : undefined;
  return id ? { el, id } : null;
}

export function PagePreview({ theme }: { theme: "light" | "dark" }) {
  const [shown, setShown] = useState<Shown | null>(null);

  useEffect(() => {
    if (isTouch()) return;
    let over: Element | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hide = () => {
      clearTimeout(timer);
      setShown(null);
    };
    const onOver = (e: PointerEvent) => {
      const link = e.pointerType === "mouse" && !e.buttons ? linkUnder(e.target) : null;
      if ((link?.el ?? null) === over) return;
      over = link?.el ?? null;
      hide();
      if (!link) return;
      const { clientY } = e;
      timer = setTimeout(() => {
        if (!link.el.isConnected) return;
        const at = [...link.el.getClientRects()].find((r) => clientY >= r.top && clientY <= r.bottom);
        setShown({ id: link.id, at: at ?? link.el.getBoundingClientRect() });
      }, DELAY);
    };
    const onOut = (e: PointerEvent) => {
      if (e.relatedTarget) return; // still in the window: onOver sees where it went
      over = null;
      hide();
    };
    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerout", onOut);
    const others = ["pointerdown", "keydown", "wheel", "scroll", "dragstart"];
    for (const type of others) document.addEventListener(type, hide, { capture: true, passive: true });
    window.addEventListener("blur", hide);
    window.addEventListener("popstate", hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerout", onOut);
      for (const type of others) document.removeEventListener(type, hide, { capture: true });
      window.removeEventListener("blur", hide);
      window.removeEventListener("popstate", hide);
    };
  }, []);

  return shown && <Card key={shown.id} {...shown} theme={theme} />;
}

function Card({ id, at, theme }: Shown & { theme: "light" | "dark" }) {
  const { pages, ws } = useDirectory();
  const [text, setText] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const above = at.bottom + 290 > innerHeight && at.top > innerHeight - at.bottom;
  const [left, setLeft] = useState(at.left);
  const page = pages.get(id) ?? ws?.archived.find((p) => p.id === id);

  useEffect(() => {
    let live = true;
    api.get<{ markdown: string }>(`/api/pages/${id}/preview`).then(
      (r) => live && setText(closePartialMarkdown(r.markdown)),
      () => undefined, // the title is still worth showing
    );
    return () => {
      live = false;
    };
  }, [id]);
  useLayoutEffect(() => {
    if (ref.current) setLeft(Math.max(8, Math.min(at.left, innerWidth - ref.current.offsetWidth - 8)));
  }, [at]);

  if (!page) return null;
  const parent = page.parentId ? pages.get(page.parentId) : undefined;
  return createPortal(
    <div
      ref={ref}
      className="page-preview"
      role="tooltip"
      style={above ? { left, bottom: innerHeight - at.top + 6 } : { left, top: at.bottom + 6 }}
    >
      <div className="page-preview-icon">
        <PageIcon
          icon={page.icon}
          size={page.icon ? 30 : 24}
          fallback={page.isDatabase ? <Table size={24} strokeWidth={1.5} /> : <FileText size={24} strokeWidth={1.5} />}
        />
      </div>
      {parent && <div className="page-preview-parent">{pageTitle(parent)}</div>}
      <div className="page-preview-title">{pageTitle(page)}</div>
      {text && (
        <div className="page-preview-body">
          <Suspense fallback={null}>
            <AiBlockPreview markdown={text} streaming={false} theme={theme} />
          </Suspense>
        </div>
      )}
    </div>,
    document.querySelector(".app") ?? document.body,
  );
}
