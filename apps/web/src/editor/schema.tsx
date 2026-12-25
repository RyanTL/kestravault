import {
  BlockNoteSchema,
  createHeadingBlockSpec,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultProps,
  defaultStyleSpecs,
} from "@blocknote/core";
import { useEffect, useRef } from "react";
import { createReactBlockSpec } from "@blocknote/react";
import { TableOfContents } from "./TableOfContents";
import { Breadcrumb } from "./Breadcrumb";
import { FileText, Table } from "lucide-react";
import { useDirectory } from "../directory";
import { DatabaseView } from "../database/DatabaseView";
import { PageIcon } from "../components/PageIcon";
import { pageTitle } from "../store";
import { trashedLine, useTrashed } from "../trashed";
import { InTrash, Mention } from "./Mention";
import { columnBlocks } from "./columns";
import { tabBlocks } from "./Tabs";
import { Equation, InlineEquation } from "./Equation";
import { htmlBlockSpec } from "./HtmlBlock";
import { Bookmark, Embed, LinkMention } from "./LinkBlocks";
import { buttonBlockSpec } from "./Button";
import { syncedBlockSpec } from "./SyncedBlock";
import { suggestStyles } from "./suggestStyles";

// ── Custom blocks ────────────────────────────────────────────────────────────
// Beyond BlockNote's defaults (paragraph, headings, lists, to-do, toggle,
// quote, code, table, image/video/audio/file, divider) we add the most
//-ish blocks:
//
//   • pageLink — a sub-page, or a link to a page already in the workspace
// ("Link to page" in the slash menu). In a page *is* a block; here
//     the page record lives in the sidebar tree and this block is its handle.
//   • callout  — an emoji + tinted box.
//   • database — an inline database: the rows/schema live on a child database
//     page; this block renders its views in place. With a linkId it's a linked
//     view of a database that lives elsewhere ("Linked view of database"):
//     that database's rows, through views the block has of its own.
//   • columnList / column — blocks side by side (columns.ts).
//   • tabs / tab — several sets of blocks in one place, one showing at a time (Tabs.tsx).
//   • tableOfContents — the page's headings (TableOfContents.tsx).
//   • breadcrumb — the path to the page (Breadcrumb.tsx).
//   • equation — TeX on a line of its own (Equation.tsx).
//   • bookmark / embed — a link as a card, or the site itself (LinkBlocks.tsx).
//   • button — runs its steps when it's clicked (Button.tsx).
//   • syncedBlock — content that shows on several pages (SyncedBlock.tsx).

function PageLinkView({ pageId }: { pageId: string }) {
  const { pages, navigate, ws } = useDirectory();
  const here = pages.get(pageId);
  const trashed = useTrashed(here ? null : pageId);
  const page = here ?? trashed?.page;
  const missing = !page;
  return (
    <div
      className={`kv-pagelink${missing ? " is-missing" : ""}`}
      contentEditable={false}
      onClick={() => here && navigate(`/p/${here.id}`)}
      role="link"
      data-preview-page={here?.id}
      title={trashed ? trashedLine(trashed, (by) => ws?.members.find((m) => m.id === by)?.name) : undefined}
    >
      <span className="kv-pagelink-icon">
        <PageIcon
          icon={page?.icon}
          size={16}
          fallback={page?.isDatabase ? <Table size={16} strokeWidth={1.6} /> : <FileText size={16} strokeWidth={1.6} />}
        />
      </span>
      {/* An untitled page reads "New page" here as in the sidebar. */}
      <span className="kv-pagelink-title">{missing ? (trashed === null ? "Page not found" : "…") : pageTitle(page)}</span>
      {trashed && <InTrash />}
    </div>
  );
}

export const PageLink = createReactBlockSpec(
  {
    type: "pageLink",
    propSchema: { pageId: { default: "" } },
    content: "none",
  },
  {
    render: ({ block }) => <PageLinkView pageId={block.props.pageId} />,
    toExternalHTML: ({ block }) => <a href={`/p/${block.props.pageId}`}>Page</a>,
  },
);

function DatabaseBlockView({ pageId, linkId, onUse }: { pageId: string; linkId: string; onUse: () => void }) {
  const { ws, user, navigate } = useDirectory();
  const ref = useRef<HTMLDivElement>(null);
  const use = useRef(onUse);
  use.current = onUse;
  // ProseMirror turns a mousedown anywhere in an uneditable block into a
  // selection of the whole block (the blue overlay). Inside a database a click
  // means "use the table", so stop it here; the block is still selectable with
  // the keyboard or its drag handle. (Outside-click listeners use the capture
  // phase, so menus elsewhere still close.)
  //
  // Stopping the event isn't enough when the page had focus: the browser's own
  // mousedown would still move the page's caret into the table, and ProseMirror
  // reads that caret as a block selection too. So, except on fields (which need
  // the default to place their caret) and draggable cards, cancel the default
  // and take focus off whatever had it, the way a click normally would.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onMouseDown = (e: MouseEvent) => {
      e.stopPropagation();
      const target = e.target as HTMLElement;
      if (target.isContentEditable || target.closest("input, textarea, select, [draggable='true']")) return;
      e.preventDefault();
      const active = document.activeElement;
      if (active instanceof HTMLElement && !active.contains(target)) active.blur();
      if (el.closest(".ProseMirror-selectednode")) use.current();
    };
    el.addEventListener("mousedown", onMouseDown);
    return () => el.removeEventListener("mousedown", onMouseDown);
  }, [ws, user]);
  if (!ws || !user) return null;
  return (
    // Keep pointer and key events inside the database UI away from ProseMirror.
    <div ref={ref} className="kv-database" contentEditable={false} onKeyDown={(e) => e.stopPropagation()}>
      <DatabaseView databaseId={pageId} linkId={linkId || undefined} ws={ws} user={user} inline onNavigate={navigate} />
    </div>
  );
}

