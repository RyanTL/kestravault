import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Plus } from "lucide-react";
import { api, type DbView, type Page, type Property, type User } from "../api";
import { fileKind, filesOf } from "../../shared/dbfiles.ts";
import { Markdown } from "../components/Markdown";
import { closePartialMarkdown } from "../editor/partialMarkdown";
import { pageTitle } from "../store";
import { PageIcon } from "../components/PageIcon";
import { ValueView } from "./cells";
import { CARD_MIN_WIDTH, cardProperties, showsOnCard } from "./cards";
import type { Row } from "./query";
import type { LinkContext } from "./relation";
import type { RowDrag } from "./useRowDrag";
import type { RowTint } from "./rowTint";

// ── Gallery ──────────────────────────────────────────────────────────────────
// gallery view: a responsive grid of cards, each with a
// preview on top (the row's cover, how its page starts, or the first picture in
// a files property, by the view's card preview), then its icon and
// title, then the view's visible properties. Clicking a card opens the row.

export function GalleryView(props: {
  drag: RowDrag;
  tint: RowTint;
  view: DbView;
  rows: Row[];
  properties: Property[];
  members: User[];
  links: LinkContext;
  /** The workspace's pages, for when a row's page last changed. */
  pages: Page[];
  onOpen: (id: string) => void;
  onNew: () => void;
}) {
  const { view, drag } = props;
  const shown = cardProperties(props.properties, view.config.hidden);
  const { cardPreview, previewProperty } = view.config;
  const preview = cardPreview !== "none";
  const style = { "--card-min": `${CARD_MIN_WIDTH[view.config.cardSize] ?? CARD_MIN_WIDTH.medium}px` } as CSSProperties;
  return (
    <div className={`db-gallery is-${view.config.cardSize}${view.config.fitMedia ? " is-fit" : ""}`} style={style} {...drag.groupAttrs(null)}>
      {props.rows.map((row) => (
        <div
          key={row.id}
          role="link"
          tabIndex={0}
          className={`db-gcard${props.tint(row)} ${drag.dropClass(row.id)}`}
          {...drag.rowAttrs({ rowId: row.id, group: null }, "x")}
          {...drag.gripProps({ rowId: row.id, group: null })}
          {...drag.touchProps({ rowId: row.id, group: null })}
          onClick={() => props.onOpen(row.id)}
          onKeyDown={(e) => e.key === "Enter" && props.onOpen(row.id)}
        >
          {preview && (
            <div className="db-gcard-cover">
              {cardPreview === "content" ? (
                <PageStart id={row.id} updatedAt={props.pages.find((p) => p.id === row.id)?.updatedAt ?? 0} />
              ) : (
                <Picture src={cardPreview === "property" ? filesOf(row.values[previewProperty ?? ""]).find((f) => fileKind(f) === "image")?.url : row.cover} icon={cardPreview === "cover" ? row.icon : null} />
              )}
            </div>
          )}
          <div className="db-gcard-body">
            <div className="db-card-title">
              {row.icon && (
                <span className="db-row-icon">
                  <PageIcon icon={row.icon} size={15} />
                </span>
              )}
              <span className={row.title ? "db-gcard-title" : "db-gcard-title db-untitled"}>{pageTitle(row)}</span>
            </div>
            {shown.map((p) =>
              showsOnCard(p, row.values[p.id]) ? (
                <div key={p.id} className="db-card-prop">
                  <ValueView prop={p} value={row.values[p.id]} members={props.members} links={props.links} rowId={row.id} />
                </div>
              ) : null,
            )}
          </div>
        </div>
      ))}
      <button className={`db-gcard db-gcard-new${preview ? " has-preview" : ""}`} onClick={props.onNew}>
        <Plus size={14} /> New
      </button>
    </div>
  );
}

function Picture({ src, icon }: { src: string | null | undefined; icon?: string | null }) {
  if (src) return <img src={src} alt="" loading="lazy" draggable={false} />;
  if (!icon) return null;
  return (
    <span className="db-gcard-cover-icon">
      <PageIcon icon={icon} size={40} />
    </span>
  );
}

/** How a row's page starts: its first picture if there's one, or its first lines. Read when the card comes into sight. */
function PageStart({ id, updatedAt }: { id: string; updatedAt: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  const [text, setText] = useState("");
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    const watch = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: "200px" });
    watch.observe(el);
    return () => watch.disconnect();
  }, [seen]);
  useEffect(() => {
    if (!seen) return;
    let live = true;
    api.get<{ markdown: string }>(`/api/pages/${id}/preview`).then(
      (r) => live && setText(closePartialMarkdown(r.markdown)),
      () => undefined, // offline: the card is still its title and properties
    );
    return () => {
      live = false;
    };
  }, [id, seen, updatedAt]);
  const picture = /!\[[^\]]*\]\((\S+?)\)/.exec(text)?.[1];
  return (
    <div ref={ref} className="db-gcard-start">
      {picture ? (
        <Picture src={picture} />
      ) : (
        // A picture of the page, not the page: nothing in it can be clicked.
        <div className="db-gcard-text" inert>
          <Markdown text={text} />
        </div>
      )}
    </div>
  );
}
