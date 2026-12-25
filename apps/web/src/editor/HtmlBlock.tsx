import { createReactBlockSpec } from "@blocknote/react";
import { ArrowUp, Calculator, ChartColumn, CircleHelp, CodeXml, Ellipsis, Gamepad2, Maximize2, Minimize2, Pointer, Presentation, ShieldCheck, Square, Timer, TriangleAlert, Upload, X } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MAX_HTML, cleanName, declaredIn, htmlTitle, looksLikeHtml, readDatabases, readSites, writeSites } from "../../shared/html.ts";
import { AiAvatar } from "../components/AiAvatar";
import { allow, useAllowed } from "../htmlAccess";
import { isTouch } from "../mobile";
import { pageTitle } from "../store";
import { isSuggesting } from "../suggesting";
import { useDirectory } from "../directory";
import { HtmlFrame, type Given } from "./HtmlFrame";
import { stopHtml, useHtmlJob, writeHtml, type HtmlJob } from "./htmlJobs";
import { Caption } from "./LinkBlocks";
import { openWhenAdded, useOpenWhenAdded } from "./openWhenAdded";
import type { Editor } from "./schema";
import { SyncedHostContext, type SyncedHost } from "./syncedHost";
import { useAnchored } from "./useAnchored";
import { useResize } from "./useResize";

// ── The HTML block ───────────────────────────────────────────────────────────
// a small page that runs in the page, uploaded, pasted or made by
// Kestra AI. Its name and buttons are over it. A click lets you use it (until
// then the page scrolls past it as past a picture), and it can fill the window.
// What it may do is in shared/html.ts.

interface HtmlProps {
  code: string;
  name: string;
  caption: string;
  network: string;
  reads: string;
  edits: string;
  width: number;
  height: number;
}

const part = (name: string) => (blockId: string) => `${blockId}:${name}`;
const codeOf = part("code");
const fullOf = part("full");
const askOf = part("ask");
/** From the block menu: its code, the whole window, or a word to Kestra AI. */
export const editHtmlCode = (blockId: string): void => openWhenAdded(codeOf(blockId));
export const fullHtml = (blockId: string): void => openWhenAdded(fullOf(blockId));
export const askHtml = (blockId: string): void => openWhenAdded(askOf(blockId));
export const replaceHtml = openWhenAdded;

