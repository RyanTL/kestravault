import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { filterSuggestionItems, insertOrUpdateBlockForSlashMenu } from "@blocknote/core";
import { ShowSelectionExtension } from "@blocknote/core/extensions";
import { withCollaboration } from "@blocknote/core/yjs";
import { en } from "@blocknote/core/locales";
import {
  FormattingToolbar,
  FormattingToolbarController,
  SuggestionMenuController,
  getFormattingToolbarItems,
  useComponentsContext,
  useCreateBlockNote,
} from "@blocknote/react";
import { SuggestionMenu } from "@blocknote/core/extensions";
import { BlockNoteView } from "@blocknote/mantine";
import { pasteHandler } from "../importer/paste";
import { withScheme } from "./linkHref";
import { loadIcons } from "../components/PageIcon";
import "@blocknote/core/fonts/inter.css";
import "@blocknote/mantine/style.css";
import {
  ArrowUpRight,
  ChartColumn,
  ChartNoAxesGantt,
  ClipboardList,
  Crop,
  Database,
  FileSpreadsheet,
  FileSymlink,
  FileText,
  LayoutDashboard,
  LayoutGrid,
  LayoutList,
  Rss,
  MapPinned,
  MessageSquare,
  PenLine,
  SquareKanban,
  Table,
} from "lucide-react";
import { api, uploadFile, type AiModel, type DbView, type Page, type Skill, type User } from "../api";
import { getDirectory } from "../directory";
import { openLink } from "../openLink";
import { AiAvatar } from "../components/AiAvatar";
import { AiPrompt, type AiPromptTarget } from "./AiPrompt";
import { LinkPageMenu } from "./LinkPageMenu";
import { ImageCropDialog } from "./ImageCrop";
import { ImageLightbox } from "./ImageLightbox";
import { MobileToolbar } from "./MobileToolbar";
import { isTouch, useIsTouch } from "../mobile";
import { SlashMenu, byName, recentSlashIds, rememberSlashItem, type SlashItem } from "./SlashMenu";
import { schema, type Editor, type EditorBlock } from "./schema";
import { atWordStart, linkItems, mentionItems, mentionPage, type NewPages } from "./mentionMenu";
import { PasteMenu } from "./PasteMenu";
import { KvSideMenuController, OpenBlockMenu } from "./BlockMenu";
import { clearAiSelection, setAiSelection, useShownSelection } from "../aiSelection";
import { isMac, shortcutAction, shortcutHint } from "./blockActions";
import { needsPageParser } from "../../shared/markdown.ts";
import { ToggleShortcut } from "./toggles";
import { TabsExtension } from "./Tabs";
import { EquationShortcut, addInlineEquation, openSelectedEquation } from "./Equation";
import { blocksMarkdown, markdownBlocks, toMarkdown } from "./pageMarkdown";
import { selectedText, settledText } from "./settledBlocks";
import { columnDrops } from "./columns";
import { InlineEquationIcon, SyncedBlockIcon } from "./blockIcons";
import { NoLoops, arrowIntoSynced } from "./SyncedBlock";
import { CellSelection } from "prosemirror-tables";
import { SyncedHostContext, type SyncedHost } from "./syncedHost";
import { TableCells, TableTools } from "./TableTools";
import { ADVANCED, BASIC, DATABASE, after, blockItems, ico } from "./slashItems";
import { useBlockTools } from "./useBlockTools";
import { matchSkills, skillsFor } from "../skills";
import { SkillIcon } from "../components/SkillMenu";
import { commentMarks, draftFromBlocks, draftFromSelection } from "./commentMarks";
import {
  DRAFT,
  isPageThread,
  marksMoved,
  openThreads,
  ownSuggestion,
  setLiveSuggestions,
  setSuggestionTools,
  setTyping,
  setTypingChannel,
  startComment,
  suggestionStarted,
  threadsOf,
  useComments,
  type CommentDraft,
} from "../comments";
import { present } from "../slides";
import { isSuggesting, setSuggesting, useSuggesting } from "../suggesting";
import { hasSuggestions, suggestionsIn } from "../../shared/suggestions.ts";
import { mentionOf } from "../../shared/docmarkdown.ts";
import { suggesting as suggestingIn } from "./suggesting";
import { SuggestAttribute } from "./suggestStyles";
import { linkTitle } from "../linkPreviews";
import { mentionWords } from "./mentionWords";
import { finding } from "./find";
import type { MentionAttrs } from "../../shared/mention.ts";
import type { Node as PmNode } from "prosemirror-model";
import { checkForUpdate } from "../appUpdate";
import { openCollab } from "./collabConnection";
import { clearPageCache, openPageCache } from "./pageCache";
import {
  DESKTOP_RESUME,
  OFFLINE_FLUSHED,
  PAGE_CREATED,
  RECONNECT_KICK,
  notifyAuthExpired,
  pendingPages,
  reportCollabStatus,
} from "../offline/net";
import { openCsvDialog } from "../database/csvDialogs";
import { syncStatus, type SyncState, type SyncStatus } from "./syncStatus";
import { asOwnEdit, watchSubpageBlocks } from "./subpageBlocks";

export type { SyncStatus };

export interface Collaborator {
  clientId: number;
  name: string;
  color: string;
}

