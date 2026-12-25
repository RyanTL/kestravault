import { useContext, useEffect, useRef } from "react";
import { createReactBlockSpec } from "@blocknote/react";
import { defaultProps } from "@blocknote/core";
import { revealBlock } from "../reveal";
import { useHeadings } from "./headings";
import type { Editor } from "./schema";
import { SyncedHostContext } from "./syncedHost";

// table of contents: a block that lists the page's headings, each
// under the bigger one it follows. A click goes to it. It holds nothing itself.

function TableOfContentsView({ editor }: { editor: Editor }) {
  // In a synced block it lists the page it's shown on.
  const host = useContext(SyncedHostContext);
  const page = host?.editor ?? editor;
  const headings = useHeadings(page);
  const ref = useRef<HTMLElement>(null);
  // A click on a line goes to the heading; the editor would select the block with it.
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
  return (
    <nav ref={ref} className="kv-toc" aria-label="Table of contents" contentEditable={false}>
      {headings.length === 0 && <span className="kv-toc-empty">Add headings to create a table of contents.</span>}
      {headings.map((h) => (
        <a
          key={h.id}
          href={host ? `/p/${host.pageId}#${h.id}` : undefined}
          draggable={false}
          style={{ paddingLeft: 2 + h.depth * 24 }}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey) return; // a new tab, as any link
            e.preventDefault();
            revealBlock(page.domElement, h.id, "start");
          }}
        >
          <span>{h.text}</span>
        </a>
      ))}
    </nav>
  );
}

export const TableOfContents = createReactBlockSpec(
  {
    type: "tableOfContents",
    propSchema: { textColor: defaultProps.textColor, backgroundColor: defaultProps.backgroundColor },
    content: "none",
  },
  {
    render: ({ editor }) => <TableOfContentsView editor={editor as unknown as Editor} />,
    toExternalHTML: () => <p>[TOC]</p>,
  },
);
