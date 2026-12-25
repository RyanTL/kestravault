import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  ArrowUp,
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  FileInput,
  FileText,
  History,
  Loader2,
  ScrollText,
  SquarePen,
  Square,
  TextSelect,
  Trash2,
  X,
} from "lucide-react";
import {
  AI_REVIEW_CHANGED,
  api,
  followReply,
  uploadAttachment,
  type AiEffort,
  type AiModel,
  type AiModelInfo,
  type ChatAttachment,
  type ChatQuote,
  type Page,
  type Skill,
  type ThreadMessage,
  type ThreadSummary,
  CHATS_CHANGED,
} from "../api";
import { announceDone, askForNotifications, watchReply } from "../aiWatch";
import { ChangesCard, WorkLog } from "./AiReview";
import { RoutineCard } from "./RoutinesView";
import { pageTitle, useLocalPref } from "../store";
import { isTouch } from "../mobile";
import { Markdown } from "./Markdown";
import { AiAvatar } from "./AiAvatar";
import { chatOpened, setAiSelection, useAiSelection } from "../aiSelection";
import { ProviderLogo } from "./ProviderLogo";
import {
  AttachButton,
  ModelMenu,
  SCOPES,
  ScopeMenu,
  SheetHeader,
  shortLabel,
  useSheetDrag,
  type Scope,
} from "./ChatControls";
import type { Editor } from "../editor/schema";
import { markdownBlocks } from "../editor/pageMarkdown";
import { ROUTINES_CHANGED, routineOfThread, showingChat } from "../routines";
import { SKILLS_PATH, loadSkills, matchSkills, newSkill, setChatSkill, skillsFor, useChatSkill, useSkills } from "../skills";
import { getDirectory } from "../directory";
import { SkillIcon } from "./SkillMenu";
import { SkillPicker, slashAt } from "./SkillPicker";

// ── Kestra AI chat (⌘J) ──────────────────────────────────────────────────────
// AI side chat: ask about the current page, the whole workspace, or
// nothing at all. Workspace answers cite pages as /p/<id> links, which open in
// place. Chats are threads saved per user on the server, and replies are
// written there too: closing the panel or reloading only stops *reading* a
// reply, which picks up where it left off when the thread is opened again.

/** The thread last open in this browser, so a reply still being written can be resumed after a reload. */
const LAST_THREAD = "kv-chat-thread";
const remember = (id: string | null) => {
  try {
    if (id) localStorage.setItem(LAST_THREAD, id);
    else localStorage.removeItem(LAST_THREAD);
  } catch {
    /* storage unavailable */
  }
};
const remembered = (): string | null => {
  try {
    return localStorage.getItem(LAST_THREAD);
  } catch {
    return null;
  }
};

const SUGGESTIONS = [
  "Summarize this page",
  "List the action items on this page",
  "What do we know about…",
  "Draft a project plan for…",
];

/** A file in the composer: uploading, ready to send, or failed. */
interface Pending {
  key: string;
  name: string;
  /** Object URL for an image's thumbnail. */
  preview?: string;
  att?: ChatAttachment;
  error?: string;
}

const MAX_FILES = 10;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
/** Longest side sent to the model; bigger images are scaled down first (Claude reads ~1.5k px anyway). */
const MAX_IMAGE_SIDE = 2048;

/**
 * Images the model can't take as they are (HEIC, huge photos, over 4 MB) are
 * redrawn as a JPEG no larger than MAX_IMAGE_SIDE. Everything else is sent
 * untouched; the server decides what it can read.
 */
async function prepare(file: File): Promise<{ blob: Blob; name: string }> {
  if (!file.type.startsWith("image/") || file.type === "image/svg+xml") return { blob: file, name: file.name };
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return { blob: file, name: file.name };
  const fits = IMAGE_TYPES.includes(file.type) && file.size < 4 * 1024 * 1024;
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
  if (fits && scale === 1) return { blob: file, name: file.name };
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#fff"; // JPEG has no transparency
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.86));
  if (!blob) return { blob: file, name: file.name };
  return { blob, name: `${file.name.replace(/\.[^.]+$/, "") || "image"}.jpg` };
}

