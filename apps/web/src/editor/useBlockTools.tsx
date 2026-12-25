import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SideMenuExtension } from "@blocknote/core/extensions";
import {
  AppWindow,
  AtSign,
  Ban,
  Bookmark,
  Captions,
  CodeXml,
  Copy,
  CornerUpRight,
  Download,
  ExternalLink,
  FileInput,
  FileText,
  Globe,
  Import,
  Library,
  Link as LinkIcon,
  Link2,
  Maximize2,
  MessageSquare,
  Paintbrush,
  PaintRoller,
  PanelLeft,
  PanelTop,
  PartyPopper,
  PenLine,
  RefreshCw,
  Repeat2,
  ScrollText,
  Settings2,
  Share,
  ShieldCheck,
  Smile,
  Table,
  Trash2,
  Unlink2,
  X,
  Presentation,
} from "lucide-react";
import { api, uuid, type Page, type Skill } from "../api";
import { getDirectory } from "../directory";
import { pageTitle, type Workspace } from "../store";
import { AiAvatar } from "../components/AiAvatar";
import { SkillIcon } from "../components/SkillMenu";
import { SKILLS_PATH, skillsFor } from "../skills";
import { askAi, setAiSelection, useShownSelection } from "../aiSelection";
import { rememberSynced, shownElsewhere, syncedEditor, syncedInfo, type SyncedInfo } from "../synced";
import { hasMention, plainTitle, richTitle, type MentionAttrs, type TitlePart } from "../../shared/mention.ts";
import { BlockActionsMenu, type MenuRow, type MenuSection } from "./BlockActionsMenu";
import {
  BLOCK_COLORS,
  TURN_INTO,
  blockLabel,
  blockLink,
  blockText,
  canColor,
  canTurn,
  colorBlocks,
  colorLabel,
  countLabel,
  wordsOf,
  duplicateBlocks,
  isKind,
  isTextBlock,
  lastColor,
  ownedPage,
  shortcutHint,
  syncedIdOf,
  targetBlocks,
  turnInto,
  withNested,
  type BlockAction,
  type BlockColor,
} from "./blockActions";
import { insertOrUpdateBlockForSlashMenu } from "@blocknote/core";
import { editButton, pickButtonIcon } from "./Button";
import { COLUMNS_ICONS, SyncedBlockIcon, swatch } from "./blockIcons";
import { MAX_COLUMNS, canColumn, turnIntoColumns } from "./columns";
import { LinkPageMenu } from "./LinkPageMenu";
import { linkTitle } from "../linkPreviews";
import { declaredIn, readDatabases, readSites, writeSites } from "../../shared/html.ts";
import { copyText } from "../copyText";
import { FORMS, editCaption } from "./LinkBlocks";
import { askHtml, downloadHtml, editHtmlCode, fullHtml, replaceHtml } from "./HtmlBlock";
import { addressOf, turnLinkBlock, type LinkForm } from "./linkForms";
import { openWhenAdded } from "./openWhenAdded";
import { mentionWords } from "./mentionWords";
import { blocksMarkdown } from "./pageMarkdown";
import type { Editor, EditorBlock } from "./schema";
import { settledBlocks } from "./settledBlocks";
import { openCsvDialog } from "../database/csvDialogs";
import { focusWhenAdded } from "./syncedHost";

// The block menu's actions and their shortcuts for the page editor. Each works
// on every selected block, or on the one the handle or the cursor is on. What
// needs the server (moving blocks to another page, copying a sub-page) says so
// when it can't be reached; the rest is an ordinary edit, offline and ⌘Z included.

interface Place {
  after?: string;
  before?: string;
  under?: string;
}
interface Toast {
  text: string;
  actions?: { label: string; run: () => void }[];
}
type Edit = { userId: string | null; via: string | null; at: number };

const FORM_ICONS: Record<LinkForm, typeof AtSign> = { mention: AtSign, bookmark: Bookmark, embed: AppWindow, url: LinkIcon };
/** styles for a button. */
const BUTTON_LOOKS = [
  { id: "primary", label: "Primary" },
  { id: "outline", label: "Outline" },
  { id: "tint", label: "Tint" },
];
const NEEDS_SERVER = "Not connected to the server. Try again once the page has synced.";
const ico = { size: 16, strokeWidth: 1.7 };