export function downloadHtml({ code, name }: { code: string; name: string }): void {
  const url = URL.createObjectURL(new Blob([code], { type: "text/html" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "page"}.html`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const TOO_LONG = `That's more than a block can hold (${MAX_HTML / 1_000_000} MB). Add it as a file instead.`;

/** What new code brings: its title, and what it says it uses. */
function madeOf(code: string, network: string): Partial<HtmlProps> {
  const own = declaredIn(code);
  const title = htmlTitle(code);
  return { code: code.trim(), ...(title ? { name: title } : {}), network: writeSites([network, ...own.network]), reads: own.reads.join(", "), edits: own.edits.join(", ") };
}

/** The databases a block names, as this person sees them. One it names by title is looked up. */
function useDatabases(reads: string, edits: string): Given[] {
  const { pages } = useDirectory();
  const find = (key: string) => {
    if (/^[0-9a-f-]{36}$/.test(key)) return { id: key, title: pages.get(key) ? pageTitle(pages.get(key)) : "" };
    const named = [...pages.values()].find((p) => p.isDatabase && !p.archivedAt && p.title.trim().toLowerCase() === key.toLowerCase());
    return { id: named?.id ?? "", title: key };
  };
  const out = new Map<string, Given>();
  for (const [written, edit] of [[edits, true], [reads, false]] as const)
    for (const key of readDatabases(written)) {
      const { id, title } = find(key);
      if (!out.has(id || title)) out.set(id || title, { id, title, edit });
    }
  return [...out.values()];
}
const itemOf = (d: Given) => `${d.edit ? "edit" : "read"}:${d.id}`;

function HtmlView({ id, props, editor }: { id: string; props: HtmlProps; editor: Editor }) {
  const { code, name, caption } = props;
  const context = useContext(SyncedHostContext);
  // In a preview, or in what a button inserts, it's only its name.
  const host = context?.editor === editor ? context : null;
  const block = useRef<HTMLDivElement>(null);
  const job = useHtmlJob(id);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const editable = !!host && editor.isEditable && !(host.commentsPage && isSuggesting(host.commentsPage));
  useOpenWhenAdded(id, () => editable && setAdding(true));
  useOpenWhenAdded(codeOf(id), () => editable && setEditing(true));
  const set = (next: Partial<HtmlProps>) => {
    if (editor.getBlock(id)) editor.updateBlock(id, { props: next } as never);
  };
  /** New code in place of what's there. False when it's too long. */
  const put = (next: string, called?: string): boolean => {
    if (next.length > MAX_HTML) {
      host?.toast(TOO_LONG);
      return false;
    }
    set({ name: called ?? name, ...madeOf(next, code ? props.network : "") });
    setAdding(false);
    setEditing(false);
    return true;
  };

  if (!host)
    return (
      <div className="kv-html" contentEditable={false}>
        <div className="kv-link-empty">
          <CodeXml size={20} strokeWidth={1.6} />
          {name || "HTML"}
        </div>
      </div>
    );

  const make = (asked: string) => {
    setAdding(false);
    void writeHtml(id, { asked, code: "", pageId: host.pageId, model: host.model }, (next) => put(next));
  };
  return (
    <div ref={block} className="kv-html" contentEditable={false}>
      {code ? (
        <>
          <Running id={id} props={props} host={host} editable={editable} job={job} set={set} />
          <Caption id={id} caption={caption} editor={editor} />
        </>
      ) : job ? (
        <Making job={job} onStop={() => stopHtml(id)} onAgain={() => make(job.asked)} />
      ) : (
        <button type="button" className="kv-link-empty" disabled={!editable} onClick={() => setAdding(true)}>
          <CodeXml size={20} strokeWidth={1.6} />
          Create or upload HTML
        </button>
      )}
      {adding && block.current && (
        <AddCard
          anchor={block.current}
          ai={!host.aiLocked}
          onClose={() => setAdding(false)}
          onCode={put}
          onWrite={() => {
            setAdding(false);
            setEditing(true);
          }}
          onAsk={make}
        />
      )}
      {editing && <CodeEditor code={code} name={name} onClose={() => setEditing(false)} onSave={(next) => (next.trim() === code ? setEditing(false) : put(next))} />}
    </div>
  );
}

// ── Running ──

type Notice = { kind: "blocked"; site: string } | { kind: "link"; address: string };

function Running({ id, props, host, editable, job, set }: { id: string; props: HtmlProps; host: SyncedHost; editable: boolean; job: HtmlJob | undefined; set: (next: Partial<HtmlProps>) => void }) {
  const { code, name, network, width, height } = props;
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  /** Clicked into: until then the page is over it, and a scroll goes past it. */
  const [live, setLive] = useState(false);
  const [full, setFull] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [without, setWithout] = useState(false);
  const [before, setBefore] = useState<(Partial<HtmlProps> & { code: string }) | null>(null);
  const { size, grips } = useResize(frame, set, () => box.current!.parentElement!.clientWidth);
  useOpenWhenAdded(fullOf(id), () => setFull(true));
  useOpenWhenAdded(askOf(id), () => editable && !host.aiLocked && setAsking(""));

  // What it wants to use, and what this person said it may.
  const wants = readSites(network);
  const allowed = useAllowed(id, !!network || !!props.reads || !!props.edits);
  const named = useDatabases(props.reads, props.edits);
  const databases = named.filter((d) => d.id && d.title);
  const asks = [...wants.map((s) => `net:${s}`), ...databases.map(itemOf)];
  const missing = allowed && asks.filter((item) => !allowed.includes(item) && !(item.startsWith("read:") && allowed.includes(item.replace("read:", "edit:"))));
  const waiting = asks.length > 0 && !without && (allowed === null || !!missing?.length);

  // New code or access starts it over: what was wrong before may not be now.
  const start = `${without} ${asks.join()} ${code}`;
  const [started, setStarted] = useState(start);
  if (started !== start) {
    setStarted(start);
    setProblem(null);
    setNotice(null);
  }

  // The whole window is the browser's top layer: the frame stays where it is, so it doesn't start over.
  useLayoutEffect(() => {
    if (full) box.current?.showPopover();
  }, [full]);
  useEffect(() => {
    if (!full && !live) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || (e.target instanceof Element && e.target.closest(".kv-html-ask"))) return;
      e.preventDefault();
      e.stopPropagation();
      setFull(false);
      setLive(false);
    };
    const down = (e: PointerEvent) => {
      if (!full && !frame.current?.contains(e.target as Node)) setLive(false);
    };
    addEventListener("keydown", key, true);
    addEventListener("pointerdown", down, true);
    return () => {
      removeEventListener("keydown", key, true);
      removeEventListener("pointerdown", down, true);
    };
  }, [full, live]);

  const change = (asked: string) =>
    void writeHtml(id, { asked, code, pageId: host.pageId, model: host.model }, (next) => {
      setBefore({ code, name, network, reads: props.reads, edits: props.edits });
      set(madeOf(next, network));
    });

  const canAsk = editable && !host.aiLocked;
  return (
    <div
      ref={box}
      popover={full ? "manual" : undefined}
      className={`kv-html-box${full ? " is-full" : ""}`}
      style={full ? undefined : { width: size?.width ?? (width || undefined) }}
    >
      <div className="kv-html-head">
        <Name name={name} editable={editable} onName={(next) => set({ name: next })} />
        {problem && (
          <button type="button" className="kv-html-problem" title={`Its code stopped: ${problem}`} aria-label={`Its code stopped: ${problem}`} onClick={() => (canAsk ? setAsking(`Fix this error: ${problem}`) : host.toast(problem))}>
            <TriangleAlert size={15} strokeWidth={2} />
          </button>
        )}
        {canAsk && (
          <button type="button" title="Edit with AI" aria-label="Edit with AI" aria-pressed={asking !== null} onClick={() => setAsking(asking === null ? "" : null)}>
            <AiAvatar size={16} />
          </button>
        )}
        <button type="button" title={full ? "Close full screen (Esc)" : "Open in full screen"} aria-label={full ? "Close full screen" : "Open in full screen"} onClick={() => setFull(!full)}>
          {full ? <Minimize2 size={15} strokeWidth={1.8} /> : <Maximize2 size={14} strokeWidth={1.8} />}
        </button>
        {!full && (
          <button type="button" title="More" aria-label="More" onClick={(e) => host.openMenu(id, e.currentTarget.getBoundingClientRect())}>
            <Ellipsis size={16} strokeWidth={1.8} />
          </button>
        )}
      </div>
      {(asking !== null || job) && canAsk && (
        <AskBar
          start={asking ?? ""}
          job={job}
          undo={
            before && before.code !== code
              ? () => {
                  set(before);
                  setBefore(null);
                }
              : null
          }
          onAsk={change}
          onStop={() => stopHtml(id)}
          onClose={() => {
            stopHtml(id);
            setAsking(null);
            setBefore(null);
          }}
        />
      )}
      {notice && (
        <div className="kv-html-notice" role="status">
          {notice.kind === "blocked" ? (
            <>
              <span>
                It tried to load something from <b>{notice.site}</b>, which it isn’t allowed to.
              </span>
              {editable && (
                <button
                  type="button"
                  onClick={() => {
                    setNotice(null);
                    setWithout(false);
                    const sites = writeSites([...wants, notice.site]);
                    void allow(id, readSites(sites).map((s) => `net:${s}`)).catch(() => undefined);
                    set({ network: sites });
                  }}
                >
                  Allow
                </button>
              )}
            </>
          ) : (
            <>
              <span>
                Open <b>{notice.address.replace(/^https?:\/\//, "").slice(0, 90)}</b>?
              </span>
              <button
                type="button"
                onClick={() => {
                  setNotice(null);
                  window.open(notice.address, "_blank", "noopener,noreferrer");
                }}
              >
                Open
              </button>
            </>
          )}
          <button type="button" className="is-close" title="Dismiss" aria-label="Dismiss" onClick={() => setNotice(null)}>
            <X size={14} />
          </button>
        </div>
      )}
      <div ref={frame} className={`kv-embed kv-html-frame${size ? " is-resizing" : ""}${live ? " is-live" : ""}`} aria-busy={!!job?.running}>
        {waiting ? (
          <Permission name={name} sites={wants.filter((s) => missing?.includes(`net:${s}`))} databases={databases.filter((d) => missing?.includes(itemOf(d)))} known={allowed !== null} onAllow={() => void allow(id, asks).catch(() => undefined)} onWithout={() => setWithout(true)} />
        ) : (
          <HtmlFrame
            id={id}
            code={code}
            name={name}
            sites={without ? [] : wants}
            databases={without ? [] : databases}
            theme={host.theme}
            height={full ? null : (size?.height ?? height)}
            focused={live || full}
            says={{
              onError: setProblem,
              onBlocked: (site) => !without && setNotice((n) => n ?? { kind: "blocked", site }),
              onLink: (address) => setNotice({ kind: "link", address }),
              onEscape: () => {
                setFull(false);
                setLive(false);
              },
            }}
          />
        )}
        {!waiting && !live && !full && (
          <button type="button" className="kv-html-cover" aria-label={`Interact with ${name || "this block"}`} onClick={() => setLive(true)}>
            <span>
              <Pointer size={16} strokeWidth={1.8} /> Interact
            </span>
          </button>
        )}
        {editable && !full && grips(!waiting)}
      </div>
    </div>
  );
}

function Name({ name, editable, onName }: { name: string; editable: boolean; onName: (name: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null)
    return (
      <button type="button" className="kv-html-name" disabled={!editable} title={editable ? "Rename" : undefined} onClick={() => setDraft(name)}>
        {name || "HTML"}
      </button>
    );
  const leave = (save: boolean) => {
    setDraft(null);
    if (save && cleanName(draft) !== name) onName(cleanName(draft));
  };
  return (
    <input
      className="kv-html-name"
      autoFocus
      value={draft}
      maxLength={120}
      placeholder="HTML"
      aria-label="Name"
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => leave(true)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter" || e.key === "Escape") leave(e.key === "Enter");
      }}
    />
  );
}

/** What it asks to use, before it runs. */
function Permission({ name, sites, databases, known, onAllow, onWithout }: { name: string; sites: string[]; databases: Given[]; known: boolean; onAllow: () => void; onWithout: () => void }) {
  return (
    <div className="kv-html-permission">
      {known && (
        <>
          <ShieldCheck size={22} strokeWidth={1.5} />
          <p>
            <b>{name || "This block"}</b> asks to
          </p>
          <ul>
            {databases.map((d) => (
              <li key={d.id}>
                {d.edit ? "See and change" : "See"} <b>{d.title}</b>
              </li>
            ))}
            {sites.map((s) => (
              <li key={s}>
                Load from <b>{s}</b>
              </li>
            ))}
          </ul>
          <div>
            <button type="button" className="btn btn-primary" onClick={onAllow}>
              Allow
            </button>
            <button type="button" className="btn btn-outline" onClick={onWithout}>
              Run without
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ── Kestra AI ──

/** The line under its name to say what should change. */
function AskBar({ start, job, undo, onAsk, onStop, onClose }: { start: string; job: HtmlJob | undefined; undo: (() => void) | null; onAsk: (what: string) => void; onStop: () => void; onClose: () => void }) {
  const [value, setValue] = useState(start);
  const [seen, setSeen] = useState(start);
  if (seen !== start) {
    setSeen(start);
    setValue(start);
  }
  const field = useRef<HTMLInputElement>(null);
  const running = !!job?.running;
  useEffect(() => {
    if (!running) field.current?.focus({ preventScroll: true });
  }, [running, start]);
  const send = () => {
    if (!value.trim()) return;
    onAsk(value.trim());
    setValue("");
  };
  return (
    <div className="kv-html-ask">
      <div className="kv-html-field">
        <AiAvatar size={18} />
        {running ? (
          <span className="shimmer kv-html-doing">Changing it…</span>
        ) : (
          <input
            ref={field}
            value={value}
            placeholder={undo ? "Tell AI what else to change…" : "Tell AI what to change…"}
            aria-label="What to change"
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") send();
              else if (e.key === "Escape") onClose();
            }}
          />
        )}
        {undo && !running && (
          <button type="button" className="btn btn-outline" onClick={undo}>
            Undo
          </button>
        )}
        <SendOrStop running={running} ready={!!value.trim()} onSend={send} onStop={onStop} />
        {!running && (
          <button type="button" className="icon-btn" title="Close" aria-label="Close" onClick={onClose}>
            <X size={15} />
          </button>
        )}
      </div>
      {job?.error && <p className="is-error">{job.error}</p>}
    </div>
  );
}

function SendOrStop({ running, ready, onSend, onStop }: { running: boolean; ready: boolean; onSend: () => void; onStop: () => void }) {
  return running ? (
    <button type="button" className="ai-card-send" title="Stop" aria-label="Stop" onClick={onStop}>
      <Square size={12} fill="currentColor" />
    </button>
  ) : (
    <button type="button" className="ai-card-send" title="Send" aria-label="Send" disabled={!ready} onClick={onSend}>
      <ArrowUp size={14} />
    </button>
  );
}

/** While a new one is written: its code going by. */
function Making({ job, onStop, onAgain }: { job: HtmlJob; onStop: () => void; onAgain: () => void }) {
  return (
    <div className="kv-html-making">
      <div className="kv-html-field">
        <AiAvatar size={18} />
        {job.error ? <span className="is-error">{job.error}</span> : <span className="shimmer kv-html-doing">Making it…</span>}
        {job.error && (
          <button type="button" className="btn btn-outline" onClick={onAgain}>
            Try again
          </button>
        )}
        {job.error ? (
          <button type="button" className="icon-btn" title="Close" aria-label="Close" onClick={onStop}>
            <X size={15} />
          </button>
        ) : (
          <SendOrStop running ready={false} onSend={onStop} onStop={onStop} />
        )}
      </div>
      {job.running && <pre aria-hidden>{job.text.slice(-900) || " "}</pre>}
    </div>
  );
}

// ── Adding one ──

const IDEAS = [
  { name: "Calculator", Icon: Calculator, start: "A calculator for " },
  { name: "Chart", Icon: ChartColumn, start: "A chart of " },
  { name: "Timer", Icon: Timer, start: "A timer for " },
  { name: "Quiz", Icon: CircleHelp, start: "A quiz about " },
  { name: "Slides", Icon: Presentation, start: "A few slides about " },
  { name: "Game", Icon: Gamepad2, start: "A small game where " },
];

function AddCard({ anchor, ai, onClose, onCode, onWrite, onAsk }: { anchor: HTMLElement; ai: boolean; onClose: () => void; onCode: (code: string, called?: string) => void; onWrite: () => void; onAsk: (what: string) => void }) {
  const card = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const pos = useAnchored(anchor, card, 6);
  const [value, setValue] = useState("");
  const [over, setOver] = useState(false);
  const [wrong, setWrong] = useState("");
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!isTouch()) (field.current ?? card.current)?.focus({ preventScroll: true });
    const down = (e: MouseEvent) => {
      if (!card.current?.contains(e.target as Node)) close.current();
    };
    document.addEventListener("mousedown", down, true);
    return () => document.removeEventListener("mousedown", down, true);
  }, []);
  const take = async (file: File | undefined) => {
    if (!file) return;
    if (!/\.html?$/i.test(file.name) && file.type !== "text/html") return setWrong("That isn’t an HTML file.");
    if (file.size > MAX_HTML) return setWrong(TOO_LONG);
    const code = await file.text();
    if (code.trim()) onCode(code, cleanName(file.name.replace(/\.html?$/i, "")));
    else setWrong("That file is empty.");
  };
  const pick = (start: string) => {
    setValue(start);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(start.length, start.length);
    });
  };
  const send = () => value.trim() && onAsk(value.trim());
  return createPortal(
    <div
      ref={card}
      className="kv-html-add"
      role="dialog"
      aria-label="Add HTML"
      tabIndex={-1}
      style={pos}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") onClose();
      }}
    >
      <label
        className={`kv-html-drop${over ? " is-over" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOver(false);
          void take(e.dataTransfer.files[0]);
        }}
      >
        <Upload size={18} strokeWidth={1.6} />
        <span>
          <b>Upload HTML file</b>
          <span>{isTouch() ? "From your files" : "Or drag and drop here"}</span>
        </span>
        <input type="file" accept=".html,.htm,text/html" onChange={(e) => void take(e.target.files?.[0])} />
      </label>
      {wrong && <p className="is-error">{wrong}</p>}
      {ai && (
        <>
          <div className="kv-html-label">Create with AI</div>
          <div className="kv-html-ideas">
            {IDEAS.map(({ name, Icon, start }) => (
              <button key={name} type="button" className={value.startsWith(start) ? "is-on" : undefined} onClick={() => pick(start)}>
                <Icon size={19} strokeWidth={1.5} />
                {name}
              </button>
            ))}
          </div>
          <div className="kv-html-describe">
            {/* The words again, unseen, set the height. */}
            <div data-value={`${value} `}>
              <textarea
                ref={field}
                rows={1}
                value={value}
                placeholder="Or describe your idea…"
                aria-label="Describe your idea"
                onChange={(e) => setValue(e.target.value)}
                onPaste={(e) => {
                  const text = e.clipboardData.getData("text/plain");
                  if (value.trim() || !looksLikeHtml(text)) return;
                  e.preventDefault();
                  onCode(text);
                }}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  send();
                }}
              />
            </div>
            <SendOrStop running={false} ready={!!value.trim()} onSend={send} onStop={onClose} />
          </div>
        </>
      )}
      <button type="button" className="kv-html-write" onClick={onWrite}>
        <CodeXml size={16} strokeWidth={1.6} /> Paste or write the code
      </button>
    </div>,
    document.querySelector(".app") ?? document.body,
  );
}

// ── Its code ──

function CodeEditor({ code, name, onClose, onSave }: { code: string; name: string; onClose: () => void; onSave: (code: string) => void }): ReactNode {
  const [draft, setDraft] = useState(code);
  const [sure, setSure] = useState(false);
  const leave = () => (draft === code || sure ? onClose() : setSure(true));
  return createPortal(
    <div className="modal-backdrop kv-html-backdrop" onMouseDown={leave}>
      <div
        className="modal kv-html-code"
        role="dialog"
        aria-modal="true"
        aria-label="Edit code"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            leave();
          } else if ((e.metaKey || e.ctrlKey) && (e.key === "Enter" || e.key === "s")) {
            e.preventDefault();
            if (draft.trim()) onSave(draft);
          }
        }}
      >
        <div className="kv-html-code-head">
          <b>{name || "HTML"}</b>
          {sure && <span className="dim">Leave without saving?</span>}
          <button type="button" className="btn btn-outline" onClick={sure ? onClose : leave}>
            {sure ? "Leave" : "Cancel"}
          </button>
          <button type="button" className="btn btn-primary" disabled={!draft.trim()} onClick={() => onSave(draft)}>
            Save
          </button>
        </div>
        <textarea
          autoFocus
          value={draft}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap="off"
          placeholder={"<!doctype html>\n<title>My page</title>\n<h1>Hello</h1>"}
          aria-label="HTML code"
          onChange={(e) => {
            setDraft(e.target.value);
            setSure(false);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Tab" || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
            e.preventDefault();
            document.execCommand("insertText", false, "  "); // so ⌘Z takes it back
          }}
        />
      </div>
    </div>,
    document.querySelector(".app") ?? document.body,
  );
}

// ── The block ──

const spec = createReactBlockSpec(
  {
    type: "html",
    propSchema: {
      code: { default: "" },
      name: { default: "" },
      caption: { default: "" },
      /** The sites it may load from, apart by spaces. */
      network: { default: "" },
      /** The databases it may read, and those it may also change: ids apart by commas. */
      reads: { default: "" },
      edits: { default: "" },
      /** In pixels; 0 is as wide as the page, and as tall as what's in it. */
      width: { default: 0 },
      height: { default: 0 },
    },
    content: "none",
  },
  {
    render: ({ block, editor }) => <HtmlView id={block.id} props={block.props} editor={editor as unknown as Editor} />,
    toExternalHTML: ({ block }) => <p>{block.props.name || "HTML"}</p>,
  },
)();

// What's pressed in it is its own: the page would take it as a click on the block, or as typing.
type Render = NonNullable<typeof spec.implementation.render>;
const render = spec.implementation.render as Render;
export const htmlBlockSpec: typeof spec = {
  ...spec,
  implementation: {
    ...spec.implementation,
    render(this: ThisParameterType<Render>, ...args: Parameters<Render>) {
      const view = render.apply(this, args) as ReturnType<Render> & { stopEvent?: (e: Event) => boolean };
      const stop = view.stopEvent?.bind(view);
      if (stop) view.stopEvent = (e: Event) => (e.target instanceof Element && !!e.target.closest(".kv-html")) || stop(e);
      return view;
    },
  } as typeof spec.implementation,
};