export const DatabaseBlock = createReactBlockSpec(
  {
    type: "database",
    propSchema: { pageId: { default: "" }, linkId: { default: "" } },
    content: "none",
  },
  {
    render: ({ block, editor }) => (
      <DatabaseBlockView
        pageId={block.props.pageId}
        linkId={block.props.linkId}
        // Clicking into a database that was selected as a block (its drag
        // handle, arrow keys) drops that selection, as a click on text would.
        onUse={() => {
          const next = editor.getNextBlock(block);
          const prev = editor.getPrevBlock(block);
          if (next) editor.setTextCursorPosition(next, "start");
          else if (prev) editor.setTextCursorPosition(prev, "end");
          // Moving the cursor focuses the page; the click is the table's.
          editor.prosemirrorView.dom.blur();
        }}
      />
    ),
    toExternalHTML: ({ block }) => <a href={`/p/${block.props.pageId}`}>Database</a>,
  },
);

const CALLOUT_EMOJIS = ["💡", "⚠️", "✅", "📌", "🔥", "❓"];

export const Callout = createReactBlockSpec(
  {
    type: "callout",
    propSchema: {
      backgroundColor: defaultProps.backgroundColor,
      textColor: defaultProps.textColor,
      emoji: { default: "💡" },
    },
    content: "inline",
  },
  {
    render: ({ block, editor, contentRef }) => (
      <div className="kv-callout">
        <button
          className="kv-callout-emoji"
          contentEditable={false}
          title="Change icon"
          onClick={() => {
            const i = CALLOUT_EMOJIS.indexOf(block.props.emoji);
            editor.updateBlock(block, {
              props: { emoji: CALLOUT_EMOJIS[(i + 1) % CALLOUT_EMOJIS.length] },
            });
          }}
        >
          {/* An emoji, or a Lucide icon from an import ("lucide:Users:gray"). */}
          <PageIcon icon={block.props.emoji} size={20} />
        </button>
        <div className="kv-callout-body" ref={contentRef} />
      </div>
    ),
  },
);

/** The heading levels the editor offers (has four). The server clamps Markdown headings to the same. */
export const HEADING_LEVELS = [1, 2, 3, 4] as const;
const DEEPEST_HEADING = 4 satisfies (typeof HEADING_LEVELS)[number];

// BlockNote's heading parses <h5>/<h6> (pasted HTML, or Markdown's ##### and
// ######) as levels 5 and 6 whatever `levels` says, so those become a 4 here.
const headingSpec = createHeadingBlockSpec({ levels: HEADING_LEVELS });
const parseHeading = headingSpec.implementation.parse;
const Heading: typeof headingSpec = {
  ...headingSpec,
  implementation: {
    ...headingSpec.implementation,
    parse: parseHeading
      ? (el) => {
          const props = parseHeading(el);
          return props?.level !== undefined && props.level > DEEPEST_HEADING ? { ...props, level: DEEPEST_HEADING } : props;
        }
      : undefined,
  },
};

export const schema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    // Four heading sizes. A heading 5 or 6 saved before this
    // still opens (and shows at heading 4's size).
    heading: Heading,
    pageLink: PageLink(),
    callout: Callout(),
    database: DatabaseBlock(),
    ...columnBlocks,
    ...tabBlocks,
    equation: Equation(),
    button: buttonBlockSpec,
    syncedBlock: syncedBlockSpec,
    tableOfContents: TableOfContents(),
    breadcrumb: Breadcrumb(),
    bookmark: Bookmark(),
    embed: Embed(),
    html: htmlBlockSpec,
  },
  // inline @-mentions of a page, a person or a date (Mention.tsx) or of a page elsewhere (LinkBlocks.tsx), and TeX inside a line.
  inlineContentSpecs: { ...defaultInlineContentSpecs, mention: Mention, inlineEquation: InlineEquation, linkMention: LinkMention },
  // Text that's only suggested so far, or suggested to go (suggesting.ts).
  styleSpecs: { ...defaultStyleSpecs, ...suggestStyles },
});

export type Editor = typeof schema.BlockNoteEditor;
export type EditorBlock = typeof schema.Block;