/** A line's text and mentions, as a page title takes them. */
function titleParts(content: unknown): TitlePart[] {
  if (!Array.isArray(content)) return [];
  return (content as { type: string; text?: string; props?: MentionAttrs; content?: unknown }[]).flatMap((i) =>
    i.type === "mention" && i.props
      ? [{ ...i.props }]
      : i.type === "inlineEquation"
        ? [(i.props as unknown as { expression: string }).expression]
        : i.type === "linkMention"
          ? [linkTitle((i.props as unknown as { url: string }).url)]
        : i.type === "text"
          ? [i.text ?? ""]
          : titleParts(i.content),
  );
}

export function useBlockTools(opts: {
  editor: Editor;
  pageId: string;
  /** The synced block this editor is for, whose original is on `pageId`. */
  syncedId?: string;
  touch: boolean;
  aiLocked: boolean;
  /** Show the page as slides from this block on; not given inside a synced block. */
  onPresent?: (blockId: string) => void;
  /** Every local edit has reached the server. */
  synced: () => Promise<boolean>;
  onComment?: (blocks: EditorBlock[]) => void;
  /** Edits are suggestions now: what can't be one isn't offered. */
  suggesting: boolean;
  onSuggest?: () => void;
  onTurnIntoDatabase: (blockId: string) => void;
  /** Run a skill on these blocks, in the AI card. */
  onSkill: (blocks: EditorBlock[], skill: Skill) => void;
}) {
  const { editor, pageId, syncedId } = opts;
  const [menu, setMenu] = useState<{ blocks: EditorBlock[]; anchor: { left: number; top: number; bottom: number } } | null>(null);
  const [moving, setMoving] = useState<{ blocks: EditorBlock[]; into?: boolean } | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [edit, setEdit] = useState<{ blockId: string; edit: Edit | null } | null>(null);
  const latest = useRef(opts);
  latest.current = opts;

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.actions ? 8000 : 2500);
    return () => clearTimeout(t);
  }, [toast]);

  const showMenu = useCallback(
    (blocks: EditorBlock[], anchor: { left: number; top: number; bottom: number }) => {
      if (!blocks.length) return;
      editor.getExtension(SideMenuExtension)?.freezeMenu();
      setMenu({ blocks, anchor });
    },
    [editor],
  );
  /** A click on ⋮⋮. */
  const open = useCallback(
    (blockId: string, handle: DOMRect) => showMenu(targetBlocks(editor, blockId), handle),
    [editor, showMenu],
  );
  const closeMenu = () => {
    setMenu(null);
    editor.getExtension(SideMenuExtension)?.unfreezeMenu();
    if (!opts.touch) editor.focus();
  };

  // Who last edited the block, for the menu's footer.
  const only = menu?.blocks.length === 1 ? menu.blocks[0]!.id : null;
  useEffect(() => {
    setEdit(null);
    if (!only) return;
    let live = true;
    api
      .get<{ edit: Edit | null }>(`/api/pages/${pageId}/blocks/${encodeURIComponent(only)}/edited`)
      .then((r) => live && setEdit({ blockId: only, edit: r.edit }))
      .catch(() => {}); // offline: the counts alone
    return () => {
      live = false;
    };
  }, [only, pageId]);

  const attempt = (what: string, run: () => Promise<void>) =>
    void run().catch((err: Error) => alert(`Couldn't ${what}: ${err.message}`));

  const act = (action: Exclude<BlockAction, "menu"> | "delete", blocks: EditorBlock[]) => {
    const first = blocks[0];
    if (!first) return;
    if (action === "link")
      return attempt("copy the link", async () => {
        await navigator.clipboard.writeText(blockLink(pageId, first.id));
        setToast({ text: "Copied link to block" });
      });
    if (action === "ai") {
      if (opts.aiLocked) return;
      setAiSelection({ pageId, blockId: first.id, text: blocksMarkdown(editor, blocks), blockIds: blocks.map((b) => b.id) });
      return askAi();
    }
    if (action === "comment") return opts.onComment?.(blocks);
    if (action === "suggest") return opts.onSuggest?.();
    if (!editor.isEditable) return;
    if (opts.suggesting && action !== "delete") return setToast({ text: "That can't be suggested. Turn off Suggesting to do it." });
    if (action === "duplicate") return attempt("duplicate this", () => duplicateBlocks(editor, blocks, pageId));
    if (action === "move") return setMoving({ blocks });
    if (action === "color") {
      // On selected text the shortcut colors the text, as the toolbar does.
      const c = lastColor();
      if (editor.getSelectedText() && blocks.length === 1) editor.addStyles({ [c.on]: c.color } as never);
      else colorBlocks(editor, blocks, c);
      return;
    }
    if (action === "unsync") return unsync(first);
    editor.removeBlocks(blocks.map((b) => b.id));
  };

  // ── Synced blocks ──

  // Turn into → Synced block: the server puts copies of the blocks in the new
  // block's own document; the swap here is a local edit, so ⌘Z brings them back.
  const makeSynced = (blocks: EditorBlock[]) =>
    attempt("sync this", async () => {
      if (!(await latest.current.synced())) throw new Error(NEEDS_SERVER);
      const id = uuid();
      const blockIds = blocks.map((b) => b.id);
      rememberSynced((await api.post<{ synced: SyncedInfo }>("/api/synced", { id, pageId, blockIds })).synced);
      if (!blockIds.every((b) => editor.getBlock(b))) return; // taken out meanwhile
      focusWhenAdded(id);
      editor.replaceBlocks(blockIds, [{ type: "syncedBlock", props: { syncedId: id } }] as never);
    });

  /** /synced block: an empty one on this line, with the cursor in it. */
  const insertSynced = () =>
    attempt("add a synced block", async () => {
      const id = uuid();
      rememberSynced((await api.post<{ synced: SyncedInfo }>("/api/synced", { id, pageId })).synced);
      focusWhenAdded(id);
      insertOrUpdateBlockForSlashMenu(editor, { type: "syncedBlock", props: { syncedId: id } } as never);
    });

  /** The original, while other pages show it: unsyncing it is unsyncing every one. */
  const unsyncsAll = (b: EditorBlock) => {
    const info = syncedInfo(syncedIdOf(b));
    return info?.homeId === pageId && shownElsewhere(info, pageId);
  };

  // Unsync: the content becomes this page's own blocks. On the page with the
  // original, every other page showing it gets its own copy too.
  const unsync = (b: EditorBlock) =>
    attempt("unsync this", async () => {
      const id = syncedIdOf(b);
      const open = syncedEditor(id);
      if (!id || !open || !(await open.synced())) throw new Error(NEEDS_SERVER);
      if (unsyncsAll(b)) {
        if (!(await latest.current.synced())) throw new Error(NEEDS_SERVER);
        const { pages } = await api.post<{ pages: number }>(`/api/synced/${id}/unsync`);
        return setToast({ text: `Unsynced. ${pages} pages have their own copy now.` });
      }
      // The only one there is keeps its blocks' ids, so links and comments still find them.
      const same = withNested(editor.document as EditorBlock[]).filter((o) => syncedIdOf(o) === id).length;
      const own = syncedInfo(id)?.homeId === pageId && same === 1;
      const files = own ? {} : (await api.post<{ files: Record<string, string> }>(`/api/synced/${id}/files`, { pageId })).files;
      const blocks = [...(open.editor.document as EditorBlock[])];
      const last = blocks.at(-1);
      if (blocks.length > 1 && last?.type === "paragraph" && !last.children.length && !blockText(last)) blocks.pop();
      const copy = (block: EditorBlock): unknown => {
        const url = /^\/api\/files\/([0-9a-f-]{36})/.exec(String((block.props as { url?: string }).url ?? ""))?.[1];
        const next = url ? files[url] : undefined;
        return {
          ...(own ? { id: block.id } : {}),
          type: block.type,
          props: next ? { ...block.props, url: `/api/files/${next}` } : block.props,
          content: block.content,
          children: (block.children as EditorBlock[]).map(copy),
        };
      };
      if (editor.getBlock(b.id)) editor.replaceBlocks([b.id], blocks.map(copy) as never);
    });

  /** ⌘⇧G with the cursor in a synced block's text. */
  const unsyncBlock = (id: string) => {
    const b = editor.getBlock(id) as EditorBlock | undefined;
    if (b && editor.isEditable) unsync(b);
  };
  /** ⌘⇧G is about the selected block when that's a synced one. */
  const canUnsync = () => {
    const blocks = targetBlocks(editor);
    return editor.isEditable && blocks.length === 1 && !!syncedIdOf(blocks[0]!);
  };

  const moveTo = (blocks: EditorBlock[], target: Page) =>
    attempt("move this", async () => {
      if (!(await latest.current.synced())) throw new Error(NEEDS_SERVER);
      const blockIds = blocks.map((b) => b.id);
      const { from } = await api.post<{ from: Place }>(`/api/pages/${pageId}/move-blocks`, { blockIds, to: target.id, from: syncedId });
      setToast({
        text: `Moved to ${pageTitle(target)}`,
        actions: [
          {
            label: "Undo",
            run: () =>
              attempt("move it back", async () => {
                await api.post(`/api/pages/${target.id}/move-blocks`, { blockIds, to: pageId, place: from, into: syncedId });
              }),
          },
          { label: "Open", run: () => getDirectory().navigate(`/p/${target.id}`) },
        ],
      });
    });

  // A block becomes a page: its line the title, what's nested in it the body.
  // One without a line of its own (a picture, a table) goes in the body.
  const pageFrom = async (ws: Workspace, b: EditorBlock, parentId: string, placed: boolean): Promise<Page> => {
    const text = isTextBlock(b);
    const parts = text ? titleParts(settledBlocks(editor, [b])[0]?.content) : [];
    const label = (m: MentionAttrs) => mentionWords(ws, m);
    const title = plainTitle(parts, label).replace(/\s+/g, " ").trim().slice(0, 500);
    const inside = (text ? b.children : [b]).map((c) => c.id);
    if (inside.length && !(await latest.current.synced())) throw new Error(NEEDS_SERVER);
    const page = await ws.createPage({ parentId, title, placed });
    if (hasMention(parts)) await ws.updatePage(page.id, { title, titleMd: richTitle(parts, label) });
    if (inside.length) {
      const { pages } = await api.post<{ pages: string[] }>(`/api/pages/${pageId}/move-blocks`, { blockIds: inside, to: page.id, copy: true, from: syncedId });
      // Sub-pages nested in it moved along: once this tab knows, taking their blocks out here doesn't trash them.
      if (pages.length) await settled(ws, pages, page.id);
    }
    return page;
  };

  // Turn into → Page. The block's own swap is a local edit, so ⌘Z brings it
  // back whole and sends the page to Trash (subpageBlocks.ts).
  const turnIntoPages = (blocks: EditorBlock[]) =>
    attempt("turn this into a page", async () => {
      const ws = getDirectory().ws;
      if (!ws) return;
      for (const b of blocks) {
        if (!isTextBlock(b)) continue;
        const page = await pageFrom(ws, b, pageId, true);
        if (editor.getBlock(b.id)) editor.replaceBlocks([b.id], [{ type: "pageLink", props: { pageId: page.id } }] as never);
      }
    });

  // Turn into → Page in ›, and Move to a database: each block becomes a page in
  // `target` (a row, when it's a database) and leaves this one. A sub-page's
  // block takes its page there. The toast's Undo brings everything back.
  const pagesIn = (blocks: EditorBlock[], target: Page) =>
    attempt("move this", async () => {
      const ws = getDirectory().ws;
      if (!ws) return;
      const done: { block: EditorBlock; place: Place; page: string; moved: boolean }[] = [];
      try {
        for (const b of blocks) {
          const place = placeOf(editor, b.id);
          const owned = b.children.length ? null : ownedPage(b, pageId);
          if (owned) {
            await ws.updatePage(owned, { parentId: target.id });
            await settled(ws, [owned], target.id);
          }
          const page = owned ?? (await pageFrom(ws, b, target.id, false)).id;
          done.push({ block: b, place, page, moved: !!owned });
          if (editor.getBlock(b.id)) editor.removeBlocks([b.id]);
        }
      } finally {
        if (done.length)
          setToast({
            text: `Moved to ${pageTitle(target)}`,
            actions: [
              { label: "Undo", run: () => attempt("move it back", () => pagesBack(ws, done)) },
              { label: "Open", run: () => getDirectory().navigate(`/p/${target.id}`) },
            ],
          });
      }
    });

  const pagesBack = async (ws: Workspace, done: { block: EditorBlock; place: Place; page: string; moved: boolean }[]) => {
    for (const { block, place, page, moved } of [...done].reverse()) {
      if (moved) {
        putBack(editor, block, place);
        await ws.updatePage(page, { parentId: pageId }, { placed: true });
        continue;
      }
      // Its line comes back here; what was in it comes back from the page, with its comments, files and sub-pages.
      const text = isTextBlock(block);
      if (text) putBack(editor, { ...block, children: [] } as EditorBlock, place);
      const inside = (text ? block.children : [block]).map((c) => c.id);
      if (inside.length) {
        if (!(await latest.current.synced())) throw new Error(NEEDS_SERVER);
        const { pages } = await api.post<{ pages: string[] }>(`/api/pages/${page}/move-blocks`, {
          blockIds: inside,
          to: pageId,
          into: syncedId,
          place: text ? { under: block.id } : place,
        });
        if (pages.length) await settled(ws, pages, pageId);
      }
      await api.del(`/api/pages/${page}`);
    }
    await ws.refresh();
  };

  const sections = (blocks: EditorBlock[]): MenuSection[] => {
    const editable = editor.isEditable && !opts.suggesting;
    const text = blocks.filter(canTurn);
    const run = (action: Parameters<typeof act>[0]) => () => act(action, blocks);
    const transform: MenuRow[] = [];
    const single = blocks.length === 1 ? blocks[0]! : null;
    /** A bookmark's or an embed's link. */
    const address = single ? addressOf(single) : "";

    if (editable && single?.type === "button") {
      const now = single.props as Record<string, string>;
      const set = (next: Record<string, string>) => () => editor.updateBlock(single.id, { props: next } as never);
      transform.push(
        {
          id: "button-style",
          label: "Style",
          icon: <Paintbrush {...ico} />,
          sections: [
            { rows: BUTTON_LOOKS.map(({ id, label }) => ({ id: `style-${id}`, label, icon: <span className={`kv-button-swatch is-${id}`} />, checked: now.style === id || undefined, run: set({ style: id }) })) },
            {
              label: "Custom color",
              rows: BLOCK_COLORS.map((color) => ({
                id: `button-${color}`,
                label: color === "default" ? "Default" : color[0]!.toUpperCase() + color.slice(1),
                icon: <span className={`kv-button-swatch is-primary${color === "default" ? "" : ` c-${color}`}`} />,
                checked: now.color === color || undefined,
                run: set({ color }),
              })),
            },
          ],
        },
        {
          id: "button-effect",
          label: "Click effect",
          icon: <PartyPopper {...ico} />,
          sections: [
            {
              rows: [
                { id: "effect-confetti", label: "Confetti", icon: <PartyPopper {...ico} />, checked: now.effect === "confetti" || undefined, run: set({ effect: "confetti" }) },
                { id: "effect-none", label: "None", icon: <Ban {...ico} />, checked: !now.effect || undefined, run: set({ effect: "" }) },
              ],
            },
          ],
        },
        { id: "button-icon", label: "Edit icon", icon: <Smile {...ico} />, run: () => pickButtonIcon(single.id) },
        { id: "button-edit", label: "Edit button", icon: <Settings2 {...ico} />, run: () => editButton(single.id) },
      );
    }
    const html = single?.type === "html" && single.props.code ? single.props : null;
    if (editable && single && html) {
      // What it has, and what its code asks for but was taken away.
      const own = declaredIn(html.code!);
      const titleOf = (key: string) => (getDirectory().pages.has(key) ? pageTitle(getDirectory().pages.get(key)) : key);
      const access = (["edits", "reads", "network"] as const).flatMap((kind) => {
        const list = kind === "network" ? readSites(html.network) : readDatabases(html[kind]);
        const has = new Set(list.map((key) => titleOf(key).toLowerCase()));
        const says = kind === "edits" ? "Change" : kind === "reads" ? "See" : "Load from";
        return [...list, ...own[kind].filter((key) => !has.has(titleOf(key).toLowerCase()))].map((key) => {
          const on = list.includes(key);
          const next = on ? list.filter((k) => k !== key) : [...list, key];
          return {
            id: `${kind}-${key}`,
            label: `${says} ${titleOf(key)}`,
            icon: kind === "network" ? <Globe {...ico} /> : <Table {...ico} />,
            checked: on,
            run: () => editor.updateBlock(single.id, { props: { [kind]: kind === "network" ? writeSites(next) : next.join(", ") } } as never),
          };
        });
      });
      transform.push(
        { id: "html-code", label: "Edit code", icon: <CodeXml {...ico} />, run: () => editHtmlCode(single.id) },
        { id: "html-replace", label: "Replace", icon: <RefreshCw {...ico} />, run: () => replaceHtml(single.id) },
        { id: "caption", label: "Caption", icon: <Captions {...ico} />, run: () => editCaption(single.id) },
      );
      if (access.length)
        transform.push({ id: "html-access", label: "Access", icon: <ShieldCheck {...ico} />, sections: [{ label: "This block may", rows: access }] });
    }
    if (single?.type === "database" && single.props.pageId) {
      const { pageId: databaseId, linkId } = single.props;
      if (editable) transform.push({ id: "merge-csv", label: "Merge with CSV", icon: <Import {...ico} />, run: () => openCsvDialog({ kind: "import", databaseId }) });
      transform.push({ id: "export-csv", label: "Export", icon: <Share {...ico} />, run: () => openCsvDialog({ kind: "export", databaseId, linkId: linkId || undefined }) });
    }
    if (editable && single?.type === "table") {
      const table = single as EditorBlock & { content: { headerRows?: number; headerCols?: number } };
      const header = (key: "headerRows" | "headerCols") => () =>
        editor.updateBlock(single.id, { type: "table", content: { ...table.content, [key]: table.content[key] ? undefined : 1 } } as never);
      transform.push(
        { id: "to-database", label: "Turn into database", icon: <Table {...ico} />, run: () => opts.onTurnIntoDatabase(single.id) },
        { id: "header-row", label: "Header row", icon: <PanelTop {...ico} />, checked: !!table.content.headerRows, run: header("headerRows") },
        { id: "header-column", label: "Header column", icon: <PanelLeft {...ico} />, checked: !!table.content.headerCols, run: header("headerCols") },
      );
    }
    // One block starts a row of columns; several get a column each.
    const columnRows: MenuRow[] = single?.type === "button" || !canColumn(editor, blocks)
      ? []
      : (single ? [2, 3, 4, 5] : [blocks.length]).map((count) => {
          const Icon = COLUMNS_ICONS[Math.min(count, MAX_COLUMNS)]!;
          const label = single ? `${count} columns` : "Columns";
          return { id: `turn-${label}`, label, icon: <Icon {...ico} />, run: () => turnIntoColumns(editor, blocks, count) };
        });
    // One goes neither in another nor around one. Tabs don't turn into anything.
    const canSync = !syncedId && single?.type !== "button" && (single?.type as string) !== "tabs" && !withNested(blocks).some(syncedIdOf);
    if (editable && single && syncedIdOf(single))
      transform.push({ id: "unsync", label: unsyncsAll(single) ? "Unsync all" : "Unsync", icon: <Unlink2 {...ico} />, hint: shortcutHint("unsync"), run: run("unsync") });
    else if (editable && (text.length || columnRows.length || canSync || address)) {
      const kinds: MenuRow[] = (text.length ? TURN_INTO : []).map(({ label, kind, Icon }) => ({
        id: `turn-${label}`,
        label,
        icon: <Icon {...ico} />,
        checked: text.every((b) => isKind(b, kind)) || undefined,
        run: () => turnInto(editor, text, kind),
      }));
      // "Page" comes after the headings.
      if (text.some(isTextBlock))
        kinds.splice(
          5,
          0,
          { id: "turn-Page", label: "Page", icon: <FileText {...ico} />, run: () => turnIntoPages(text) },
          { id: "turn-Page in", label: "Page in", icon: <FileInput {...ico} />, opens: true, run: () => setMoving({ blocks: text.filter(isTextBlock), into: true }) },
        );
      if (canSync) kinds.splice(kinds.findIndex((k) => k.label === "Block equation") + 1 || kinds.length, 0, { id: "turn-Synced block", label: "Synced block", icon: <SyncedBlockIcon {...ico} />, run: () => makeSynced(blocks) });
      const toggles = kinds.findIndex((k) => k.label.startsWith("Toggle heading"));
      kinds.splice(toggles < 0 ? kinds.length : toggles, 0, ...columnRows);
      // A link's own forms come first.
      if (single && address)
        kinds.unshift(
          ...FORMS.map(({ form, label }): MenuRow => {
            const Icon = FORM_ICONS[form];
            return { id: `turn-${form}`, label, icon: <Icon {...ico} />, checked: single.type === form || undefined, run: () => turnLinkBlock(editor, single, form) };
          }),
        );
      transform.push({ id: "turn", label: "Turn into", icon: <Repeat2 {...ico} />, sections: [{ rows: kinds }] });
    }
    if (editable && single && address)
      transform.push(
        { id: "replace", label: "Replace", icon: <RefreshCw {...ico} />, run: () => openWhenAdded(single.id) },
        { id: "caption", label: "Caption", icon: <Captions {...ico} />, run: () => editCaption(single.id) },
      );
    if (editable) {
      const last = lastColor();
      const row = (c: BlockColor, extra?: Partial<MenuRow>): MenuRow => ({
        id: `${c.on}-${c.color}`,
        label: colorLabel(c),
        icon: swatch(c),
        checked: blocks.every((b) => (b.props as Record<string, unknown>)[c.on] === c.color) || undefined,
        run: () => colorBlocks(editor, blocks, c),
        ...extra,
      });
      const can = (on: BlockColor["on"]) => blocks.some((b) => canColor(b, on));
      const colors: MenuSection[] = (["textColor", "backgroundColor"] as const)
        .filter(can)
        .map((on) => ({ label: on === "textColor" ? "Text color" : "Background color", rows: BLOCK_COLORS.map((color) => row({ on, color })) }));
      if (colors.length) {
        if (can(last.on)) colors.unshift({ label: "Last used", repeats: true, rows: [row(last, { id: "last-color", hint: shortcutHint("color"), checked: undefined })] });
        transform.push({ id: "color", label: "Color", icon: <PaintRoller {...ico} />, sections: colors });
      }
    }

    const links: MenuRow[] = [];
    if (address)
      links.push(
        { id: "original", label: "View original", icon: <ExternalLink {...ico} />, run: () => window.open(address, "_blank", "noopener,noreferrer") },
        {
          id: "copy-original",
          label: "Copy link to original",
          icon: <LinkIcon {...ico} />,
          run: () => {
            copyText(address);
            setToast({ text: "Copied link to original" });
          },
        },
      );

    if (single && html)
      links.push(
        { id: "html-full", label: "Full screen", icon: <Maximize2 {...ico} />, run: () => fullHtml(single.id) },
        { id: "html-download", label: "Download", icon: <Download {...ico} />, run: () => downloadHtml(html) },
      );

    const actions: MenuRow[] = [...links, { id: "link", label: "Copy link to block", icon: <Link2 {...ico} />, hint: shortcutHint("link"), run: run("link") }];
    if (single && opts.onPresent) actions.push({ id: "present", label: "Present from here", icon: <Presentation {...ico} />, run: () => opts.onPresent!(single.id) });
    if (opts.suggesting) actions.push({ id: "delete", label: "Delete", icon: <Trash2 {...ico} />, hint: "Del", run: run("delete") });
    if (editable)
      actions.push(
        { id: "duplicate", label: "Duplicate", icon: <Copy {...ico} />, hint: shortcutHint("duplicate"), run: run("duplicate") },
        { id: "move", label: "Move to", icon: <CornerUpRight {...ico} />, hint: shortcutHint("move"), run: run("move") },
        { id: "delete", label: "Delete", icon: <Trash2 {...ico} />, hint: "Del", run: run("delete") },
      );

    const comment: MenuRow[] = [];
    if (opts.onComment && !(single && syncedIdOf(single)))
      comment.push({ id: "comment", label: "Comment", icon: <MessageSquare {...ico} />, hint: shortcutHint("comment"), run: run("comment") });
    if (opts.onSuggest)
      comment.push({
        id: "suggest",
        label: opts.suggesting ? "Stop suggesting" : "Suggest edits",
        icon: <PenLine {...ico} />,
        hint: shortcutHint("suggest"),
        run: run("suggest"),
      });
    const ai: MenuRow[] = [];
    if (!opts.aiLocked && blocksMarkdown(editor, blocks).trim())
      ai.push({ id: "ai", label: "Ask AI", icon: <AiAvatar size={17} />, hint: shortcutHint("ai"), run: html && editable ? () => askHtml(single!.id) : run("ai") });
    if (ai.length && editable && !html) {
      const rows = skillsFor("inPage").map((s) => ({ id: `skill-${s.id}`, label: s.title, icon: <SkillIcon icon={s.icon} size={16} />, run: () => opts.onSkill(blocks, s) }));
      const manage = { id: "skills-manage", label: "Manage skills", icon: <Library {...ico} />, run: () => getDirectory().navigate(SKILLS_PATH) };
      ai.push({ id: "skills", label: "Skills", icon: <ScrollText {...ico} />, sections: [{ rows }, { rows: [manage] }].filter((s) => s.rows.length) });
    }
    return [transform, actions, comment, ai].filter((rows) => rows.length).map((rows) => ({ rows }));
  };

  const footer = (blocks: EditorBlock[]) => {
    const text = withNested(blocks).map(wordsOf).join("\n").trim();
    const by = edit && edit.blockId === only ? edit.edit : null;
    if (!text && !by) return undefined;
    const person = by ? getDirectory().ws?.members.find((m) => m.id === by.userId) : undefined;
    const name = person?.name ?? "Someone";
    return (
      <>
        {by && (
          <>
            <div>Last edited</div>
            <div className="kv-bm-by">
              <span className="avatar sm" style={{ background: person?.color ?? "#999" }}>
                {name[0]?.toUpperCase()}
              </span>
              <span>
                {name}
                {by.via && ` with ${by.via}`}
              </span>
            </div>
            <div>{new Date(by.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</div>
          </>
        )}
        {text && <div>{countLabel(text)}</div>}
      </>
    );
  };

  /** A shortcut pressed in the editor. */
  const shortcut = (action: BlockAction) => {
    const blocks = targetBlocks(editor);
    if (action !== "menu") return act(action, blocks);
    const el = blocks[0] && blockElement(editor, blocks[0].id);
    const r = el?.getBoundingClientRect();
    if (r) showMenu(blocks, { left: r.left, top: r.top, bottom: Math.min(r.bottom, r.top + 28) });
  };

  // A page can't go inside itself, so a moving sub-page and what's in it aren't on offer.
  const blocked = useMemo(() => {
    const out = new Set([pageId]);
    if (!moving) return out;
    const { pages } = getDirectory();
    const own = new Set(withNested(moving.blocks).map((b) => ownedPage(b, pageId)));
    for (const p of pages.values())
      for (let a: Page | undefined = p, n = 0; a && n < 50; a = pages.get(a.parentId ?? ""), n++) if (own.has(a.id)) out.add(p.id);
    return out;
  }, [moving, pageId]);

  // Blocks handed to the chat stay lit while it's open.
  const asked = useShownSelection(pageId)?.blockIds;
  const lit = menu?.blocks.map((b) => b.id) ?? moving?.blocks.map((b) => b.id) ?? asked;
  const ui = (
    <>
      {lit && (
        // A rule rather than a class: the editor undoes classes put on its blocks.
        <style>{`${lit.map((id) => `.kv-editor .bn-block-outer[data-id="${CSS.escape(id)}"]`).join(",")}{background:var(--block-lit);border-radius:4px}`}</style>
      )}
      {menu && (
        <BlockActionsMenu
          anchor={menu.anchor}
          sheet={opts.touch}
          title={menu.blocks.length === 1 ? blockLabel(menu.blocks[0]!) : `${menu.blocks.length} blocks`}
          sections={sections(menu.blocks)}
          footer={footer(menu.blocks)}
          onShortcut={(action) => act(action, menu.blocks)}
          onDelete={editor.isEditable ? () => act("delete", menu.blocks) : undefined}
          onClose={closeMenu}
        />
      )}
      {moving && (
        <LinkPageMenu
          editor={editor}
          blockId={moving.blocks[0]!.id}
          onClose={() => setMoving(null)}
          move={{
            exclude: blocked,
            label: moving.into ? "Search page to add in…" : undefined,
            onPick: (page) => (moving.into || page.isDatabase ? pagesIn : moveTo)(moving.blocks, page),
          }}
        />
      )}
      {toast &&
        createPortal(
          <div className="toast" role="status">
            <span>{toast.text}</span>
            {toast.actions?.map((a) => (
              <button
                key={a.label}
                className="toast-action"
                onClick={() => {
                  setToast(null);
                  a.run();
                }}
              >
                {a.label}
              </button>
            ))}
            <button className="toast-close" title="Dismiss" onClick={() => setToast(null)}>
              <X size={14} />
            </button>
          </div>,
          document.querySelector(".app") ?? document.body,
        )}
    </>
  );
  return { open, shortcut, ui, insertSynced, canUnsync, unsyncBlock, say: (text: string) => setToast({ text }) };
}

const blockElement = (editor: Editor, id: string) =>
  editor.domElement?.querySelector(`.bn-block-outer[data-id="${CSS.escape(id)}"]`) ?? null;

/** Where a block sits: below the one before it, above the one after it, or alone in its parent. */
function placeOf(editor: Editor, id: string): Place {
  const after = editor.getPrevBlock(id)?.id;
  const before = editor.getNextBlock(id)?.id;
  return after ? { after } : before ? { before } : { under: editor.getParentBlock(id)?.id };
}

/** Put a block back where it was, or at the end if what was around it is gone. */
function putBack(editor: Editor, block: EditorBlock, place: Place): void {
  const { after, before, under } = place;
  if (after && editor.getBlock(after)) editor.insertBlocks([block], after, "after");
  else if (before && editor.getBlock(before)) editor.insertBlocks([block], before, "before");
  else if (under && editor.getBlock(under)) editor.updateBlock(under, { children: [block] } as never);
  else editor.insertBlocks([block], editor.document.at(-1)!.id, "after");
}

/** Resolves once this tab's page list has those pages under their new parent (or after a few seconds). */
async function settled(ws: Workspace, pages: string[], parentId: string): Promise<void> {
  await ws.refresh();
  for (let i = 0; i < 30 && pages.some((id) => getDirectory().pages.get(id)?.parentId !== parentId); i++)
    await new Promise((r) => setTimeout(r, 100));
}