const collabUrl = () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/collab`;

const dictionary = {
  ...en,
  toggle_blocks: { ...en.toggle_blocks, add_block_button: "Empty toggle. Click or drop blocks inside." },
  placeholders: {
    ...en.placeholders,
    emptyDocument: "Press 'space' for AI, '/' for commands",
    default: "Press 'space' for AI, '/' for commands",
  },
};

interface Props {
  pageId: string;
  user: User;
  model: AiModel;
  theme: "light" | "dark";
  onEditor?: (editor: Editor | null) => void;
  onPresence?: (people: Collaborator[]) => void;
  onStatus?: (status: SyncStatus) => void;
  /** The page whose comments show here: the one being looked at, in a synced block. None in a preview. */
  commentsPage?: string;
  /** The page is locked from AI (itself or a page above it): no Ask AI here. The server refuses it too. */
  aiLocked?: boolean;
  /** "Lock page": read, not edited. */
  locked?: boolean;
  /**
   * Edits a synced block's content instead of a page's body (SyncedBlock.tsx).
   * `pageId` is then the page the original is on: its files, its sub-pages.
   */
  synced?: {
    id: string;
    /** The synced blocks around this content, its own included. */
    within: string[];
    onOpen: (editor: Editor, synced: () => Promise<boolean>) => () => void;
    /** Its content is there. Before that the editor is empty, and moving the cursor in it would save it so. */
    onLoaded: (editor: Editor) => void;
    /** Keys that go through to the page; true when it took one. */
    onKey: (e: React.KeyboardEvent, editor: Editor) => boolean;
  };
}

// Slash-menu icons: thin's.

/** Dispatch on window with the page id as `detail` to open AI writing at the top of that page. */
export const ASK_AI_EVENT = "kv-ask-ai";

/** What an inline block that isn't text says, for finding words in the page. */
function atomWords(n: PmNode): string {
  const { ws } = getDirectory();
  if (n.type.name === "linkMention") return linkTitle(String(n.attrs.url ?? ""));
  if (n.type.name === "inlineEquation") return String(n.attrs.expression ?? "");
  return n.type.name === "mention" && ws ? mentionWords(ws, n.attrs as MentionAttrs) : "";
}

const NO_PAGES: ReadonlySet<string> = new Set();

export function PageEditor(props: Props) {
  // A page made offline doesn't exist on the server until the queued write
  // reaches it (offline/net.ts): its editor works from the local copy alone,
  // then connects once the page is made.
  const [pending, setPending] = useState(() => pendingPages().has(props.pageId));
  useEffect(() => {
    setPending(pendingPages().has(props.pageId));
    const onCreated = (e: Event) => {
      if ((e as CustomEvent<string>).detail === props.pageId) setPending(false);
    };
    addEventListener(PAGE_CREATED, onCreated);
    return () => removeEventListener(PAGE_CREATED, onCreated);
  }, [props.pageId]);

  const syncedId = props.synced?.id;
  const docName = syncedId ? `synced:${syncedId}` : `page:${props.pageId}`;
  // A synced block's original can move to another page while it's open.
  const page = useRef(props.pageId);
  page.current = props.pageId;

  // A fresh Y.Doc + socket per page; the server persists it (Hocuspocus).
  const { doc, provider, wsProvider } = useMemo(() => {
    const doc = new Y.Doc();
    const { provider, wsProvider } = openCollab({
      url: collabUrl(),
      name: docName,
      doc,
      maxDelay: 10_000,
      connect: false,
    });
    return { doc, provider, wsProvider };
  }, [docName]);

  // Connected once it's on screen: React can draw an editor and drop it, and nothing would close that one's socket.
  useEffect(() => {
    if (!pending) void wsProvider.connect();
  }, [wsProvider, pending]);
  useEffect(
    () => () => {
      provider.destroy();
      wsProvider.destroy();
      doc.destroy();
    },
    [provider, wsProvider, doc],
  );

  const columns = useMemo(columnDrops, [provider]);
  const { commentsPage } = props;
  const commentsOf = useRef(commentsPage);
  commentsOf.current = commentsPage;
  const marks = useMemo(
    () =>
      commentMarks({
        click: (ids) => commentsOf.current && openThreads(commentsOf.current, ids),
        moved: () => commentsOf.current && marksMoved(commentsOf.current),
      }),
    [provider],
  );
  // Edits as suggestions (suggesting.ts), on the page itself: a synced block is on other pages too, so it's only read meanwhile.
  const userRef = useRef(props.user);
  userRef.current = props.user;
  const suggestions = useMemo(
    () =>
      suggestingIn({
        on: () => !!commentsOf.current && isSuggesting(commentsOf.current),
        mine: (id) => ownSuggestion(id, userRef.current.id),
        started: (id, blockId) => commentsOf.current && suggestionStarted(commentsOf.current, id, blockId, userRef.current.id),
        refused: () => blockTools.current?.say("That can't be suggested. Turn off Suggesting to do it."),
      }),
    [provider],
  );
  const find = useMemo(() => finding(atomWords), [provider]);
  const suggestingHere = useSuggesting(commentsPage ?? "");
  const suggesting = suggestingHere && !syncedId;
  const readOnly = !!props.locked || (suggestingHere && !!syncedId);
  const editor = useCreateBlockNote(
    // Not the collaboration extension alone: this also starts every editor from the same empty block. From one of
    // its own, any transaction before the body arrives (someone's cursor, say) would save that over the body.
    withCollaboration({
      collaboration: {
        fragment: doc.getXmlFragment("document-store"),
        user: { name: props.user.name, color: props.user.color },
        provider: { awareness: provider.awareness ?? undefined },
        showCursorLabels: "activity",
      },
      schema,
      dictionary,
      pasteHandler,
      // Pasted or chosen images (and files) are stored on the server, readable by whoever can open this page.
      uploadFile: (file: File) => uploadFile(page.current, file, file.name),
      // A page of this workspace opens here, anything else outside (openLink.ts).
      links: {
        onClick: (event) => {
          const href = (event.target as Element).closest("a")?.getAttribute("href");
          if (href) openLink(href, event);
          return true;
        },
      },
      extensions: [
        ToggleShortcut(),
        EquationShortcut(),
        columns.extension,
        TabsExtension(),
        marks.extension,
        find.extension,
        TableCells(),
        SuggestAttribute(),
        ...(props.synced ? [NoLoops(props.synced.within)] : [suggestions.extension]),
      ],
      dropCursor: columns.dropCursor,
      trailingBlock: !syncedId, // the page goes on right under a synced block
    }),
    [provider],
  ) as Editor;
  // New and edited links are saved with their scheme, so the link toolbar's Open works too.
  useMemo(() => {
    const create = editor.createLink.bind(editor);
    const edit = editor.editLink.bind(editor);
    editor.createLink = (url, text) => create(withScheme(url), text);
    editor.editLink = (url, text, position) => edit(withScheme(url), text, position);
  }, [editor]);

  // ⌘F looks in it (components/FindBar.tsx).
  useEffect(() => find.open(editor), [find, editor]);

  // Deleting a sub-page's block moves the page to Trash; undo brings it back.
  useEffect(() => watchSubpageBlocks(editor, props.pageId), [editor, props.pageId]);

  // Keep the Lucide icon set ready for imported callout icons.
  useEffect(() => void loadIcons(), []);

  const loaded = useRef(() => {});
  loaded.current = () => props.synced?.onLoaded(editor);
  const syncedOpen = props.synced?.onOpen;
  useEffect(() => syncedOpen?.(editor, () => reachedServer(provider)), [editor, provider, syncedOpen]);

  // The text with comments, and the text one is being written about (commentMarks.ts).
  const { comments, draft } = useComments(commentsPage ?? "");
  useEffect(() => {
    const threads = threadsOf(comments).filter((t) => !t.root.resolvedAt && !isPageThread(t) && !t.root.suggestion);
    const all = [...threads.map((t) => t.root), ...(draft ? [{ ...draft, id: DRAFT }] : [])];
    marks.show(all.map(({ id, blockId, quote, anchor }) => ({ id, blockId, quote, anchor })));
  }, [marks, comments, draft]);

  // The suggested edits in the text now, for their cards; and accepting or rejecting them.
  useEffect(() => {
    if (!commentsPage || syncedId) return;
    const fragment = doc.getXmlFragment("document-store");
    const words = (el: Y.XmlElement) => {
      if (el.nodeName === "linkMention") return linkTitle(String(el.getAttribute("url") ?? ""));
      const m = el.nodeName === "mention" ? mentionOf(el) : null;
      const { ws } = getDirectory();
      return m && ws ? `${m.kind === "page" ? "" : "@"}${mentionWords(ws, m)}` : "";
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = (by?: "undo" | "redo") => {
      clearTimeout(timer);
      timer = undefined;
      if (fragment.length) setLiveSuggestions(commentsPage, hasSuggestions(fragment) ? suggestionsIn(fragment, words) : [], by);
    };
    const changed = (_update: Uint8Array, origin: unknown) => {
      if (origin instanceof Y.UndoManager) read(origin.redoing ? "redo" : "undo");
      else timer ??= setTimeout(read, 120);
    };
    read();
    doc.on("update", changed);
    setSuggestionTools(commentsPage, {
      resolve: (ids, accept) => {
        const found = asOwnEdit(() => suggestions.resolve(fragment, ids, accept));
        read();
        if (!isTouch()) editor.prosemirrorView?.focus(); // so ⌘Z takes it back
        return found;
      },
    });
    return () => {
      clearTimeout(timer);
      doc.off("update", changed);
      setSuggestionTools(commentsPage, null);
    };
  }, [doc, editor, commentsPage, syncedId, suggestions]);
  useEffect(() => {
    if (suggesting) return () => suggestions.stop();
  }, [suggesting, suggestions]);

  /** On the selected text, or on whole blocks. */
  const comment = (blocks?: EditorBlock[]) => {
    const about: CommentDraft | null = blocks
      ? draftFromBlocks(editor, blocks)
      : (draftFromSelection(editor) ?? draftFromBlocks(editor, [editor.getTextCursorPosition().block as EditorBlock]));
    if (commentsPage && about) startComment(commentsPage, about);
  };

  const { onEditor, onPresence, onStatus } = props;
  useEffect(() => {
    onEditor?.(editor);
    return () => onEditor?.(null);
  }, [editor, onEditor]);

  // Presence.
  useEffect(() => {
    const awareness = provider.awareness;
    if (!awareness || !onPresence) return;
    const emitPresence = () => {
      const people: Collaborator[] = [];
      awareness.getStates().forEach((state, clientId) => {
        const u = (state as { user?: { name: string; color: string } }).user;
        if (u && clientId !== awareness.clientID) people.push({ clientId, name: u.name, color: u.color });
      });
      onPresence(people);
    };
    awareness.on("change", emitPresence);
    return () => awareness.off("change", emitPresence);
  }, [provider, onPresence]);

  // Who's writing a comment here ("Max is typing…").
  useEffect(() => {
    const awareness = provider.awareness;
    if (!awareness || !commentsPage || syncedId) return;
    const read = () => {
      const typing: Record<string, string[]> = {};
      awareness.getStates().forEach((state, clientId) => {
        const { user, commenting } = state as { user?: { name: string }; commenting?: string | null };
        if (user && typeof commenting === "string" && clientId !== awareness.clientID) (typing[commenting] ??= []).push(user.name);
      });
      setTyping(commentsPage, typing);
    };
    setTypingChannel(commentsPage, (thread) => awareness.setLocalStateField("commenting", thread));
    awareness.on("change", read);
    return () => {
      awareness.off("change", read);
      setTypingChannel(commentsPage, null);
      setTyping(commentsPage, {});
    };
  }, [provider, commentsPage, syncedId]);

  // Local cache + save status. The page renders from the IndexedDB copy as soon
  // as it loads, and edits made while disconnected are kept there until
  // Hocuspocus uploads them; until then the header says "Offline", not "Saved".
  const statusRef = useRef(onStatus);
  statusRef.current = onStatus;
  const userId = props.user.id;
  const pageId = syncedId ? docName : props.pageId; // what its copy on this device is kept under
  useEffect(() => {
    const cache = openPageCache(userId, pageId, doc);
    const channelId = `${pageId}:${Math.random().toString(36).slice(2, 8)}`;
    const s: SyncState = {
      connected: false,
      serverSynced: false,
      unsyncedChanges: 0,
      dirty: false,
      everSynced: false,
      cached: false,
      disconnected: false,
    };
    let alive = true;
    const emit = () => {
      if (!alive) return;
      s.serverSynced = provider.isSynced;
      s.unsyncedChanges = provider.unsyncedChanges;
      if (s.connected && s.serverSynced) {
        if (!s.everSynced) loaded.current();
        s.everSynced = true;
        if (s.unsyncedChanges === 0 && s.dirty) {
          s.dirty = false;
          cache?.setUnsynced(false);
        }
      }
      statusRef.current?.(syncStatus(s));
    };
    const onConn = ({ status }: { status: string }) => {
      s.connected = status === "connected";
      if (status === "disconnected") {
        s.disconnected = true;
        if (s.dirty || provider.unsyncedChanges > 0) cache?.setUnsynced(true);
        if (!pending) reportCollabStatus(channelId, "reconnecting");
      } else if (status === "connected") {
        reportCollabStatus(channelId, "connected");
      }
      emit();
    };
    // Local edits (not the server's, not the cache's) stay "dirty" and marked unsynced
    // in the local cache until the server actually acknowledges them — so even a sudden
    // drop, sleep, or tab close right after typing never loses an edit.
    const onUpdate = (_update: Uint8Array, origin: unknown) => {
      if (origin === provider || (cache && origin === cache.persistence)) return;
      s.dirty = true;
      cache?.setUnsynced(true);
      emit();
    };
    // The server says this page is gone or no longer ours: drop the local copy.
    // If the session expired, tell the app shell to re-check auth.
    const onAuthFailed = ({ reason }: { reason: string }) => {
      if (reason === "unauthenticated") {
        notifyAuthExpired();
        return;
      }
      // This tab runs an app from before an update: say so, its edits wait on this device.
      if (reason === "outdated") return void checkForUpdate();
      // Not on the server *yet* (made offline, its write still queued) isn't "gone".
      if (reason !== "forbidden" || pendingPages().has(pageId)) return;
      cache?.destroy();
      void clearPageCache(userId, pageId);
    };
    const onReconnectKick = () => {
      if (!alive || pending) return;
      if (wsProvider.status !== "connected") void wsProvider.connect();
    };
    void cache?.loaded.then(({ hadContent, unsynced }) => {
      s.cached = hadContent;
      if (hadContent) loaded.current();
      if (unsynced) s.dirty = true;
      emit();
    });
    doc.on("update", onUpdate);
    provider.on("status", onConn);
    provider.on("unsyncedChanges", emit);
    provider.on("synced", emit);
    provider.on("authenticationFailed", onAuthFailed);
    addEventListener(RECONNECT_KICK, onReconnectKick);
    addEventListener(OFFLINE_FLUSHED, onReconnectKick);
    addEventListener(DESKTOP_RESUME, onReconnectKick);
    emit();
    return () => {
      alive = false;
      if (s.dirty || provider.unsyncedChanges > 0) cache?.setUnsynced(true);
      reportCollabStatus(channelId, "closed");
      doc.off("update", onUpdate);
      provider.off("status", onConn);
      provider.off("unsyncedChanges", emit);
      provider.off("synced", emit);
      provider.off("authenticationFailed", onAuthFailed);
      removeEventListener(RECONNECT_KICK, onReconnectKick);
      removeEventListener(OFFLINE_FLUSHED, onReconnectKick);
      removeEventListener(DESKTOP_RESUME, onReconnectKick);
      cache?.destroy();
    };
  }, [provider, wsProvider, doc, userId, pageId, pending]);

  // Imported Markdown is applied once, by whichever client claims it first
  // after the doc has synced (so it never lands on top of existing content).
  // `provider.isSynced` / "synced" are the SERVER handshake only: the local
  // IndexedDB cache loading never counts, so an import can't land twice.
  useEffect(() => {
    if (syncedId) return;
    let done = false;
    const apply = async () => {
      if (done) return;
      done = true;
      const { markdown } = await api.post<{ markdown: string | null }>(`/api/pages/${props.pageId}/claim-import`);
      if (!markdown) return;
      const blocks = markdownBlocks(editor, markdown);
      if (blocks.length) editor.replaceBlocks(editor.document, blocks);
    };
    if (provider.isSynced) void apply();
    else provider.on("synced", apply);
    return () => {
      provider.off("synced", apply);
    };
  }, [provider, editor, props.pageId, syncedId]);

  // ── AI prompt state ──
  const [ai, setAi] = useState<(AiPromptTarget & { blockIds: string[] }) | null>(null);
  // The block the "/" was typed in, while "Link to page" is picking a note
  // (or "Linked view of database" a database).
  const [newPageAt, setNewPageAt] = useState<{ blockId: string; make: (parent: Page) => void } | null>(null);
  const [linkBlockId, setLinkBlockId] = useState<string | null>(null);
  const [linkDatabaseBlockId, setLinkDatabaseBlockId] = useState<string | null>(null);
  // The image block being cropped.
  const [cropping, setCropping] = useState<{ id: string; url: string; name: string } | null>(null);
  // The image block opened in the full-screen lightbox.
  const [lightbox, setLightbox] = useState<{ url: string; alt: string; caption?: string } | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const clickedImageId = useRef<string | null>(null);
  const cropBlock = useCallback(
    (id: string) => {
      const block = editor.getBlock(id);
      const p = block?.props as { url?: string; name?: string } | undefined;
      if (block?.type === "image" && p?.url) setCropping({ id, url: p.url, name: p.name || "image" });
    },
    [editor],
  );
  const openImageBlock = useCallback(
    (id: string): boolean => {
      const block = editor.getBlock(id);
      const p = block?.props as { url?: string; name?: string; caption?: string } | undefined;
      if (block?.type !== "image" || !p?.url) return false;
      setLightbox({ url: p.url, alt: p.name || "", caption: p.caption || undefined });
      return true;
    },
    [editor],
  );

  const blockRect = (id: string) => {
    // In this editor: two synced blocks showing the same content have blocks of the same ids.
    const el = editorRef.current?.querySelector(`.bn-block-outer[data-id="${id}"]`) ?? document.querySelector(`[data-id="${id}"]`);
    const r = el?.getBoundingClientRect();
    return r
      ? { top: r.top, left: r.left, bottom: r.bottom, width: r.width }
      : { top: 200, left: 200, bottom: 220, width: 400 };
  };

  // Read in callbacks that outlive a render (the toolbar, slash menu, shortcuts).
  const aiLocked = useRef(props.aiLocked);
  aiLocked.current = props.aiLocked;

  const openWrite = useCallback((blockId: string) => {
    if (aiLocked.current) return;
    setAi({ mode: "write", rect: blockRect(blockId), blockIds: [blockId] });
  }, []);

  const openEdit = useCallback(() => {
    if (aiLocked.current) return;
    const blocks = editor.getSelection()?.blocks ?? [editor.getTextCursorPosition().block];
    const range = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null;
    const r = range?.getBoundingClientRect();
    const rect = r && r.width ? { top: r.top, left: r.left, bottom: r.bottom, width: r.width } : blockRect(blocks[0]!.id);
    setAi({
      mode: "edit",
      rect,
      selection: selectionMarkdown(editor) || blocksMarkdown(editor, blocks as EditorBlock[]),
      blockIds: blocks.map((b) => b.id),
    });
  }, [editor]);

  /** A skill on whole blocks (the block menu, or "/" on a line with text), or writing on an empty line. */
  const openSkill = useCallback(
    (blocks: EditorBlock[], skill: Skill) => {
      const first = blocks[0];
      if (aiLocked.current || !first) return;
      const selection = blocksMarkdown(editor, blocks).trim();
      const target = { rect: blockRect(first.id), blockIds: blocks.map((b) => b.id), skill };
      setAi(selection ? { ...target, mode: "edit", selection, whole: true } : { ...target, mode: "write" });
    },
    [editor],
  );

  // Selected text goes to the open chat as a chip (aiSelection.ts).
  useEffect(() => {
    const { pageId } = props;
    const off = editor.onSelectionChange(() => {
      const text = aiLocked.current ? "" : selectedText(editor);
      const block = text.trim() ? (editor.getSelection()?.blocks[0] ?? editor.getTextCursorPosition().block) : null;
      if (block) setAiSelection({ pageId, blockId: block.id, text });
      else clearAiSelection(pageId);
    });
    return () => {
      off();
      clearAiSelection(pageId);
    };
  }, [editor, props.pageId]);
  // While you type in the chat, the text stays marked in the page.
  const inChat = useShownSelection(props.pageId);
  const marked = !!inChat && !inChat.blockIds;
  useEffect(() => {
    // Never on mount: a transaction before the page has loaded would write the empty editor over it.
    if (!marked) return;
    const show = editor.getExtension(ShowSelectionExtension)?.showSelection;
    show?.(true, "ai-chat");
    return () => show?.(false, "ai-chat");
  }, [editor, marked]);

  // The block menu's actions, made further down.
  const blockTools = useRef<ReturnType<typeof useBlockTools>>(null!);

  // An accepted AI result is saved to the chat history first, with the page
  // as it was, so the chat can undo it; then, once the edit has reached the
  // server, with how it left the page. Offline (or slow) it's applied anyway.
  const applying = useRef(false);
  const withHistory = async (markdown: string, request: string, apply: () => void) => {
    if (applying.current) return;
    applying.current = true;
    let id: string | null = null;
    try {
      const saved = api.post<{ messageId: string }>("/api/ai/inline-edits", {
        pageId: props.pageId,
        request,
        result: markdown,
        model: props.model,
      });
      id = (await Promise.race([saved, new Promise<null>((r) => setTimeout(() => r(null), 3000))]))?.messageId ?? null;
    } catch {
      /* not saved to history; the edit still goes in */
    }
    applying.current = false;
    apply();
    if (id && (await reachedServer(provider))) void api.post(`/api/ai/inline-edits/${id}/done`).catch(() => {});
  };

  const applyReplace = (markdown: string, request: string) =>
    void withHistory(markdown, request, () => {
      if (!ai) return;
      const parsed = markdownBlocks(editor, markdown.trim());
      if (ai.mode === "write") {
        const anchor = editor.getBlock(ai.blockIds[0]!);
        const empty = anchor && Array.isArray(anchor.content) && anchor.content.length === 0;
        if (anchor && empty) editor.replaceBlocks([anchor.id], parsed);
        else if (anchor) editor.insertBlocks(parsed, anchor.id, "after");
      } else {
        const first = parsed[0];
        const inlineOnly = !ai.whole && parsed.length === 1 && first && first.type === "paragraph" && ai.blockIds.length === 1;
        editor.focus();
        if (inlineOnly && Array.isArray(first.content)) editor.insertInlineContent(first.content);
        else editor.replaceBlocks(ai.blockIds, parsed);
      }
      setAi(null);
      editor.focus();
    });

  const applyInsertBelow = (markdown: string, request: string) =>
    void withHistory(markdown, request, () => {
      if (!ai) return;
      const last = ai.blockIds[ai.blockIds.length - 1]!;
      editor.insertBlocks(markdownBlocks(editor, markdown.trim()), last, "after");
      setAi(null);
      editor.focus();
    });

  // "Ask AI" on a new page's start options: write into the first block.
  useEffect(() => {
    const onAsk = (e: Event) => {
      if (syncedId || (e as CustomEvent<string>).detail !== props.pageId) return;
      const first = editor.document[0];
      if (!first) return;
      editor.setTextCursorPosition(first.id, "end");
      editor.focus();
      openWrite(first.id);
    };
    addEventListener(ASK_AI_EVENT, onAsk);
    return () => removeEventListener(ASK_AI_EVENT, onAsk);
  }, [editor, openWrite, props.pageId, syncedId]);

  // Track clicks on image blocks so hitting Space opens the lightbox even if
  // clicking a non-editable <img> didn't move DOM focus into the editor.
  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      const root = editorRef.current;
      const target = e.target instanceof Element ? e.target : null;
      if (root && target && root.contains(target)) {
        const img = target.closest('[data-content-type="image"] img.bn-visual-media');
        const blockId = img?.closest<HTMLElement>("[data-id]")?.dataset.id ?? null;
        if (blockId) {
          clickedImageId.current = blockId;
          return;
        }
        if (target.closest(".bn-formatting-toolbar")) return;
      }
      clickedImageId.current = null;
    };
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key !== " " || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      if (ai || cropping || lightbox || !clickedImageId.current) return;
      const root = editorRef.current;
      const target = e.target instanceof Element ? e.target : null;
      if (root && target && root.contains(target)) return;
      const active = document.activeElement;
      if (
        active &&
        active !== document.body &&
        active !== document.documentElement &&
        (active instanceof HTMLInputElement ||
          active instanceof HTMLTextAreaElement ||
          active instanceof HTMLSelectElement ||
          active instanceof HTMLButtonElement ||
          active instanceof HTMLAnchorElement ||
          (active instanceof HTMLElement && active.isContentEditable))
      ) {
        return;
      }
      if (openImageBlock(clickedImageId.current)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    addEventListener("mousedown", onMouseDown, true);
    addEventListener("keydown", onWindowKeyDown, true);
    return () => {
      removeEventListener("mousedown", onMouseDown, true);
      removeEventListener("keydown", onWindowKeyDown, true);
    };
  }, [ai, cropping, lightbox, openImageBlock]);

  const onDoubleClick = (e: React.MouseEvent) => {
    const target = e.target;
    if (!(target instanceof HTMLImageElement)) return;
    const imageBlock = target.closest<HTMLElement>('[data-content-type="image"]');
    if (!imageBlock) return;
    const blockId = imageBlock.closest<HTMLElement>("[data-id]")?.dataset.id;
    if (blockId && openImageBlock(blockId)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const src = target.currentSrc || target.src;
    if (src) {
      e.preventDefault();
      e.stopPropagation();
      setLightbox({ url: src, alt: target.alt || "" });
    }
  };

  // Space on a selected image opens it in the lightbox; Space on an empty line opens "write with AI" (shortcut).
  const onKeyDownCapture = (e: React.KeyboardEvent) => {
    // Pressed in a synced block here: its own editor takes it.
    const inside = e.target instanceof Element ? e.target.closest(".kv-editor") : null;
    if (inside && inside !== editorRef.current) return;
    // Pressed in a button's setup or an HTML block (or a menu opened from it): that's not the page's text.
    if (e.target instanceof Element && e.target.closest(".kv-btn-setup, .kv-html, .kv-html-add, .kv-html-backdrop, .popover")) return;
    if (inside && e.target instanceof HTMLElement && e.target === editor.domElement) {
      if (props.synced ? props.synced.onKey(e, editor) : arrowIntoSynced(e, editor)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
    }
    // The block menu's shortcuts (⌘/ opens it), on the selected blocks or the one with the cursor.
    const action = e.nativeEvent.isComposing || ai || cropping || lightbox ? null : shortcutAction(e.nativeEvent);
    // ⌘J opens the chat from anywhere (App.tsx), with the selection attached.
    if (action === "comment" && commentsPage && editor.getSelectedText()) {
      e.preventDefault();
      e.stopPropagation();
      comment();
      return;
    }
    if (action === "suggest" && commentsPage) {
      e.preventDefault();
      e.stopPropagation();
      setSuggesting(commentsPage, !isSuggesting(commentsPage));
      return;
    }
    if (action && action !== "ai" && action !== "suggest" && (action !== "unsync" || blockTools.current.canUnsync()) && e.target instanceof Element && !e.target.closest("input, textarea, select, [role='dialog'], .kv-database")) {
      e.preventDefault();
      e.stopPropagation();
      blockTools.current.shortcut(action);
      return;
    }
    if (e.target instanceof Element && e.target.closest(".ProseMirror") && !e.target.closest("input, textarea, .kv-database")) {
      const done =
        e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey
          ? openSelectedEquation(editor)
          : e.key.toLowerCase() === "e" && e.shiftKey && !e.altKey && (e.metaKey || e.ctrlKey) && addInlineEquation(editor);
      if (done) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
    }
    if (e.key !== " " || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || ai || cropping || lightbox) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest("input, textarea, select, button, [role='dialog'], .bn-formatting-toolbar, .kv-database")) {
      return;
    }
    const block = editor.getTextCursorPosition().block;
    if (block.type === "image" && openImageBlock(block.id)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (aiLocked.current) return;
    if (block.type === "paragraph" && Array.isArray(block.content) && block.content.length === 0) {
      e.preventDefault();
      openWrite(block.id);
    }
  };

  const slashItems = useCallback(
    async (query: string): Promise<SlashItem[]> => {
      const current = () => editor.getTextCursorPosition().block;
      // An inline database; a board, timeline, gallery, list or chart gets its own view and opens on it.
      const insertDatabase = async (type?: "board" | "timeline" | "gallery" | "list" | "feed" | "map" | "chart" | "dashboard") => {
        const page = await getDirectory().createDatabase(props.pageId);
        if (!page) return;
        if (type) {
          // The server names the view and fills in the rest of its config.
          const { view } = await api.post<{ view: DbView }>(`/api/databases/${page.id}/views`, { type });
          try {
            localStorage.setItem(`kv-dbview-${page.id}`, JSON.stringify(view.id));
          } catch {
            /* storage unavailable — the table view opens instead */
          }
        }
        insertOrUpdateBlockForSlashMenu(editor, { type: "database", props: { pageId: page.id } });
      };
      // /form: a new database that opens on its form, with a table of the responses beside it.
      const insertForm = async () => {
        const page = await getDirectory().createDatabase(props.pageId, { form: true });
        if (page) insertOrUpdateBlockForSlashMenu(editor, { type: "database", props: { pageId: page.id } });
      };
      // A sub-page (or full-page database) gets a link block here and opens.
      const insertSubpage = (database: boolean) => {
        const dir = getDirectory();
        void (database ? dir.createDatabase(props.pageId) : dir.createSubpage(props.pageId)).then((page) => {
          if (!page) return;
          insertOrUpdateBlockForSlashMenu(editor, { type: "pageLink", props: { pageId: page.id } });
          dir.navigate(`/p/${page.id}`);
        });
      };

      const all: SlashItem[] = [
        ...after(
          after(
            blockItems(editor),
            "toggle_list",
            {
              id: "page",
              title: "Page",
              aliases: ["page", "subpage", "child"],
              group: BASIC,
              icon: <FileText {...ico} />,
              onItemClick: () => insertSubpage(false),
            },
            {
              id: "link-page",
              title: "Link to page",
              aliases: ["link", "link page", "link to page", "mention", "note", "existing"],
              group: BASIC,
              icon: <FileSymlink {...ico} />,
              onItemClick: () => setLinkBlockId(current().id),
            },
          ),
          "inline_equation",
          ...(syncedId
            ? []
            : [
                {
                  id: "synced_block",
                  title: "Synced block",
                  aliases: ["sync", "synced", "synced block", "copy and sync", "mirror", "transclusion"],
                  group: ADVANCED,
                  icon: <SyncedBlockIcon {...ico} />,
                  onItemClick: () => blockTools.current.insertSynced(),
                },
              ]),
        ),
        {
          id: "table-view",
          title: "Table view",
          aliases: ["database", "db", "inline", "table view"],
          group: DATABASE,
          icon: <Table {...ico} />,
          onItemClick: () => void insertDatabase(),
        },
        {
          id: "board-view",
          title: "Board view",
          aliases: ["board", "kanban", "database", "db"],
          group: DATABASE,
          icon: <SquareKanban {...ico} />,
          onItemClick: () => void insertDatabase("board"),
        },
        {
          id: "timeline-view",
          title: "Timeline view",
          aliases: ["timeline", "gantt", "roadmap", "database", "db"],
          group: DATABASE,
          icon: <ChartNoAxesGantt {...ico} />,
          onItemClick: () => void insertDatabase("timeline"),
        },
        {
          id: "gallery-view",
          title: "Gallery view",
          aliases: ["gallery", "cards", "grid", "database", "db"],
          group: DATABASE,
          icon: <LayoutGrid {...ico} />,
          onItemClick: () => void insertDatabase("gallery"),
        },
        {
          id: "list-view",
          title: "List view",
          aliases: ["list view", "database", "db"],
          group: DATABASE,
          icon: <LayoutList {...ico} />,
          onItemClick: () => void insertDatabase("list"),
        },
        {
          id: "feed-view",
          title: "Feed view",
          aliases: ["feed", "posts", "updates", "journal", "database", "db"],
          group: DATABASE,
          icon: <Rss {...ico} />,
          onItemClick: () => void insertDatabase("feed"),
        },
        {
          id: "map-view",
          title: "Map view",
          aliases: ["map", "places", "location", "pins", "database", "db"],
          group: DATABASE,
          icon: <MapPinned {...ico} />,
          onItemClick: () => void insertDatabase("map"),
        },
        {
          id: "chart-view",
          title: "Chart view",
          aliases: ["chart", "graph", "bar", "line", "donut", "pie", "database", "db"],
          group: DATABASE,
          icon: <ChartColumn {...ico} />,
          onItemClick: () => void insertDatabase("chart"),
        },
        {
          id: "dashboard-view",
          title: "Dashboard view",
          aliases: ["dashboard", "dash", "widgets", "database", "db"],
          group: DATABASE,
          icon: <LayoutDashboard {...ico} />,
          onItemClick: () => void insertDatabase("dashboard"),
        },
        {
          id: "form",
          title: "Form",
          aliases: ["form", "form view", "survey", "questions", "questionnaire", "poll", "rsvp", "sign up", "database", "db"],
          group: DATABASE,
          icon: <ClipboardList {...ico} />,
          onItemClick: () => void insertForm(),
        },
        {
          id: "csv",
          title: "CSV",
          aliases: ["csv", "import", "spreadsheet", "excel", "sheet", "table", "database", "db"],
          group: DATABASE,
          icon: <FileSpreadsheet {...ico} />,
          onItemClick: () =>
            openCsvDialog({
              kind: "import",
              parentId: props.pageId,
              onMade: (page) => page.parentId === props.pageId && insertOrUpdateBlockForSlashMenu(editor, { type: "database", props: { pageId: page.id } }),
            }),
        },
        {
          id: "linked-database",
          title: "Linked view of database",
          aliases: ["linked", "linked view", "linked database", "database", "db", "existing", "view of"],
          group: DATABASE,
          icon: <ArrowUpRight {...ico} />,
          onItemClick: () => setLinkDatabaseBlockId(current().id),
        },
        {
          id: "full-page-database",
          title: "Full-page database",
          aliases: ["database", "db", "full page"],
          group: DATABASE,
          icon: <Database {...ico} />,
          onItemClick: () => insertSubpage(true),
        },
      ];
      // As suggestions, lines only: list.
      const offered = commentsPage && isSuggesting(commentsPage) ? all.slice(0, all.findIndex((i) => i.id === "check_list") + 1) : all;
      // Picking an item remembers it, so it shows under "Suggested" next time.
      const items = offered.map((item) => ({
        ...item,
        onItemClick: () => {
          rememberSlashItem(item.id);
          item.onItemClick();
        },
      }));
      const SUGGESTED = "Suggested";
      const ask: SlashItem = {
        id: "ask-ai",
        title: "Ask AI",
        aliases: ["ai", "write", "claude", "generate", "summarize", "brainstorm"],
        group: SUGGESTED,
        hint: "space",
        icon: <AiAvatar size={18} />,
        onItemClick: () => openWrite(current().id),
      };
      const asks = aiLocked.current ? [] : [ask];
      if (query) {
        // Skills come up by name; they aren't in the list you browse.
        const skills = aiLocked.current || offered !== all ? [] : matchSkills(skillsFor("inPage"), query);
        return [
          ...byName(filterSuggestionItems([...asks, ...items], query), query),
          ...skills.map(
            (s): SlashItem => ({
              id: `skill-${s.id}`,
              title: s.title,
              group: "Skills",
              icon: <SkillIcon icon={s.icon} size={18} />,
              onItemClick: () => openSkill([current() as EditorBlock], s),
            }),
          ),
        ];
      }
      const recent = recentSlashIds()
        .map((id) => items.find((i) => i.id === id))
        .filter((i): i is SlashItem => !!i)
        .slice(0, 3)
        .map((i) => ({ ...i, group: SUGGESTED }));
      return [...asks, ...recent, ...items];
    },
    [editor, openWrite, openSkill, props.pageId, syncedId, commentsPage],
  );

  // @ menu: people, pages and dates; [[ and + for pages alone (mentionMenu.tsx).
  const mentionMenus = useMemo(() => {
    const make = (title: string, parentId: string) =>
      void getDirectory()
        .ws?.createPage({ parentId, title, placed: parentId === props.pageId })
        .then((page) => mentionPage(editor, page.id))
        .catch((err: Error) => blockTools.current?.say(`Couldn't make the page: ${err.message}`));
    const newPages: NewPages = {
      inside: (title) => make(title, props.pageId),
      elsewhere: (title) => setNewPageAt({ blockId: editor.getTextCursorPosition().block.id, make: (parent) => make(title, parent.id) }),
    };
    // Nothing to offer: out of the way, or its Enter would do nothing.
    const orClose = async (items: SlashItem[]) => {
      if (!items.length) queueMicrotask(() => editor.getExtension(SuggestionMenu)?.closeMenu());
      return items;
    };
    return {
      at: (query: string) => orClose(mentionItems(editor, query, props.pageId, newPages)),
      brackets: (query: string) => orClose(linkItems(editor, query, props.pageId, newPages, "[[")),
      plus: (query: string) => orClose(linkItems(editor, query, props.pageId, newPages, "+")),
    };
  }, [editor, props.pageId]);

  // The toolbar must be one stable component: an inline function is a new
  // component type on every render, so React remounts the toolbar whenever
  // focus moves — dropping the clicked button and closing its menus.
  const toolbarActions = useRef({ openEdit, comment, crop: cropBlock });
  toolbarActions.current = { openEdit, comment, crop: cropBlock };
  const Toolbar = useMemo(
    () =>
      function KvFormattingToolbar() {
        // Nothing to format on a selected database, sub-page, equation, button, table of contents, bookmark, embed or HTML.
        const block = editor.getTextCursorPosition().block;
        if (editor.prosemirrorState.selection instanceof CellSelection) return null; // cells have a menu of their own (TableTools.tsx)
        if (["database", "pageLink", "equation", "button", "syncedBlock", "tableOfContents", "breadcrumb", "bookmark", "embed", "html"].includes(block.type)) return null;
        return (
          <FormattingToolbar>
            {!aiLocked.current && <AskAiButton key="ask-ai" onClick={() => toolbarActions.current.openEdit()} />}
            {getFormattingToolbarItems().filter((item) => !(commentsOf.current && isSuggesting(commentsOf.current)) || !PAGE_ONLY.test(String(item.key)))}
            {editor.isEditable && block.type !== "image" && <EquationButton key="equation" onClick={() => addInlineEquation(editor)} />}
            {block.type === "image" && (block.props as { url?: string }).url && editor.isEditable && (
              <CropButton key="crop" onClick={() => toolbarActions.current.crop(block.id)} />
            )}
            {commentsOf.current && <CommentButton key="comment" onClick={() => toolbarActions.current.comment()} />}
            {commentsOf.current && <SuggestButton key="suggest" pageId={commentsOf.current} />}
          </FormattingToolbar>
        );
      },
    [editor],
  );

  // "Turn into database" on a table: the server swaps the table for an
  // inline database in the live document once it has every local edit.
  const turnIntoDatabase = useCallback(
    async (blockId: string) => {
      try {
        if (!(await reachedServer(provider))) throw new Error("Not connected to the server. Try again once the page has synced.");
        await api.post(`/api/pages/${props.pageId}/table-to-database`, { blockId, from: syncedId });
      } catch (err) {
        alert(`Couldn't turn the table into a database: ${(err as Error).message}`);
      }
    },
    [provider, props.pageId, syncedId],
  );

  // Touch screens: no drag handles (on mobile) and, in place of
  // the floating toolbar, a bar on top of the keyboard.
  const touch = useIsTouch();
  const tools = useBlockTools({
    editor,
    pageId: props.pageId,
    syncedId,
    touch,
    aiLocked: !!props.aiLocked,
    onPresent: commentsPage && !syncedId ? (id) => present(props.pageId, id) : undefined,
    synced: () => reachedServer(provider),
    onComment: commentsPage ? comment : undefined,
    suggesting: suggesting,
    onSuggest: commentsPage ? () => setSuggesting(commentsPage, !isSuggesting(commentsPage)) : undefined,
    onTurnIntoDatabase: (id) => void turnIntoDatabase(id),
    onSkill: openSkill,
  });
  blockTools.current = tools;
  // What the synced blocks here need from this editor (SyncedBlock.tsx).
  const { user, model, theme, synced } = props;
  const host = useMemo<SyncedHost>(
    () => ({
      editor,
      pageId: props.pageId,
      user,
      model,
      theme,
      aiLocked: !!props.aiLocked,
      locked: !!props.locked,
      commentsPage,
      within: synced?.within ?? [],
      openMenu: (id, handle) => blockTools.current.open(id, handle),
      unsync: (id) => blockTools.current.unsyncBlock(id),
      toast: (text) => blockTools.current.say(text),
    }),
    [editor, props.pageId, user, model, theme, props.aiLocked, props.locked, commentsPage, synced?.within],
  );
  const askFromBar = (selection: boolean) => {
    if (selection) openEdit();
    else openWrite(editor.getTextCursorPosition().block.id);
  };

  return (
    <div ref={editorRef} className="kv-editor" onKeyDownCapture={onKeyDownCapture} onDoubleClick={onDoubleClick}>
      <SyncedHostContext.Provider value={host}>
        <BlockNoteView
          editor={editor}
          editable={!readOnly}
          theme={props.theme}
          formattingToolbar={false}
          slashMenu={false}
          sideMenu={false}
          tableHandles={false}
        >
          <TableTools editor={editor} off={readOnly || suggesting} />
          {!touch && <FormattingToolbarController formattingToolbar={Toolbar} />}
          {!touch && (
            <OpenBlockMenu.Provider value={tools.open}>
              <KvSideMenuController />
            </OpenBlockMenu.Provider>
          )}
          <SuggestionMenuController triggerCharacter="/" getItems={slashItems} suggestionMenuComponent={SlashMenu} />
          <SuggestionMenuController triggerCharacter="@" getItems={mentionMenus.at} shouldOpen={atWordStart} suggestionMenuComponent={SlashMenu} />
          <SuggestionMenuController triggerCharacter="[[" getItems={mentionMenus.brackets} suggestionMenuComponent={SlashMenu} />
          <SuggestionMenuController triggerCharacter="+" getItems={mentionMenus.plus} shouldOpen={atWordStart} suggestionMenuComponent={SlashMenu} />
        </BlockNoteView>
      </SyncedHostContext.Provider>
      {touch && (
        <MobileToolbar
          editor={editor}
          onAskAi={props.aiLocked ? undefined : askFromBar}
          onComment={commentsPage ? () => comment() : undefined}
          suggesting={suggesting}
          onSuggest={commentsPage ? () => setSuggesting(commentsPage, !isSuggesting(commentsPage)) : undefined}
          onCrop={cropBlock}
          onBlockMenu={() => blockTools.current.shortcut("menu")}
        />
      )}
      {tools.ui}
      <PasteMenu editor={editor} suggesting={suggesting} />
      {newPageAt && (
        <LinkPageMenu
          editor={editor}
          blockId={newPageAt.blockId}
          onClose={() => setNewPageAt(null)}
          move={{ exclude: NO_PAGES, label: "Add the page in…", onPick: newPageAt.make }}
        />
      )}
      {linkBlockId && (
        <LinkPageMenu editor={editor} blockId={linkBlockId} onClose={() => setLinkBlockId(null)} />
      )}
      {linkDatabaseBlockId && (
        <LinkPageMenu
          editor={editor}
          blockId={linkDatabaseBlockId}
          onClose={() => setLinkDatabaseBlockId(null)}
          onPickDatabase={(database) =>
            // The server makes the block's link id and first view (a copy of the database's first).
            void api
              .post<{ linkId: string }>(`/api/databases/${database.id}/links`)
              .then(({ linkId }) =>
                insertOrUpdateBlockForSlashMenu(editor, { type: "database", props: { pageId: database.id, linkId } }),
              )
              .catch((err: Error) => alert(`Couldn't add a linked view: ${err.message}`))
          }
        />
      )}
      {cropping && (
        <ImageCropDialog
          url={cropping.url}
          name={cropping.name}
          pageId={props.pageId}
          onClose={() => {
            setCropping(null);
            editor.focus();
          }}
          onDone={(url) => {
            if (editor.getBlock(cropping.id)) editor.updateBlock(cropping.id, { props: { url } } as never);
            setCropping(null);
            editor.focus(); // so ⌘Z brings the original back
          }}
        />
      )}
      {lightbox && (
        <ImageLightbox
          url={lightbox.url}
          alt={lightbox.alt}
          caption={lightbox.caption}
          onClose={() => {
            setLightbox(null);
            editor.focus();
          }}
        />
      )}
      {ai && (
        <AiPrompt
          target={ai}
          pageId={props.pageId}
          model={props.model}
          theme={props.theme}
          onClose={() => {
            setAi(null);
            editor.focus();
          }}
          onReplace={applyReplace}
          onInsertBelow={applyInsertBelow}
        />
      )}
    </div>
  );
}

