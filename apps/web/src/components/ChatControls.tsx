import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Ban, Camera, Check, ChevronLeft, ChevronRight, FileText, Globe, Image, Paperclip } from "lucide-react";
import type { AiEffort, AiModel, AiModelInfo } from "../api";
import { ProviderLogo } from "./ProviderLogo";
import { AiAvatar } from "./AiAvatar";
import { haptic } from "../mobile";

// The chat composer's pickers, laid out like Kestra AI's: the model menu
// (with each provider's logo, and an Effort page for models that think), the
// context menu, and on phones the "+" sheet with Camera, Photos and Files.

export type Scope = "page" | "workspace" | "none";

export const EFFORT_LABEL: Record<AiEffort, { label: string; hint: string }> = {
  low: { label: "Low", hint: "Fastest answers, light thinking" },
  medium: { label: "Medium", hint: "Balances speed and depth" },
  high: { label: "High", hint: "Thinks things through" },
  xhigh: { label: "Extra high", hint: "Thinks longer on hard problems" },
  max: { label: "Max", hint: "Deepest thinking, slowest" },
};

/** "Claude Sonnet" → "Sonnet": the provider's logo already says who makes it. */
export const shortLabel = (m: AiModelInfo) => m.label.replace(/^Claude\s+/i, "");

/** Closes `onClose` on a press outside `ref` (and on Escape). */
function useDismiss(ref: RefObject<HTMLElement | null>, onClose: () => void, ignore?: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || ignore?.current?.contains(t)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key);
    };
  }, [ref, onClose, ignore]);
}

function Menu(props: { className?: string; anchor: RefObject<HTMLElement | null>; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, props.onClose, props.anchor);
  return (
    <div ref={ref} className={`chat-menu ${props.className ?? ""}`} role="menu">
      {props.children}
    </div>
  );
}

