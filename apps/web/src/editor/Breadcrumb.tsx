import { Fragment, useContext, useEffect, useRef } from "react";
import { createReactBlockSpec } from "@blocknote/react";
import { PageIcon } from "../components/PageIcon";
import { useDirectory } from "../directory";
import { pageTitle, trailOf } from "../store";
import { SyncedHostContext } from "./syncedHost";

// breadcrumb: a block with the path to the page it's on, as links.
// It holds nothing itself, so it follows renames and moves.

function BreadcrumbView() {
  // In a synced block it's the path of the page it's shown on.
  const host = useContext(SyncedHostContext);
  const { pages, navigate } = useDirectory();
  const ref = useRef<HTMLElement>(null);
  // A click on a page goes to it; the editor would select the block with it.
  useEffect(() => {
    const el = ref.current!;
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0 || !(e.target as Element).closest("a")) return;
      e.preventDefault();
      e.stopPropagation();
    };
    el.addEventListener("mousedown", onDown);
    return () => el.removeEventListener("mousedown", onDown);
  }, []);
  const trail = trailOf(pages, host?.pageId);
  return (
    <nav ref={ref} className="kv-breadcrumb" aria-label="Breadcrumb" contentEditable={false}>
      {trail.length === 0 && <span className="kv-breadcrumb-empty">Breadcrumb</span>}
      {trail.map((p, i) => (
        <Fragment key={p.id}>
          {i > 0 && <span className="kv-breadcrumb-sep">/</span>}
          <a
            href={`/p/${p.id}`}
            draggable={false}
            data-preview-page={i < trail.length - 1 ? p.id : undefined}
            aria-current={i === trail.length - 1 ? "page" : undefined}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey) return; // a new tab, as any link
              e.preventDefault();
              navigate(`/p/${p.id}`);
            }}
          >
            {p.icon && <PageIcon icon={p.icon} size={14} />}
            <span>{pageTitle(p)}</span>
          </a>
        </Fragment>
      ))}
    </nav>
  );
}

export const Breadcrumb = createReactBlockSpec(
  { type: "breadcrumb", propSchema: {}, content: "none" },
  { render: () => <BreadcrumbView />, toExternalHTML: () => <p>{"<breadcrumb/>"}</p> },
);