function AskAiButton({ onClick }: { onClick: () => void }) {
  const Components = useComponentsContext()!;
  return (
    <Components.FormattingToolbar.Button
      className="kv-askai-btn"
      mainTooltip="Edit or explain the selected text"
      icon={<AiAvatar size={16} />}
      onClick={onClick}
    >
      <span className="kv-askai-label">Edit with AI</span>
    </Components.FormattingToolbar.Button>
  );
}

function CropButton({ onClick }: { onClick: () => void }) {
  const Components = useComponentsContext()!;
  return (
    <Components.FormattingToolbar.Button mainTooltip="Crop image" icon={<Crop size={14} />} label="Crop" onClick={onClick} />
  );
}

function EquationButton({ onClick }: { onClick: () => void }) {
  const Components = useComponentsContext()!;
  return (
    <Components.FormattingToolbar.Button
      mainTooltip="Create equation"
      secondaryTooltip={isMac() ? "⌘⇧E" : "Ctrl+Shift+E"}
      icon={<InlineEquationIcon size={16} strokeWidth={1.8} />}
      label="Create equation"
      onClick={onClick}
    />
  );
}

/** The selected text, as Markdown when it has equations or mentions in it, or "" with none selected. */
function selectionMarkdown(editor: Editor): string {
  const text = selectedText(editor);
  if (!text) return "";
  const markdown = toMarkdown(editor, settledText(editor.getSelectionCutBlocks().blocks as EditorBlock[]));
  return needsPageParser(markdown) ? markdown : text;
}

