import { useCallback, useEffect, useRef } from "react";
import { useCreateBlockNote } from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import { schema, type Editor } from "./schema";
import { markdownBlocks } from "./pageMarkdown";
import { closePartialMarkdown } from "./partialMarkdown";

// ── Live block preview of AI output ──────────────────────────────────────────
// While the AI streams, its Markdown is shown as real blocks — headings, lists,
// to-dos, code, tables — the way Kestra AI draws its draft. The blocks live in
// a private, read-only BlockNote editor inside the AI card, NOT in the page's
// shared Yjs document: collaborators never see (or sync) the half-written
// intermediate states, the page's undo history stays untouched, and nothing
// changes in the page until the user accepts. Accept then inserts the final
// Markdown exactly as before, as one change.
//
// Mid-stream the text is "closed" first (unclosed fences, marks, tables…, see
// partialMarkdown.ts) so it parses into the blocks it is turning into, and
// re-rendered at most every THROTTLE_MS. Once streaming ends the final text is
// rendered as-is, so the preview shows exactly what Accept would insert.

const THROTTLE_MS = 100;

export function AiBlockPreview(props: { markdown: string; streaming: boolean; theme?: "light" | "dark" }) {
  const { markdown, streaming } = props;
  // Its own editor, with the page's schema so blocks parse and look the same.
  const preview = useCreateBlockNote({ schema }) as Editor;
  const wrapRef = useRef<HTMLDivElement>(null);
  const latest = useRef(markdown);
  latest.current = markdown;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastRender = useRef(0);

  const render = useCallback(
    (md: string, partial: boolean) => {
      lastRender.current = Date.now();
      const scroller = wrapRef.current?.closest<HTMLElement>(".ai-card-result");
      const pinned = !scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 24;
      try {
        const text = partial ? closePartialMarkdown(md) : md.trim();
        const blocks = text ? markdownBlocks(preview, text) : [];
        preview.replaceBlocks(preview.document, blocks.length ? blocks : [{ type: "paragraph" }]);
      } catch {
        /* a preview that can't render this text keeps its last good state */
      }
      // Follow the text as it grows, unless the reader scrolled up.
      if (scroller && pinned && partial) scroller.scrollTop = scroller.scrollHeight;
    },
    [preview],
  );

  useEffect(() => {
    if (!streaming) {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      render(markdown, false);
      return;
    }
    if (timer.current) return; // an update is already scheduled; it reads the latest text
    const wait = Math.max(0, THROTTLE_MS - (Date.now() - lastRender.current));
    timer.current = setTimeout(() => {
      timer.current = null;
      render(latest.current, true);
    }, wait);
  }, [markdown, streaming, render]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  return (
    <div className="ai-preview" ref={wrapRef}>
      {!markdown.trim() && <div className="ai-preview-pending">…</div>}
      <div hidden={!markdown.trim()}>
        <BlockNoteView
          editor={preview}
          theme={props.theme}
          editable={false}
          formattingToolbar={false}
          linkToolbar={false}
          slashMenu={false}
          sideMenu={false}
          filePanel={false}
          tableHandles={false}
          emojiPicker={false}
        />
      </div>
    </div>
  );
}