/** The model button's menu: every model with its provider's logo, then Effort when the model has levels. */
export function ModelMenu(props: {
  anchor: RefObject<HTMLElement | null>;
  models: AiModelInfo[];
  model: AiModel;
  effort: AiEffort;
  onModel: (m: AiModel) => void;
  onEffort: (e: AiEffort) => void;
  onClose: () => void;
}) {
  const [page, setPage] = useState<"models" | "effort">("models");
  const current = props.models.find((m) => m.id === props.model);
  const efforts = current?.efforts ?? [];
  const effort = efforts.includes(props.effort) ? props.effort : efforts.includes("high") ? "high" : efforts[0];
  return (
    <Menu className="model-menu" anchor={props.anchor} onClose={props.onClose}>
      {page === "models" ? (
        <>
          <div className="chat-menu-list">
            {props.models.map((m) => (
              <button
                key={m.id}
                className={`chat-menu-item${m.id === props.model ? " is-on" : ""}`}
                role="menuitemradio"
                aria-checked={m.id === props.model}
                onClick={() => {
                  haptic("selection");
                  props.onModel(m.id);
                  props.onClose();
                }}
              >
                <span className="chat-menu-check">{m.id === props.model && <Check size={16} />}</span>
                <ProviderLogo provider={m.provider} size={20} />
                <span className="chat-menu-label">{m.label}</span>
              </button>
            ))}
            {!props.models.length && <div className="chat-menu-note">No models connected. Open Settings → AI.</div>}
          </div>
          {effort && (
            <>
              <div className="chat-menu-sep" />
              <button className="chat-menu-item is-sub" onClick={() => setPage("effort")}>
                <span className="chat-menu-stack">
                  <span className="chat-menu-label">{EFFORT_LABEL[effort].label}</span>
                  <span className="chat-menu-hint">Effort</span>
                </span>
                <ChevronRight size={16} className="chat-menu-chev" />
              </button>
            </>
          )}
        </>
      ) : (
        <>
          <button className="chat-menu-back" onClick={() => setPage("models")}>
            <ChevronLeft size={16} /> Effort
          </button>
          <div className="chat-menu-list">
            {efforts.map((e) => (
              <button
                key={e}
                className={`chat-menu-item${e === effort ? " is-on" : ""}`}
                role="menuitemradio"
                aria-checked={e === effort}
                onClick={() => {
                  haptic("selection");
                  props.onEffort(e);
                  setPage("models");
                }}
              >
                <span className="chat-menu-check">{e === effort && <Check size={16} />}</span>
                <span className="chat-menu-stack">
                  <span className="chat-menu-label">{EFFORT_LABEL[e].label}</span>
                  <span className="chat-menu-hint">{EFFORT_LABEL[e].hint}</span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </Menu>
  );
}

export const SCOPES: Record<Scope, { label: string; hint: string; icon: ReactNode }> = {
  page: { label: "This page", hint: "Answers from the page you're on", icon: <FileText size={17} /> },
  workspace: { label: "Whole workspace", hint: "Searches and edits your pages", icon: <Globe size={17} /> },
  none: { label: "No context", hint: "Just chat, no pages", icon: <Ban size={17} /> },
};

/** What the AI can read: this page, the whole workspace, or nothing. */
export function ScopeMenu(props: {
  anchor: RefObject<HTMLElement | null>;
  scope: Scope;
  hasPage: boolean;
  pageName?: string;
  onScope: (s: Scope) => void;
  onClose: () => void;
}) {
  const list = (Object.keys(SCOPES) as Scope[]).filter((s) => s !== "page" || props.hasPage);
  return (
    <Menu className="scope-menu" anchor={props.anchor} onClose={props.onClose}>
      <div className="chat-menu-list">
        {list.map((s) => (
          <button
            key={s}
            className={`chat-menu-item${s === props.scope ? " is-on" : ""}`}
            role="menuitemradio"
            aria-checked={s === props.scope}
            onClick={() => {
              haptic("selection");
              props.onScope(s);
              props.onClose();
            }}
          >
            <span className="chat-menu-icon">{SCOPES[s].icon}</span>
            <span className="chat-menu-stack">
              <span className="chat-menu-label">{SCOPES[s].label}</span>
              <span className="chat-menu-hint">{s === "page" && props.pageName ? props.pageName : SCOPES[s].hint}</span>
            </span>
            <span className="chat-menu-check is-end">{s === props.scope && <Check size={16} />}</span>
          </button>
        ))}
      </div>
    </Menu>
  );
}

const FILE_TYPES = "image/*,.pdf,.txt,.md,.csv,.tsv,.json,.xml,.html,.yaml,.yml,.log,.js,.ts,.tsx,.py,.sql,.css";

/**
 * The "+" button. On a phone it opens a sheet with a camera tile, Photos and
 * Files (the way does); with a mouse it goes straight to the file picker.
 */
export function AttachButton(props: { sheet: boolean; onFiles: (files: FileList) => void }) {
  const [open, setOpen] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const photos = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pick = (input: RefObject<HTMLInputElement | null>) => {
    setOpen(false);
    input.current?.click();
  };
  const onChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) props.onFiles(e.target.files);
    e.target.value = "";
  };
  return (
    <>
      <input ref={files} type="file" multiple hidden accept={FILE_TYPES} onChange={onChange} />
      <input ref={photos} type="file" multiple hidden accept="image/*" onChange={onChange} />
      <input ref={camera} type="file" hidden accept="image/*" capture="environment" onChange={onChange} />
      <button
        ref={button}
        className={`composer-icon${open ? " is-open" : ""}`}
        title="Attach images, PDFs or text files"
        onClick={() => {
          if (!props.sheet) return files.current?.click();
          haptic();
          (document.activeElement as HTMLElement | null)?.blur(); // the sheet sits where the keyboard was
          setOpen((o) => !o);
        }}
      >
        {props.sheet ? <PlusX open={open} /> : <Paperclip size={17} />}
      </button>
      {open && <AttachSheet sheetRef={sheet} anchor={button} onClose={() => setOpen(false)} pick={pick} refs={{ files, photos, camera }} />}
    </>
  );
}

function PlusX({ open }: { open: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" className={`plus-x${open ? " is-open" : ""}`} aria-hidden="true">
      <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" />
    </svg>
  );
}

function AttachSheet(props: {
  sheetRef: RefObject<HTMLDivElement | null>;
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  pick: (r: RefObject<HTMLInputElement | null>) => void;
  refs: Record<"files" | "photos" | "camera", RefObject<HTMLInputElement | null>>;
}) {
  useDismiss(props.sheetRef, props.onClose, props.anchor);
  return (
    <div ref={props.sheetRef} className="attach-sheet">
      <button className="attach-camera" onClick={() => props.pick(props.refs.camera)} aria-label="Take a photo">
        <Camera size={28} strokeWidth={1.6} />
      </button>
      <button className="attach-row" onClick={() => props.pick(props.refs.photos)}>
        <Image size={22} strokeWidth={1.7} />
        <span>
          <b>Photos</b>
          <small>Choose from your library</small>
        </span>
      </button>
      <button className="attach-row" onClick={() => props.pick(props.refs.files)}>
        <Paperclip size={22} strokeWidth={1.7} />
        <span>
          <b>Files</b>
          <small>Analyze or summarize PDFs and documents</small>
        </span>
      </button>
    </div>
  );
}

/** The phone header: history and new chat as round buttons around the Kestra AI pill. */
export function SheetHeader(props: { onHistory: () => void; onNew: () => void; historyOpen: boolean }) {
  return (
    <div className="sheet-head">
      <div className="sheet-grabber" />
      <button className={`sheet-round${props.historyOpen ? " is-on" : ""}`} title="Chat history" onClick={props.onHistory}>
        <HistoryIcon />
      </button>
      <div className="sheet-title">
        <AiAvatar size={22} />
        <span>Kestra AI</span>
      </div>
      <button className="sheet-round" title="New chat" onClick={props.onNew}>
        <NewChatIcon />
      </button>
    </div>
  );
}

const HistoryIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </svg>
);
const NewChatIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M11 4.5H7a2.5 2.5 0 0 0-2.5 2.5v10A2.5 2.5 0 0 0 7 19.5h10a2.5 2.5 0 0 0 2.5-2.5v-4" />
    <path d="M17.6 3.9a1.9 1.9 0 0 1 2.7 2.7L12.5 14.4l-3.4.8.8-3.4 7.7-7.9z" />
  </svg>
);

/**
 * Lets a bottom sheet be pulled down to close, like iOS sheets: from the
 * header anywhere, and from the messages when they're scrolled to the top.
 * Returns `close`, which slides the sheet away before calling `onClose`.
 */
export function useSheetDrag(
  sheet: RefObject<HTMLElement | null>,
  backdrop: RefObject<HTMLElement | null>,
  enabled: boolean,
  onClose: () => void,
): () => void {
  const closing = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const close = () => {
    const el = sheet.current;
    if (closing.current) return;
    closing.current = true;
    if (!el || !enabled || matchMedia("(prefers-reduced-motion: reduce)").matches) return onCloseRef.current();
    (document.activeElement as HTMLElement | null)?.blur();
    el.style.transition = "transform 0.28s cubic-bezier(0.32, 0.72, 0, 1)";
    el.style.transform = "translateY(100%)";
    if (backdrop.current) {
      backdrop.current.style.transition = "opacity 0.28s";
      backdrop.current.style.opacity = "0";
    }
    setTimeout(() => onCloseRef.current(), 260);
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    const el = sheet.current;
    if (!el || !enabled) return;
    let startY = 0;
    let startT = 0;
    let lastY = 0;
    let lastT = 0;
    let velocity = 0;
    let tracking = false;
    let dragging = false;

    const start = (e: TouchEvent) => {
      if (e.touches.length !== 1 || closing.current) return;
      const t = e.target as HTMLElement;
      // Menus, the composer's text and anything that scrolls sideways keep their own gestures.
      if (t.closest(".chat-menu, .attach-sheet, textarea, .composer-files, pre, table")) return;
      const scroller = t.closest(".chat-scroll, .chat-history") as HTMLElement | null;
      if (scroller && scroller.scrollTop > 0) return;
      tracking = true;
      dragging = false;
      startY = lastY = e.touches[0]!.clientY;
      startT = lastT = e.timeStamp;
      velocity = 0;
    };
    const move = (e: TouchEvent) => {
      if (!tracking) return;
      const y = e.touches[0]!.clientY;
      const dy = y - startY;
      if (!dragging) {
        if (dy < -4) {
          tracking = false; // scrolling up: the list's own business
          return;
        }
        if (dy < 6) return;
        dragging = true;
        el.style.transition = "none";
        (document.activeElement as HTMLElement | null)?.blur();
      }
      e.preventDefault();
      const dt = e.timeStamp - lastT;
      if (dt > 0) velocity = (y - lastY) / dt;
      lastY = y;
      lastT = e.timeStamp;
      const offset = Math.max(0, dy - 6);
      el.style.transform = `translateY(${offset}px)`;
      if (backdrop.current) {
        backdrop.current.style.transition = "none";
        backdrop.current.style.opacity = String(Math.max(0, 1 - offset / el.offsetHeight));
      }
    };
    const end = () => {
      if (!tracking) return;
      tracking = false;
      if (!dragging) return;
      dragging = false;
      const dy = lastY - startY;
      const quick = velocity > 0.5 && lastT - startT < 400;
      if (dy > Math.min(160, el.offsetHeight * 0.25) || quick || velocity > 0.9) {
        haptic();
        closeRef.current();
      } else {
        el.style.transition = "transform 0.32s cubic-bezier(0.32, 0.72, 0, 1)";
        el.style.transform = "";
        if (backdrop.current) {
          backdrop.current.style.transition = "opacity 0.32s";
          backdrop.current.style.opacity = "";
        }
      }
    };
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
    return () => {
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", end);
    };
  }, [sheet, backdrop, enabled]);

  return () => closeRef.current();
}