function CommentButton({ onClick }: { onClick: () => void }) {
  const Components = useComponentsContext()!;
  return (
    <Components.FormattingToolbar.Button
      mainTooltip="Comment"
      icon={<MessageSquare size={14} />}
      label="Comment"
      onClick={onClick}
    />
  );
}

/** What the toolbar leaves out while suggesting: these change a line's place or look, which can't be suggested. */
const PAGE_ONLY = /^(textAlign|nestBlock|unnestBlock|tableCellMerge|file|replaceFile)/;

/** Turns suggesting on and off: last button in the toolbar. */
function SuggestButton({ pageId }: { pageId: string }) {
  const Components = useComponentsContext()!;
  const on = useSuggesting(pageId);
  return (
    <Components.FormattingToolbar.Button
      mainTooltip={on ? "Stop suggesting" : "Suggest edits"}
      secondaryTooltip={shortcutHint("suggest")}
      icon={<PenLine size={14} />}
      label={on ? "Stop suggesting" : "Suggest edits"}
      isSelected={on}
      onClick={() => setSuggesting(pageId, !on)}
    />
  );
}

/** Resolves true once every local edit has reached the server, false if that takes too long. */
function reachedServer(provider: HocuspocusProvider, ms = 10_000): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      provider.off("unsyncedChanges", check);
      resolve(ok);
    };
    const check = () => {
      if (provider.unsyncedChanges === 0) finish(true);
    };
    const timer = setTimeout(() => finish(false), ms);
    provider.on("unsyncedChanges", check);
    check();
  });
}

// Kept for parity with markdown export.
export function exportMarkdown(editor: Editor): string {
  return blocksMarkdown(editor, editor.document);
}
