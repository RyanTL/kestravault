import { useCallback, useEffect, useRef } from "react";
import type { Page } from "../api";
import type { Workspace } from "../store";
import { mentionWords } from "../editor/mentionWords";
import { hasSavedScroll } from "../pageScroll";
import { hasMention, parseRichTitle, plainTitle, richTitle, type MentionAttrs, type TitlePart } from "../../shared/mention.ts";
import { useMentionField } from "./MentionField";

// ── The page title ───────────────────────────────────────────────────────────
// One line you type in, that can hold @-mentions too ("1:1 with
// @Max @Today", MentionField.tsx). A title with mentions is saved twice over:
// its words as `title` and its tokens as `titleMd` (shared/mention.ts).

const partsOf = (page: Page): TitlePart[] => (page.titleMd ? parseRichTitle(page.titleMd) : page.title ? [page.title] : []);

export function TitleEditor({ page, ws, onEnter, locked }: { page: Page; ws: Workspace; onEnter: () => void; locked?: boolean }) {
  const focused = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const label = useCallback(
    (m: MentionAttrs) => mentionWords({ tree: ws.tree, members: ws.members }, m),
    [ws.tree, ws.members],
  );
  const send = useCallback(
    (parts: TitlePart[]) => {
      clearTimeout(timer.current);
      const title = plainTitle(parts, label).slice(0, 500);
      const titleMd = hasMention(parts) ? richTitle(parts, label) : null;
      if (title === page.title && titleMd === (page.titleMd ?? null)) return;
      // A title without mentions goes as plain text, as it always has.
      void ws.updatePage(page.id, titleMd !== null || page.titleMd ? { title, titleMd } : { title });
    },
    [label, page.id, page.title, page.titleMd, ws],
  );

  const line = useMentionField({
    initial: () => partsOf(page),
    pageId: page.id,
    iconSize: 30,
    onChange: (parts, how) => {
      clearTimeout(timer.current);
      if (how === "mention") send(parts);
      else timer.current = setTimeout(() => send(parts), 350);
    },
  });

  // The title changed elsewhere (another device, an agent): redraw it, unless it's what's here already (our own save coming back).
  useEffect(() => {
    if (focused.current) return;
    const next = partsOf(page);
    if (JSON.stringify(next) !== JSON.stringify(line.read())) line.redraw(next);
  }, [page.title, page.titleMd]);
  useEffect(() => {
    line.redraw(partsOf(page));
    if (!page.title && !hasSavedScroll(page.id)) line.ref.current?.focus();
  }, [page.id]);

  return (
    <>
      <div
        key={line.version}
        {...line.field}
        {...(locked ? { contentEditable: false } : {})}
        className={`page-title page-title-editor${line.empty ? " is-empty" : ""}`}
        aria-label="Page title"
        data-placeholder="New page"
        onFocus={() => (focused.current = true)}
        onBlur={() => {
          focused.current = false;
          line.closeMenu();
          send(line.read());
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || line.onKeyDown(e)) return;
          if (e.key === "Enter" || e.key === "ArrowDown") {
            e.preventDefault();
            send(line.read());
            onEnter();
          }
          // A title has no bold or italic.
          if ((e.metaKey || e.ctrlKey) && ["b", "i", "u"].includes(e.key.toLowerCase())) e.preventDefault();
        }}
      >
        {line.children}
      </div>
      {line.menu}
    </>
  );
}
