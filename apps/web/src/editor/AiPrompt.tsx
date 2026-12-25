import { isValidElement, useEffect, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import {
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
  CornerDownLeft,
  ListChecks,
  Languages,
  Library,
  ListTree,
  Maximize2,
  Minimize2,
  Pencil,
  PenLine,
  RotateCcw,
  SpellCheck,
  Square,
  BookOpen,
  Table,
  WandSparkles,
  SlidersHorizontal,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { streamAi, type AiModel, type Skill } from "../api";
import { getDirectory } from "../directory";
import { SKILLS_PATH, loadSkills, matchSkills, skillsFor, useSkills } from "../skills";
import { SkillIcon } from "../components/SkillMenu";
import { AiBlockPreview } from "./AiBlockPreview";
import { AiAvatar } from "../components/AiAvatar";
import { isTouch } from "../mobile";

// ── workspace AI prompt ───────────────────────────────────────────────────
// One floating card serves both entry points:
//   • "edit"  — opened from the selection toolbar's "Edit with AI"; rewrites the
//               selected text (improve, fix, shorten, translate, …).
//   • "write" — opened with Space on an empty line or "/ai"; drafts new
//               content at the cursor (continue, summarize, a table, …).
// The result streams into a live block preview (AiBlockPreview, outside the
// shared document); nothing touches the page until the user accepts it,
// mirroring AI Replace / Insert below / Discard flow. An accepted
// result is also saved to the chat history (with what you asked), where its
// card can undo it.

export interface AiPromptTarget {
  mode: "edit" | "write";
  /** Viewport rect to anchor the card under. */
  rect: { top: number; left: number; bottom: number; width: number };
  /** Selected text for edit mode. */
  selection?: string;
  /** The blocks as a whole, not text selected in one. */
  whole?: boolean;
  /** A skill picked from the block menu or "/": it runs as the card opens. */
  skill?: Pick<Skill, "id" | "title">;
}

interface Action {
  id: string;
  label: string;
  icon: LucideIcon;
  instruction?: string;
  /** Result is an answer to read, not a replacement. */
  readOnly?: boolean;
  sub?: { label: string; instruction: string }[];
}

const TONES = ["Professional", "Casual", "Friendly", "Confident", "Straightforward"].map((t) => ({
  label: t,
  instruction: `Rewrite the text in a ${t.toLowerCase()} tone.`,
}));
const LANGUAGES = ["English", "Spanish", "French", "German", "Portuguese", "Italian", "Japanese", "Chinese", "Korean"].map(
  (l) => ({ label: l, instruction: `Translate the text into ${l}. Return only the translation.` }),
);

const EDIT_ACTIONS: Action[] = [
  { id: "improve", label: "Improve writing", icon: WandSparkles, instruction: "Improve the writing: clarity, flow and grammar, keeping the meaning." },
  { id: "grammar", label: "Fix spelling & grammar", icon: SpellCheck, instruction: "Fix spelling and grammar mistakes. Change nothing else." },
  { id: "shorter", label: "Make shorter", icon: Minimize2, instruction: "Make the text more concise while keeping the key points." },
  { id: "longer", label: "Make longer", icon: Maximize2, instruction: "Expand the text with more detail, same intent and tone." },
  { id: "simplify", label: "Simplify language", icon: SlidersHorizontal, instruction: "Rewrite using simpler words and shorter sentences." },
  { id: "tone", label: "Change tone", icon: PenLine, sub: TONES },
  { id: "translate", label: "Translate", icon: Languages, sub: LANGUAGES },
  { id: "explain", label: "Explain this", icon: BookOpen, readOnly: true, instruction: "Explain what this text means in plain language. Return an explanation, not a rewrite." },
  { id: "actions", label: "Find action items", icon: ListChecks, readOnly: true, instruction: "Extract the action items as a Markdown task list (- [ ] …). Return only the list." },
];

const WRITE_ACTIONS: Action[] = [
  { id: "continue", label: "Continue writing", icon: PenLine, instruction: "Continue writing from where the page leaves off, matching its style. One or two paragraphs." },
  { id: "summary", label: "Summarize this page", icon: ListTree, instruction: "A concise summary of the page so far, as a short paragraph followed by key bullet points." },
  { id: "todos", label: "Find action items", icon: ListChecks, instruction: "The action items in this page as a Markdown task list (- [ ] …)." },
  { id: "table", label: "Make a table…", icon: Table, instruction: "A Markdown table about: " },
];

export function AiPrompt(props: {
  target: AiPromptTarget;
  pageId: string;
  model: AiModel;
  theme?: "light" | "dark";
  onClose: () => void;
  /** `request` is what was asked, as the chat history shows it. */
  onReplace: (markdown: string, request: string) => void;
  onInsertBelow: (markdown: string, request: string) => void;
}) {
  const { target, pageId, model, onClose } = props;
  const [input, setInput] = useState("");
  const [result, setResult] = useState("");
  const [phase, setPhase] = useState<"idle" | "streaming" | "done" | "error">("idle");
  const [error, setError] = useState("");
  const [readOnly, setReadOnly] = useState(false);
  const [openSub, setOpenSub] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<{ instruction: string; readOnly: boolean; label: string; skill?: string } | null>(null);
  const allSkills = useSkills();
  // Every request so far, follow-ups included: the chat history's message.
  const asked = useRef<string[]>([]);
  const abort = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: target.rect.bottom + 6, left: target.rect.left });

  useEffect(() => inputRef.current?.focus({ preventScroll: true }), [phase]);

  // Keep the card on screen.
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let top = target.rect.bottom + 6;
    if (top + h > innerHeight - 12) top = Math.max(12, target.rect.top - h - 6);
    const left = Math.min(Math.max(12, target.rect.left), innerWidth - w - 12);
    setPos({ top, left });
  }, [target, result, phase, openSub]);

  // Touch screens: keep the page under the AI card fixed while it's open.
  // A drag would otherwise pan the visual viewport, and the card,
  // pinned to that viewport a frame late, jumps. Only the card's own lists
  // scroll, and never past their ends (that would chain to the page).
  useEffect(() => {
    if (!isTouch()) return;
    let lastY = 0;
    const onStart = (e: TouchEvent) => {
      lastY = e.touches[0]?.clientY ?? 0;
    };
    const onMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return; // pinch-zoom
      const y = e.touches[0]!.clientY;
      const dy = y - lastY;
      lastY = y;
      const card = cardRef.current;
      for (let el = e.target as HTMLElement | null; el && card?.contains(el); el = el.parentElement) {
        if (el.scrollHeight <= el.clientHeight + 1 || !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
        const atTop = el.scrollTop <= 0;
        const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
        if ((dy > 0 && !atTop) || (dy < 0 && !atEnd)) return;
      }
      if (e.cancelable) e.preventDefault();
    };
    addEventListener("touchstart", onStart, { capture: true, passive: true });
    addEventListener("touchmove", onMove, { capture: true, passive: false });
    return () => {
      removeEventListener("touchstart", onStart, { capture: true });
      removeEventListener("touchmove", onMove, { capture: true });
    };
  }, []);

  // Click outside / Escape closes (and stops generating).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (cardRef.current && !cardRef.current.contains(e.target as Node) && phase !== "streaming") close();
    };
    addEventListener("keydown", onKey, true);
    addEventListener("mousedown", onDown, true);
    return () => {
      removeEventListener("keydown", onKey, true);
      removeEventListener("mousedown", onDown, true);
    };
  });

  function close() {
    abort.current?.abort();
    onClose();
  }

  async function run(instruction: string, label: string, isReadOnly = false, skill?: string) {
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setLastRun({ instruction, readOnly: isReadOnly, label, skill });
    if (asked.current.at(-1) !== label) asked.current.push(label);
    setReadOnly(isReadOnly);
    setResult("");
    setError("");
    setOpenSub(null);
    setPhase("streaming");
    try {
      const url = target.mode === "edit" ? "/api/ai/inline" : "/api/ai/write";
      const body =
        target.mode === "edit"
          ? { instruction, selection: target.selection, pageId, model, skill }
          : { instruction, pageId, model, skill };
      const text = await streamAi(url, body, (_c, full) => setResult(full), ctrl.signal);
      setResult(text);
      setPhase("done");
      if (skill) void loadSkills(); // the most used come first
    } catch (err) {
      if (ctrl.signal.aborted) {
        setPhase(result ? "done" : "idle");
        return;
      }
      setError((err as Error).message);
      setPhase("error");
    }
    setInput("");
  }

  function runSkill(skill: Pick<Skill, "id" | "title">) {
    asked.current = [];
    void run("", skill.title, false, skill.id);
  }
  const started = useRef(false);
  useEffect(() => {
    if (!target.skill || started.current) return;
    started.current = true;
    runSkill(target.skill);
  });

  function submit() {
    const text = input.trim();
    if (!text) return;
    if (phase === "done" && result && target.mode === "edit" && !readOnly) {
      // A follow-up refines the previous answer.
      void run(`${text}\n\nApply this to the previous rewrite:\n${result}`, text);
    } else {
      if (phase !== "done") asked.current = [];
      void run(text, text);
    }
  }

  /** What was asked, for the chat history: the requests, then the selection they were about. */
  function request(): string {
    const asks = asked.current.join("\n\n");
    if (target.mode !== "edit" || !target.selection?.trim()) return asks;
    const sel = target.selection.trim();
    const quoted = (sel.length > 600 ? `${sel.slice(0, 600)}…` : sel).replace(/^/gm, "> ");
    return `${asks}\n\n${quoted}`;
  }

  // Typing narrows the list; what isn't on it is asked as written.
  const typed = input.trim().toLowerCase();
  const actions = (target.mode === "edit" ? EDIT_ACTIONS : WRITE_ACTIONS).filter((a) => a.label.toLowerCase().includes(typed));
  const skills = matchSkills(skillsFor("inPage", allSkills), typed.replace(/^\//, ""));
  const showMenu = (phase === "idle" || phase === "error") && actions.length + skills.length > 0;
  const go = (path: string) => {
    close();
    getDirectory().navigate(path);
  };

  return (
    <div className="ai-card" ref={cardRef} style={{ top: pos.top, left: pos.left }} onMouseDown={(e) => e.stopPropagation()}>
      {(phase === "streaming" || phase === "done") && (
        <div className="ai-card-result">
          <AiBlockPreview markdown={result} streaming={phase === "streaming"} theme={props.theme} />
        </div>
      )}
      {phase === "error" && <div className="ai-card-error">{error}</div>}

      <div className="ai-card-input">
        <AiAvatar size={18} />
        <input
          ref={inputRef}
          value={input}
          placeholder={
            phase === "streaming"
              ? "AI is writing…"
              : phase === "done"
                ? "Tell AI what to change…"
                : target.mode === "edit"
                  ? "Ask AI to edit or explain…"
                  : "Ask AI to write anything…"
          }
          disabled={phase === "streaming"}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        {phase === "streaming" ? (
          <button className="ai-card-send" title="Stop" onClick={() => abort.current?.abort()}>
            <Square size={12} fill="currentColor" />
          </button>
        ) : (
          <button className="ai-card-send" title="Send" disabled={!input.trim()} onClick={submit}>
            <ArrowUp size={14} />
          </button>
        )}
      </div>

      {phase === "done" && (
        <div className="ai-menu">
          {target.mode === "edit" && !readOnly && (
            <MenuItem icon={Check} label="Replace selection" onClick={() => props.onReplace(result, request())} />
          )}
          {target.mode === "write" && <MenuItem icon={Check} label="Accept" onClick={() => props.onReplace(result, request())} />}
          <MenuItem icon={CornerDownLeft} label="Insert below" onClick={() => props.onInsertBelow(result, request())} />
          <MenuItem icon={Copy} label="Copy" onClick={() => void navigator.clipboard.writeText(result)} />
          <MenuItem
            icon={RotateCcw}
            label="Try again"
            onClick={() => lastRun && void run(lastRun.instruction, lastRun.label, lastRun.readOnly, lastRun.skill)}
          />
          <MenuItem icon={Trash2} label="Discard" onClick={close} />
        </div>
      )}

      {showMenu && (
        <div className="ai-menu">
          {skills.length > 0 && (
            <>
              <div className="ai-menu-label">Skills</div>
              {skills.map((s) => (
                <div key={s.id} className="ai-menu-row ai-menu-skill">
                  <MenuItem icon={<SkillIcon icon={s.icon} size={15} />} label={s.title} onClick={() => runSkill(s)} />
                  <button className="icon-btn" title={`Edit ${s.title}`} onClick={() => go(`/p/${s.id}`)}>
                    <Pencil size={13} />
                  </button>
                </div>
              ))}
              {!typed && <MenuItem icon={<Library size={15} strokeWidth={1.7} />} label="Manage skills" onClick={() => go(SKILLS_PATH)} />}
            </>
          )}
          {actions.length > 0 && <div className="ai-menu-label">{target.mode === "edit" ? "Edit or review selection" : "Write with AI"}</div>}
          {actions.map((a) => (
            <div key={a.id} className="ai-menu-row" onMouseLeave={() => a.sub && setOpenSub(null)}>
              <MenuItem
                icon={a.icon}
                label={a.label}
                trailing={a.sub ? <ChevronRight size={14} /> : undefined}
                onMouseEnter={() => a.sub && setOpenSub(a.id)}
                onClick={() => {
                  if (a.sub) setOpenSub(openSub === a.id ? null : a.id);
                  else if (a.instruction?.endsWith(": ")) {
                    setInput(a.instruction);
                    inputRef.current?.focus();
                  } else if (a.instruction) {
                    asked.current = [];
                    void run(a.instruction, a.label, !!a.readOnly);
                  }
                }}
              />
              {a.sub && openSub === a.id && (
                <div className="ai-submenu">
                  {a.sub.map((s) => (
                    <MenuItem
                      key={s.label}
                      label={s.label}
                      onClick={() => {
                        asked.current = [];
                        void run(s.instruction, `${a.label}: ${s.label}`);
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MenuItem(props: {
  icon?: LucideIcon | ReactElement;
  label: string;
  trailing?: React.ReactNode;
  onClick: () => void;
  onMouseEnter?: () => void;
}) {
  const Icon = props.icon && !isValidElement(props.icon) ? (props.icon as LucideIcon) : null;
  return (
    <button className="ai-menu-item" onClick={props.onClick} onMouseEnter={props.onMouseEnter}>
      {Icon ? <Icon size={15} strokeWidth={1.7} /> : ((props.icon as ReactElement | undefined) ?? <span style={{ width: 15 }} />)}
      <span className="ai-menu-item-label">{props.label}</span>
      {props.trailing}
    </button>
  );
}