const STATUS_NOTE: Partial<Record<ThreadMessage["status"], string>> = {
  stopped: "Stopped.",
  interrupted: "Interrupted: the server restarted before this reply finished.",
};

/** The side panel's width: from 320px up to 800px, leaving the page at least half the window. */
const clampWidth = (w: number) => Math.round(Math.max(320, Math.min(w, 800, window.innerWidth / 2)));

export function ChatPanel(props: {
  page?: Page;
  editor: Editor | null;
  model: AiModel;
  models: AiModelInfo[];
  onModel: (m: AiModel) => void;
  /** Phone: a bottom sheet you pull down to close, instead of a side panel. */
  sheet?: boolean;
  /** The native app's Kestra AI screen (nativeShell.ts): the phone layout, filling a sheet the app draws and drags itself. */
  screen?: boolean;
  onClose: () => void;
  onNavigate: (path: string) => void;
  /** A question handed over from ⌘K ("Ask Kestra AI"); sent once on open. */
  initialQuestion?: string;
  onInitialQuestionUsed?: () => void;
  /** A saved chat picked in the sidebar's Chats list; loaded on open. */
  initialChatId?: string;
}) {
  const [threadId, setThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [input, setInput] = useState("");
  const [scope, setScope] = useState<Scope>(props.page ? "page" : "workspace");
  const [history, setHistory] = useState<ThreadSummary[] | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [files, setFiles] = useState<Pending[]>([]);
  // What's selected in the page, sent along with the next message.
  const quote = useAiSelection();
  useEffect(chatOpened, []);
  // The skill the next message runs, and the "/" being typed to pick one.
  const skill = useChatSkill();
  const allSkills = useSkills();
  const chatSkills = useMemo(() => skillsFor("inChat", allSkills), [allSkills]);
  const [slash, setSlash] = useState<{ from: number; query: string } | null>(null);
  const [slashSel, setSlashSel] = useState(0);
  // Closed with Escape: stays closed for that "/".
  const slashOff = useRef<number | null>(null);
  const found = useMemo(() => (slash ? matchSkills(chatSkills, slash.query) : []), [chatSkills, slash]);
  useEffect(() => setSlashSel(0), [slash?.query]);
  // Put there by a Run button: say what to run it on, or just send.
  useEffect(() => {
    if (skill && !isTouch()) inputRef.current?.focus();
  }, [skill]);
  // Attached from the page (the block menu's Ask AI) while the chat was already open: type away.
  useEffect(() => {
    if (quote?.blockIds && !isTouch()) inputRef.current?.focus();
  }, [quote]);
  const [dragging, setDragging] = useState(false);
  const [effort, setEffort] = useLocalPref<AiEffort>("kv-effort", "high");
  // The side panel's width, dragged from its left edge; saved when the drag ends.
  const [savedWidth, setSavedWidth] = useLocalPref<number | null>("kv-chat-width", null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const width = dragWidth ?? savedWidth;
  const [menu, setMenu] = useState<"model" | "scope" | null>(null);
  const modelBtn = useRef<HTMLButtonElement>(null);
  const scopeBtn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const sheet = !!props.sheet;
  const close = useSheetDrag(panel, backdrop, sheet && !props.screen, props.onClose);
  const modelInfo = props.models.find((m) => m.id === props.model);
  const follower = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  /** How much text each reply had at its latest step: more since means it's writing, not thinking. */
  const stepMark = useRef<Record<string, number>>({});
  // The latest thread and messages, for handing a running reply to the background watcher on close.
  const live = useRef({ threadId, messages });
  live.current = { threadId, messages };

  const last = messages.at(-1);
  const streaming = last?.role === "assistant" && last.status === "streaming";
  const busy = sending || streaming;
  const uploading = files.some((f) => !f.att && !f.error);
  const ready = files.filter((f) => f.att);

  function addFiles(list: Iterable<File>) {
    const room = MAX_FILES - files.length;
    const picked = [...list].slice(0, Math.max(0, room));
    if (!picked.length) return setError(`Attach at most ${MAX_FILES} files to one message.`);
    for (const file of picked) {
      const key = Math.random().toString(36).slice(2);
      const preview = file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
      setFiles((fs) => [...fs, { key, name: file.name || "Pasted image", preview }]);
      void prepare(file)
        .then(({ blob, name }) => uploadAttachment(blob, name || "image.png"))
        .then((att) => setFiles((fs) => fs.map((f) => (f.key === key ? { ...f, att } : f))))
        .catch((err: Error) => setFiles((fs) => fs.map((f) => (f.key === key ? { ...f, error: err.message } : f))));
    }
  }

  function removeFile(key: string) {
    setFiles((fs) => {
      const f = fs.find((x) => x.key === key);
      if (f?.preview) URL.revokeObjectURL(f.preview);
      return fs.filter((x) => x.key !== key);
    });
  }

  // On a phone the keyboard would cover half the chat the moment it opens; tap the field to type.
  useEffect(() => {
    if (!isTouch()) inputRef.current?.focus();
  }, [threadId]);
  // iOS can leave the page scrolled after the keyboard goes away, pushing the sheet's header off screen.
  useEffect(() => {
    if (!sheet) return;
    const onBlur = () => setTimeout(() => window.scrollY && window.scrollTo(0, 0), 60);
    addEventListener("focusout", onBlur);
    return () => removeEventListener("focusout", onBlur);
  }, [sheet]);
  useEffect(() => {
    if (props.initialQuestion) {
      setScope("workspace");
      void send(props.initialQuestion, "workspace");
      props.onInitialQuestionUsed?.();
    } else if (props.initialChatId) void loadThread(props.initialChatId);
    else {
      // Reopened (or reloaded) while a reply was still being written: resume it.
      const id = remembered();
      if (id)
        void api
          .get<{ thread: ThreadSummary }>(`/api/ai/threads/${id}`)
          .then((r) => (r.thread.streaming ? loadThread(id) : undefined))
          .catch(() => remember(null));
    }
    return release;
  }, []);
  // Kept or undone from a page's banner: refresh the cards here.
  useEffect(() => {
    if (!threadId) return;
    const refresh = () =>
      void api
        .get<{ messages: ThreadMessage[] }>(`/api/ai/threads/${threadId}`)
        .then((got) =>
          setMessages((ms) => ms.map((m) => ({ ...m, changes: got.messages.find((x) => x.id === m.id)?.changes ?? m.changes }))),
        )
        .catch(() => {});
    addEventListener(AI_REVIEW_CHANGED, refresh);
    return () => removeEventListener(AI_REVIEW_CHANGED, refresh);
  }, [threadId]);
  // A routine's chat: its runs show up as they start.
  useEffect(() => {
    showingChat(threadId);
    const onRun = () => {
      if (!threadId || !routineOfThread(threadId) || live.current.messages.at(-1)?.status === "streaming") return;
      void loadThread(threadId);
    };
    addEventListener(ROUTINES_CHANGED, onRun);
    return () => {
      showingChat(null);
      removeEventListener(ROUTINES_CHANGED, onRun);
    };
  }, [threadId]);
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [messages]);
  useEffect(() => {
    if (!input && inputRef.current) inputRef.current.style.height = "";
  }, [input]);
  useEffect(() => {
    if (!props.page && scope === "page") setScope("workspace");
  }, [props.page, scope]);

  /** Stop reading this chat; a reply still running is watched in the background so its end is announced. */
  function release() {
    follower.current?.abort();
    const { threadId: tid, messages: ms } = live.current;
    const tail = ms.at(-1);
    if (tid && tail?.role === "assistant" && tail.status === "streaming") watchReply(tid, tail.id, tail.content.length);
  }

  /** The reply's stored state (timing, changes) once it ends. */
  async function settleMessage(tid: string, mid: string) {
    const got = await api.get<{ messages: ThreadMessage[] }>(`/api/ai/threads/${tid}`).catch(() => null);
    const stored = got?.messages.find((m) => m.id === mid);
    // Earlier replies too: this one may have undone what they changed.
    const changes = new Map(got?.messages.map((m) => [m.id, m.changes]));
    if (stored)
      setMessages((ms) =>
        ms.map((m) =>
          m.id === mid ? { ...m, ...stored, content: m.content || stored.content } : { ...m, changes: changes.get(m.id) ?? m.changes },
        ),
      );
    return stored;
  }

  /** Read a reply from `from` on, then settle it to its final stored state. */
  async function follow(tid: string, mid: string, from: number) {
    follower.current?.abort();
    const ctrl = new AbortController();
    follower.current = ctrl;
    try {
      const end = await followReply(
        tid,
        mid,
        from,
        (text, offset) =>
          setMessages((ms) =>
            ms.map((m) => (m.id === mid ? { ...m, content: m.content.slice(0, offset - text.length) + text } : m)),
          ),
        ctrl.signal,
        (steps, current) =>
          setMessages((ms) =>
            ms.map((m) => {
              if (m.id !== mid) return m;
              if (steps.length !== (m.steps?.length ?? 0)) stepMark.current[mid] = m.content.length;
              return { ...m, steps, current };
            }),
          ),
      );
      if (!end) return; // we stopped reading (switched chats or closed the panel)
      setMessages((ms) =>
        ms.map((m) => (m.id === mid ? { ...m, status: end.status, error: end.error, current: null, updatedAt: Date.now() } : m)),
      );
      dispatchEvent(new Event(CHATS_CHANGED));
      const stored = await settleMessage(tid, mid);
      announceDone({ threadId: tid, messageId: mid, status: end.status, changes: stored?.changes ?? null, background: false });
    } catch (err) {
      if (!ctrl.signal.aborted) setError((err as Error).message);
    }
  }

  /** The "/" at the cursor opens the list of skills. */
  function trackSlash(el: HTMLTextAreaElement) {
    const at = el.selectionStart === el.selectionEnd ? slashAt(el.value, el.selectionStart) : null;
    if (!at || at.from !== slashOff.current) slashOff.current = null;
    const next = at && slashOff.current === null ? at : null;
    setSlash((cur) => (cur?.from === next?.from && cur?.query === next?.query ? cur : next));
  }

  function pickSkill(s: Skill) {
    setChatSkill(s);
    if (slash) setInput((t) => (t.slice(0, slash.from) + t.slice(slash.from + slash.query.length + 1)).trimStart());
    setSlash(null);
    inputRef.current?.focus();
  }

  async function send(text: string, scopeOverride?: Scope, withQuote = true) {
    const quoted = withQuote ? quote : null;
    let content = text.trim();
    let running = withQuote ? skill : null;
    // "/weekly-update for Monday", typed whole.
    const named = running ? null : /^\/([^\s/]+)(?:\s+|$)/.exec(content);
    const typed = named && chatSkills.find((s) => s.slug === named[1]!.toLowerCase());
    if (typed) {
      running = typed;
      content = content.slice(named[0].length).trim();
    }
    const sent = files;
    const attachments = ready.map((f) => f.att!.id);
    if ((!content && !attachments.length && !running) || busy || uploading) return;
    setInput("");
    setSlash(null);
    if (running) setChatSkill(null);
    setFiles([]);
    if (quoted) setAiSelection(null);
    setError("");
    setSending(true);
    if ((scopeOverride ?? scope) !== "none") askForNotifications();
    try {
      let tid = threadId;
      if (!tid) {
        const { thread } = await api.post<{ thread: ThreadSummary }>("/api/ai/threads", { pageId: props.page?.id });
        tid = thread.id;
        setThreadId(tid);
        remember(tid);
      }
      const { userMessage, reply } = await api.post<{ userMessage: ThreadMessage; reply: ThreadMessage }>(
        `/api/ai/threads/${tid}/messages`,
        {
          content,
          attachments,
          quote: quoted ? { pageId: quoted.pageId, blockId: quoted.blockId, text: quoted.text } : undefined,
          skill: running?.id,
          pageId: props.page?.id,
          scope: scopeOverride ?? scope,
          model: props.model,
          effort: modelInfo?.efforts?.includes(effort) ? effort : undefined,
        },
      );
      for (const f of sent) if (f.preview) URL.revokeObjectURL(f.preview);
      // The server kept what earlier replies here changed when this one started (as does).
      const kept = messages.some((m) => m.changes?.review === "pending");
      setMessages((ms) => [
        ...ms.map((m) => (m.changes?.review === "pending" ? { ...m, changes: { ...m.changes, review: "kept" as const } } : m)),
        userMessage,
        reply,
      ]);
      if (kept) dispatchEvent(new Event(AI_REVIEW_CHANGED)); // page banners close
      dispatchEvent(new Event(CHATS_CHANGED));
      setSending(false);
      if (running) void loadSkills(); // the most used come first
      await follow(tid, reply.id, 0);
    } catch (err) {
      setError((err as Error).message);
      setInput((cur) => cur || content);
      setFiles((cur) => (cur.length ? cur : sent));
      if (quoted) setAiSelection(quoted);
      if (running) setChatSkill(running);
    } finally {
      setSending(false);
    }
  }

  /** Another screen, from the chat: on a phone the chat covers it, so it closes. */
  function leaveTo(path: string) {
    setSlash(null);
    if (sheet && !props.screen) props.onClose();
    props.onNavigate(path);
  }

  function stop() {
    if (threadId) void api.post(`/api/ai/threads/${threadId}/stop`).catch((err: Error) => setError(err.message));
  }

  function newChat() {
    release(); // stop reading only; a reply in progress keeps going
    setThreadId(null);
    remember(null);
    setMessages([]);
    setError("");
    setHistory(null);
  }

  async function openHistory() {
    if (history) return setHistory(null);
    const { threads } = await api.get<{ threads: ThreadSummary[] }>("/api/ai/threads");
    setHistory(threads);
  }

  async function loadThread(id: string) {
    if (id !== live.current.threadId) release();
    else follower.current?.abort();
    try {
      const got = await api.get<{ thread: ThreadSummary; messages: ThreadMessage[] }>(`/api/ai/threads/${id}`);
      setThreadId(got.thread.id);
      remember(got.thread.id);
      setMessages(got.messages);
      setError("");
      setHistory(null);
      const tail = got.messages.at(-1);
      if (tail?.role === "assistant" && tail.status === "streaming") void follow(id, tail.id, tail.content.length);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function deleteThread(id: string) {
    await api.del(`/api/ai/threads/${id}`);
    setHistory((h) => h?.filter((x) => x.id !== id) ?? null);
    if (id === threadId) newChat();
    dispatchEvent(new Event(CHATS_CHANGED));
  }

  function insertIntoPage(md: string) {
    const editor = props.editor;
    if (!editor) return;
    const blocks = markdownBlocks(editor, md);
    const end = editor.document[editor.document.length - 1];
    if (end) editor.insertBlocks(blocks, end, "after");
  }

  const scopeLabel = scope === "page" && props.page ? pageTitle(props.page) : SCOPES[scope].label;

  const body = (
    <aside
      ref={panel}
      className={`right-panel chat${sheet ? " is-sheet" : ""}${props.screen ? " is-screen" : ""}${dragging ? " is-dragging" : ""}`}
      style={!sheet && width ? ({ "--panel-w": `${clampWidth(width)}px` } as CSSProperties) : undefined}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        addFiles(e.dataTransfer.files);
      }}
    >
      {!sheet && (
        <div
          className="chat-resize"
          title="Drag to resize · double-click to reset"
          onDoubleClick={() => setSavedWidth(null)}
          onPointerDown={(e) => {
            e.preventDefault();
            const right = panel.current!.getBoundingClientRect().right;
            let w = panel.current!.offsetWidth;
            const move = (ev: PointerEvent) => {
              w = clampWidth(right - ev.clientX);
              setDragWidth(w);
            };
            const up = () => {
              removeEventListener("pointermove", move);
              removeEventListener("pointerup", up);
              document.body.classList.remove("is-resizing");
              setSavedWidth(w);
              setDragWidth(null);
            };
            document.body.classList.add("is-resizing");
            addEventListener("pointermove", move);
            addEventListener("pointerup", up);
          }}
        />
      )}
      {sheet ? (
        <SheetHeader historyOpen={!!history} onHistory={() => void openHistory()} onNew={newChat} />
      ) : (
      <div className="rp-head">
        <AiAvatar size={18} />
        <span className="rp-title">Kestra AI</span>
        <span className="grow" />
        <button className="icon-btn" title="Chat history" onClick={() => void openHistory()}>
          <History size={15} />
        </button>
        <button className="icon-btn" title="New chat" onClick={newChat}>
          <SquarePen size={15} />
        </button>
        <button className="icon-btn" title="Close" onClick={props.onClose}>
          <X size={15} />
        </button>
      </div>
      )}

      {history && (
        <div className="chat-history">
          {!history.length && <div className="dim pad">No saved chats yet.</div>}
          {history.map((h) => (
            <div key={h.id} className={`chat-history-row${h.id === threadId ? " is-active" : ""}`}>
              <button className="grow" onClick={() => void loadThread(h.id)}>
                {h.title || "New chat"}
                <span className="dim"> · {h.streaming ? "answering…" : new Date(h.updatedAt).toLocaleDateString()}</span>
              </button>
              <button className="icon-btn" title="Delete chat" onClick={() => void deleteThread(h.id)}>
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="chat-scroll" ref={scroller}>
        {!messages.length && !sending && (
          <div className="chat-empty">
            <AiAvatar size={36} />
            <h3>How can I help?</h3>
            <p className="dim">Ask about this page, search the workspace, or draft something new.</p>
            <div className="chat-suggestions">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  onClick={() => {
                    if (s.endsWith("…")) {
                      setInput(s.slice(0, -1));
                      inputRef.current?.focus();
                    } else void send(s, undefined, false);
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) =>
          m.role === "user" ? (
            <div key={m.id} className="msg-user-wrap">
              {m.skill && <SentSkill skill={m.skill} onNavigate={props.onNavigate} />}
              {m.quote && <SentQuote quote={m.quote} onNavigate={props.onNavigate} />}
              {m.attachments?.length ? <SentFiles files={m.attachments} /> : null}
              {m.content && <div className="msg msg-user">{m.content}</div>}
            </div>
          ) : (
            <div key={m.id} className="msg msg-ai">
              <WorkLog
                message={m}
                writing={m.content.length > (stepMark.current[m.id] ?? 0)}
                onNavigate={props.onNavigate}
              />
              {m.content && <Markdown text={m.content} onNavigate={props.onNavigate} />}
              {m.status === "error" && <div className="chat-error">{m.error || "The AI request failed."}</div>}
              {STATUS_NOTE[m.status] && <div className="dim msg-note">{STATUS_NOTE[m.status]}</div>}
              {[...new Set(m.steps.flatMap((s) => s.routineId ?? []))].map((id) => (
                <RoutineCard key={id} id={id} />
              ))}
              {m.changes && m.status !== "streaming" && (
                <ChangesCard
                  messageId={m.id}
                  changes={m.changes}
                  onNavigate={props.onNavigate}
                  onChanges={(changes) => setMessages((ms) => ms.map((x) => (x.id === m.id ? { ...x, changes } : x)))}
                />
              )}
              {m.status !== "streaming" && m.content && (
                <div className="msg-actions">
                  <button
                    title="Copy"
                    onClick={() => {
                      void navigator.clipboard.writeText(m.content);
                      setCopied(m.id);
                      setTimeout(() => setCopied(null), 1400);
                    }}
                  >
                    {copied === m.id ? <Check size={13} /> : <Copy size={13} />}
                  </button>
                  {props.editor && (
                    <button title="Add to page" onClick={() => insertIntoPage(m.content)}>
                      <FileInput size={13} /> Add to page
                    </button>
                  )}
                </div>
              )}
            </div>
          ),
        )}
        {sending && (
          <div className="msg msg-ai">
            <div className="typing">
              <span />
              <span />
              <span />
            </div>
          </div>
        )}
        {error && <div className="chat-error">{error}</div>}
      </div>

      <div className="composer">
        {slash && (
          <SkillPicker
            skills={found}
            selected={slashSel}
            onPick={pickSkill}
            onLibrary={() => leaveTo(SKILLS_PATH)}
            onNew={() => {
              const { ws } = getDirectory();
              if (ws) void newSkill(ws).then((id) => leaveTo(`/p/${id}`)).catch((err: Error) => setError(err.message));
            }}
          />
        )}
        {skill && (
          <div className="composer-quote is-skill" title={skill.description ?? skill.title}>
            <SkillIcon icon={skill.icon} size={14} />
            <span className="name">{skill.title}</span>
            <button className="remove" title="Remove" onClick={() => setChatSkill(null)}>
              <X size={11} />
            </button>
          </div>
        )}
        {quote && (
          <div className="composer-quote" title={quote.text.slice(0, 600)}>
            <TextSelect size={14} />
            <span className="name">{oneLine(quote.text)}</span>
            <button className="remove" title="Remove" onClick={() => setAiSelection(null)}>
              <X size={11} />
            </button>
          </div>
        )}
        {files.length > 0 && (
          <div className="composer-files">
            {files.map((f) => (
              <div key={f.key} className={`composer-file${f.error ? " failed" : ""}`} title={f.error ?? f.name}>
                {f.preview ? <img src={f.preview} alt="" /> : <FileText size={14} />}
                {!f.preview && <span className="name">{f.name}</span>}
                {!f.att && !f.error && (
                  <span className="busy">
                    <Loader2 size={14} className="spin" />
                  </span>
                )}
                {f.error && (
                  <span className="busy">
                    <CircleAlert size={14} />
                  </span>
                )}
                <button className="remove" title="Remove" onClick={() => removeFile(f.key)}>
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
        <textarea
          ref={inputRef}
          value={input}
          rows={sheet ? 1 : 2}
          placeholder={
            skill
              ? "Add details, or just send…"
              : files.length
                ? "Ask about these files…"
                : quote
                  ? "Ask about this…"
                  : sheet
                    ? "Ask AI"
                    : chatSkills.length
                      ? "Ask anything, or / for skills…"
                      : "Ask anything…"
          }
          onChange={(e) => {
            setInput(e.target.value);
            grow(e.target);
            trackSlash(e.target);
          }}
          onSelect={(e) => trackSlash(e.currentTarget)}
          onBlur={() => setSlash(null)}
          onPaste={(e) => {
            const pasted = [...e.clipboardData.files];
            if (!pasted.length) return;
            e.preventDefault();
            addFiles(pasted);
          }}
          onKeyDown={(e) => {
            if (slash && !e.nativeEvent.isComposing) {
              const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
              const pick = (e.key === "Enter" || e.key === "Tab") && !e.shiftKey ? found[slashSel] : undefined;
              if (e.key === "Escape") {
                slashOff.current = slash.from;
                setSlash(null);
              } else if (step && found.length) setSlashSel((slashSel + step + found.length) % found.length);
              else if (pick) pickSkill(pick);
              if (step || pick || e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                return;
              }
            }
            // With nothing typed, backspace takes the skill off.
            if (e.key === "Backspace" && skill && !input) setChatSkill(null);
            // A phone's return key adds a line; the arrow sends.
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !sheet) {
              e.preventDefault();
              void send(input);
            }
          }}
        />
        <div className="composer-bar">
          <AttachButton sheet={sheet} onFiles={addFiles} />
          <button
            ref={scopeBtn}
            className={`composer-chip${menu === "scope" ? " is-open" : ""}`}
            title="What the AI can read"
            onClick={() => setMenu((m) => (m === "scope" ? null : "scope"))}
          >
            {SCOPES[scope].icon}
            {!sheet && <span>{scopeLabel}</span>}
          </button>
          <span className="grow" />
          <button
            ref={modelBtn}
            className={`composer-chip model-chip${menu === "model" ? " is-open" : ""}`}
            title="Model and effort"
            onClick={() => setMenu((m) => (m === "model" ? null : "model"))}
          >
            {modelInfo && <ProviderLogo provider={modelInfo.provider} size={sheet ? 18 : 15} />}
            <span>{modelInfo ? shortLabel(modelInfo) : props.model}</span>
            {!sheet && <ChevronDown size={12} />}
          </button>
          {streaming ? (
            <button className="send-btn" title="Stop" onClick={stop}>
              <Square size={11} fill="currentColor" />
            </button>
          ) : (
            <button
              className="send-btn"
              title={uploading ? "Uploading…" : "Send"}
              disabled={(!input.trim() && !ready.length && !skill) || sending || uploading}
              onClick={() => void send(input)}
            >
              <ArrowUp size={sheet ? 17 : 14} />
            </button>
          )}
        </div>
        {menu === "model" && (
          <ModelMenu
            anchor={modelBtn}
            models={props.models}
            model={props.model}
            effort={effort}
            onModel={props.onModel}
            onEffort={setEffort}
            onClose={() => setMenu(null)}
          />
        )}
        {menu === "scope" && (
          <ScopeMenu
            anchor={scopeBtn}
            scope={scope}
            hasPage={!!props.page}
            pageName={props.page ? pageTitle(props.page) : undefined}
            onScope={setScope}
            onClose={() => setMenu(null)}
          />
        )}
      </div>
    </aside>
  );

  if (!sheet || props.screen) return body;
  return (
    <>
      <div ref={backdrop} className="chat-sheet-backdrop" onClick={close} />
      {body}
    </>
  );
}

/** The composer grows with its text, up to a few lines, then scrolls. */
function grow(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 200);

/** The page text a sent message was about; opens where it was. */
function SentQuote({ quote, onNavigate }: { quote: ChatQuote; onNavigate: (path: string) => void }) {
  const path = `/p/${quote.pageId}${quote.blockId ? `#${quote.blockId}` : ""}`;
  return (
    <a
      href={path}
      className="msg-quote"
      title={quote.text.slice(0, 600)}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        onNavigate(path);
      }}
    >
      <TextSelect size={14} />
      <span className="name">{oneLine(quote.text)}</span>
    </a>
  );
}

/** The skill a sent message ran; opens its page. */
function SentSkill({ skill, onNavigate }: { skill: { id: string; title: string }; onNavigate: (path: string) => void }) {
  const path = `/p/${skill.id}`;
  return (
    <a
      href={path}
      className="msg-quote is-skill"
      title="Open this skill"
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        onNavigate(path);
      }}
    >
      <ScrollText size={14} />
      <span className="name">{skill.title}</span>
    </a>
  );
}

/** The files on a sent message: image thumbnails (open full size) and file chips. */
function SentFiles(props: { files: ChatAttachment[] }) {
  return (
    <div className="msg-files">
      {props.files.map((f) => {
        const url = `/api/ai/attachments/${f.id}`;
        return f.kind === "image" ? (
          <a key={f.id} href={url} target="_blank" rel="noreferrer" className="msg-file-img" title={f.name}>
            <img src={url} alt={f.name} loading="lazy" />
          </a>
        ) : (
          <a key={f.id} href={url} target="_blank" rel="noreferrer" className="msg-file" title={f.name}>
            <FileText size={14} />
            <span>{f.name}</span>
          </a>
        );
      })}
    </div>
  );
}
