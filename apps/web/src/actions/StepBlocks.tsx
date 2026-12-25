import { useCallback, useEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { Selection, TextSelection } from "prosemirror-state";
import { filterSuggestionItems } from "@blocknote/core";
import { en } from "@blocknote/core/locales";
import { FormattingToolbar, FormattingToolbarController, SuggestionMenuController, getFormattingToolbarItems, useCreateBlockNote } from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import { uploadFile } from "../api";
import { useIsTouch } from "../mobile";
import { pasteHandler } from "../importer/paste";
import { EquationShortcut } from "../editor/Equation";
import { atWordStart, itemsOf, laterChoices } from "../editor/mentionMenu";
import { markdownBlocks, toMarkdown } from "../editor/pageMarkdown";
import { schema, type Editor, type EditorBlock } from "../editor/schema";
import { blockItems } from "../editor/slashItems";
import { SlashMenu, byName, type SlashItem } from "../editor/SlashMenu";
import { TableCells, TableTools } from "../editor/TableTools";
import { TabsExtension } from "../editor/Tabs";
import { ToggleShortcut } from "../editor/toggles";
import type { Scope } from "./TokenField";

/**
 * The blocks a button inserts, written in a small editor of their own. They
 * live in the button as Markdown, so nothing of them is on the page until it's
 * clicked.
 */
export function StepBlocks(props: { markdown: string; onChange: (markdown: string) => void; scope: Scope; theme: "light" | "dark"; autoFocus?: boolean }) {
  const { scope } = props;
  const pageId = useRef(scope.pageId);
  pageId.current = scope.pageId;
  const touch = useIsTouch();
  const editor = useCreateBlockNote({
    schema,
    pasteHandler,
    dictionary: { ...en, placeholders: { ...en.placeholders, default: "", emptyDocument: "Write the blocks to insert, or press “/”" } },
    uploadFile: (file: File) => uploadFile(pageId.current, file, file.name),
    extensions: [ToggleShortcut(), EquationShortcut(), TabsExtension(), TableCells()],
    trailingBlock: false,
  } as never) as unknown as Editor;

  const saved = useRef<string | null>(null);
  const save = useRef(props.onChange);
  save.current = props.onChange;
  // What's stored is put in when it opens, or when it changed somewhere else.
  useEffect(() => {
    if (saved.current === props.markdown) return;
    const first = saved.current === null;
    saved.current = props.markdown;
    const blocks = props.markdown.trim() ? markdownBlocks(editor, props.markdown) : [];
    editor.replaceBlocks(editor.document, (blocks.length ? blocks : [{ type: "paragraph" }]) as EditorBlock[]);
    if (first && props.autoFocus) requestAnimationFrame(() => editor.focus());
  }, [editor, props.markdown, props.autoFocus]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const write = () => {
      clearTimeout(timer);
      timer = undefined;
      const markdown = toMarkdown(editor, editor.document as EditorBlock[]).trim();
      if (markdown === saved.current?.trim()) return;
      saved.current = markdown;
      save.current(markdown);
    };
    const off = editor.onChange(() => {
      clearTimeout(timer);
      timer = setTimeout(write, 250);
    });
    return () => {
      if (timer) write();
      off?.();
    };
  }, [editor]);

  const slash = useCallback(async (query: string): Promise<SlashItem[]> => {
    const items = blockItems(editor);
    return query ? byName(filterSuggestionItems(items, query), query) : items;
  }, [editor]);
  const at = useMemo(() => async (query: string) => itemsOf(editor, laterChoices(query, scope.pageId, { ...scope, blocks: true })), [editor, scope]);
  const Toolbar = useMemo(
    () =>
      function StepToolbar() {
        return <FormattingToolbar>{getFormattingToolbarItems()}</FormattingToolbar>;
      },
    [],
  );

  // The browser takes an editor within the page's for part of it: past its
  // first or last line, the arrows would go on into the page.
  const stay = (e: KeyboardEvent) => {
    const view = editor.prosemirrorView;
    const back = e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "Home";
    if (e.target !== view.dom || e.nativeEvent.isComposing || (!back && !["ArrowDown", "ArrowRight", "End"].includes(e.key))) return;
    const { doc, selection, tr } = view.state;
    const edge = back ? Selection.atStart(doc) : Selection.atEnd(doc);
    const toEdge = e.key === "Home" || e.key === "End" ? e.ctrlKey : e.metaKey && (e.key === "ArrowUp" || e.key === "ArrowDown");
    if (toEdge) view.dispatch(tr.setSelection(e.shiftKey ? TextSelection.between(selection.$anchor, edge.$head) : edge).scrollIntoView());
    else if (e.key === "Home" || e.key === "End" || !edge.$head.sameParent(selection.$head)) return;
    else if (!view.endOfTextblock(e.key.slice(5).toLowerCase() as "up" | "down" | "left" | "right")) return;
    e.preventDefault();
    if (toEdge) e.stopPropagation();
  };

  return (
    <div className="kv-step-blocks" onKeyDownCapture={stay}>
      <BlockNoteView editor={editor} theme={props.theme} formattingToolbar={false} slashMenu={false} sideMenu={false} tableHandles={false}>
        <TableTools editor={editor} />
        {!touch && <FormattingToolbarController formattingToolbar={Toolbar} />}
        <SuggestionMenuController triggerCharacter="/" getItems={slash} suggestionMenuComponent={SlashMenu} />
        <SuggestionMenuController triggerCharacter="@" getItems={at} shouldOpen={atWordStart} suggestionMenuComponent={SlashMenu} />
      </BlockNoteView>
    </div>
  );
}
