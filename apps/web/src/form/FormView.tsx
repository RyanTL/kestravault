import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Calendar, Check, ChevronDown, Link as LinkIcon, Mail, MapPin, Paperclip, Phone, Search, Upload, X } from "lucide-react";
import { DateCalendar } from "../components/DateCalendar";
import { PageIcon } from "../components/PageIcon";
import { splitDate } from "../../shared/dbdate.ts";
import type { SelectOption } from "../../shared/dbschema.ts";
import {
  MAX_ANSWER_FILES,
  MAX_ANSWER_FILE_BYTES,
  answerProblem,
  isEmptyAnswer,
  isManyPick,
  shownQuestions,
  type Answer,
  type Answers,
  type AskedForm,
  type AskedQuestion,
} from "../../shared/dbform.ts";
import type { SubmitResult } from "./load";
import "./form.css";

// ── Filling out a form ───────────────────────────────────────────────────────
// What a respondent sees, laid out like the form's cover, icon, title
// and description, a question after another, Submit, then a thank-you. The app
// shows it (FormScreen, and the builder's Preview), and so does the page a form
// on the web gets (web.tsx), so it uses no more of the app than the date picker.

type Color = NonNullable<SelectOption["color"]>;
const tint = (color: Color | undefined) => (color && color !== "default" ? { background: `var(--tag-${color}-bg)`, color: `var(--tag-${color}-fg)` } : undefined);

/** What a place question is answered with, when places can be searched. */
export type PlaceField = (props: { value: string; labelled: Labelled; onChange: (v: string) => void }) => ReactNode;

export function FormView(props: {
  form: AskedForm;
  place?: PlaceField;
  onSubmit: (answers: Answers, files: Record<string, File[]>) => Promise<SubmitResult>;
  /** Shows "View my response" once it's sent, when there's a page to see. */
  onOpenResponse?: (pageId: string) => void;
}) {
  const { form, place: Place } = props;
  const [answers, setAnswers] = useState<Answers>({});
  const [files, setFiles] = useState<Record<string, File[]>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<{ page: string | null } | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const shown = shownQuestions(form.questions, answers);

  const clearProblem = (id: string) => {
    setError(null);
    setProblems(({ [id]: _gone, ...rest }) => rest);
  };
  const answer = (id: string, value: Answer) => {
    setAnswers((a) => ({ ...a, [id]: value }));
    clearProblem(id);
  };

  const show = (found: Record<string, string>) => {
    setProblems(found);
    const first = shown.find((q) => found[q.id]);
    const el = first && top.current?.querySelector<HTMLElement>(`[data-question="${CSS.escape(first.id)}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
    el?.querySelector<HTMLElement>("input:not([hidden]), textarea, button")?.focus({ preventScroll: true });
  };

  const submit = async () => {
    if (sending) return;
    const found: Record<string, string> = {};
    for (const q of shown) {
      const mine = q.type === "files" ? (files[q.id] ?? []) : [];
      const problem = answerProblem(q, answers[q.id], mine.length);
      if (problem) found[q.id] = problem;
    }
    if (Object.keys(found).length) return show(found);
    if (shown.every((q) => (q.type === "files" ? !files[q.id]?.length : isEmptyAnswer(answers[q.id])))) return setError("Answer at least one question.");
    setSending(true);
    setError(null);
    // Only what's asked now goes: an answer to a question since hidden stays behind.
    const asked = new Set(shown.map((q) => q.id));
    const kept = <T,>(all: Record<string, T>) => Object.fromEntries(Object.entries(all).filter(([id]) => asked.has(id)));
    const res = await props.onSubmit(kept(answers), kept(files));
    setSending(false);
    if (res.ok) {
      setSent({ page: res.page });
      top.current?.scrollIntoView({ block: "start" });
      return;
    }
    if (Object.keys(res.problems).length) show(res.problems);
    setError(res.error);
  };

  const head = (
    <>
      {form.cover && <img className="kf-cover" src={form.cover} alt="" draggable={false} />}
      {form.icon && (
        <div className={`kf-icon${form.cover ? " has-cover" : ""}`}>
          <PageIcon icon={form.icon} size={60} />
        </div>
      )}
    </>
  );

  if (sent)
    return (
      <div ref={top} className="kf">
        {head}
        <div className="kf-body kf-done" role="status">
          <h1 className="kf-title">{form.doneTitle}</h1>
          <p className="kf-description">{form.doneBody}</p>
          <div className="kf-done-actions">
            {sent.page && props.onOpenResponse && (
              <button type="button" className="kf-btn" onClick={() => props.onOpenResponse?.(sent.page!)}>
                View my response
              </button>
            )}
            <button
              type="button"
              className="kf-btn"
              onClick={() => {
                setSent(null);
                setAnswers({});
                setFiles({});
                setProblems({});
              }}
            >
              Submit another response
            </button>
          </div>
        </div>
      </div>
    );

  return (
    <div ref={top} className="kf">
      {head}
      <form
        className="kf-body"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h1 className="kf-title">{form.title}</h1>
        {form.description && <p className="kf-description">{form.description}</p>}
        {form.as && (
          <p className="kf-as">
            Submitting response as <span className="kf-as-name">{form.as.name}</span>
          </p>
        )}
        {shown.map((q) => (
          <Question key={q.id} question={q} problem={problems[q.id]}>
            {(labelled) =>
              q.type === "files" ? (
                <FilesAnswer
                  files={files[q.id] ?? []}
                  onChange={(list) => {
                    setFiles((f) => ({ ...f, [q.id]: list }));
                    clearProblem(q.id);
                  }}
                  onProblem={(problem) => setProblems((p) => ({ ...p, [q.id]: problem }))}
                />
              ) : q.type === "place" && Place ? (
                <Place value={typeof answers[q.id] === "string" ? (answers[q.id] as string) : ""} labelled={labelled} onChange={(v) => answer(q.id, v)} />
              ) : (
                <AnswerField question={q} value={answers[q.id]} labelled={labelled} onChange={(v) => answer(q.id, v)} />
              )
            }
          </Question>
        ))}
        {!form.questions.length && <p className="kf-empty">This form has no questions yet.</p>}
        {error && (
          <p className="kf-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="kf-submit" style={tint(form.submitColor)} disabled={sending || !form.questions.length}>
          {sending ? "Sending…" : form.submitText}
        </button>
      </form>
    </div>
  );
}

interface Labelled {
  "aria-labelledby": string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
}

function Question(props: { question: AskedQuestion; problem?: string; children: (labelled: Labelled) => ReactNode }) {
  const { question: q, problem } = props;
  const id = useId();
  const described = [q.description && `${id}-help`, problem && `${id}-problem`].filter(Boolean).join(" ");
  return (
    <div className={`kf-question${problem ? " has-problem" : ""}`} data-question={q.id}>
      <div className="kf-label" id={id}>
        {q.label}
        {q.required && (
          <span className="kf-required" title="Required">
            *
          </span>
        )}
      </div>
      {q.description && (
        <div className="kf-help" id={`${id}-help`}>
          {q.description}
        </div>
      )}
      {props.children({ "aria-labelledby": id, ...(described ? { "aria-describedby": described } : {}), ...(problem ? { "aria-invalid": true } : {}) })}
      {problem && (
        <div className="kf-problem" id={`${id}-problem`} role="alert">
          {problem}
        </div>
      )}
    </div>
  );
}

const PLACEHOLDER: Partial<Record<AskedQuestion["type"], string>> = { email: "name@example.com", url: "example.com", phone: "Your phone number", place: "An address or a place", number: "A number" };

function AnswerField(props: { question: AskedQuestion; value: Answer; labelled: Labelled; onChange: (v: Answer) => void }) {
  const { question: q, value, labelled, onChange } = props;
  const text = typeof value === "string" ? value : "";
  switch (q.type) {
    case "checkbox":
      return (
        <button type="button" role="checkbox" aria-checked={value === true} {...labelled} className="kf-option" onClick={() => onChange(value !== true)}>
          <span className={`kf-tick${value === true ? " is-on" : ""}`}>{value === true && <Check size={12} strokeWidth={3} />}</span>
          {value === true ? "Yes" : "No"}
        </button>
      );
    case "date":
      return <DateAnswer value={text} labelled={labelled} onChange={onChange} />;
    case "select":
    case "status":
    case "multi_select":
    case "person":
    case "relation":
      return <ChoiceAnswer question={q} value={value} labelled={labelled} onChange={onChange} />;
    case "title":
    case "text":
      if (q.long) return <LongText value={text} labelled={labelled} onChange={onChange} />;
  }
  const icon = q.type === "email" ? <Mail size={16} /> : q.type === "url" ? <LinkIcon size={16} /> : q.type === "phone" ? <Phone size={16} /> : q.type === "place" ? <MapPin size={16} /> : null;
  return (
    <div className="kf-input">
      {icon}
      <input
        {...labelled}
        type={q.type === "email" ? "email" : q.type === "phone" ? "tel" : "text"}
        inputMode={q.type === "number" ? "decimal" : q.type === "url" ? "url" : undefined}
        autoCapitalize={q.type === "email" || q.type === "url" ? "none" : undefined}
        autoComplete={q.type === "email" ? "email" : q.type === "phone" ? "tel" : q.type === "place" ? "street-address" : "off"}
        value={text}
        placeholder={PLACEHOLDER[q.type] ?? "Your answer"}
        onChange={(e) => onChange(e.target.value)}
        // Enter goes on to the next question's box rather than sending half a form.
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing || e.metaKey || e.ctrlKey) return;
          e.preventDefault();
          e.currentTarget.closest(".kf-question")?.nextElementSibling?.querySelector<HTMLElement>("input:not([hidden]), textarea, button")?.focus();
        }}
      />
    </div>
  );
}

function LongText({ value, labelled, onChange }: { value: string; labelled: Labelled; onChange: (v: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);
  return <textarea ref={ref} {...labelled} className="kf-long" rows={4} value={value} placeholder="Your answer" onChange={(e) => onChange(e.target.value)} />;
}

// ── Choices ──────────────────────────────────────────────────────────────────

function ChoiceAnswer(props: { question: AskedQuestion; value: Answer; labelled: Labelled; onChange: (v: Answer) => void }) {
  const { question: q, value, labelled, onChange } = props;
  const picked = Array.isArray(value) ? value : typeof value === "string" && value ? [value] : [];
  const max = isManyPick(q.type) ? q.max : 1;
  const single = max === 1;
  const full = max !== null && !single && picked.length >= max;
  const set = (ids: string[]) => onChange(isManyPick(q.type) ? ids : (ids[0] ?? null));
  const toggle = (id: string) => (picked.includes(id) ? set(picked.filter((x) => x !== id)) : single ? set([id]) : full ? undefined : set([...picked, id]));
  const limit = max !== null && !single && <div className="kf-limit">Choose up to {max}</div>;

  if (!q.choices.length) return <div className="kf-empty">There's nothing to choose from yet.</div>;
  if (q.dropdown || q.type === "person" || q.type === "relation")
    return (
      <>
        {limit}
        <Dropdown question={q} picked={picked} single={single} full={full} labelled={labelled} onToggle={toggle} />
      </>
    );
  return (
    <>
      {limit}
      <div className="kf-options" role={single ? "radiogroup" : "group"} {...labelled}>
        {q.choices.map((c) => {
          const on = picked.includes(c.id);
          return (
            <button key={c.id} type="button" role={single ? "radio" : "checkbox"} aria-checked={on} className={`kf-option${on ? " is-on" : ""}`} disabled={full && !on} onClick={() => toggle(c.id)}>
              <span className={`${single ? "kf-radio" : "kf-tick"}${on ? " is-on" : ""}`}>{on && !single && <Check size={12} strokeWidth={3} />}</span>
              {c.name}
            </button>
          );
        })}
      </div>
      {picked.length > 0 && (
        <button type="button" className="kf-clear" onClick={() => set([])}>
          Clear selection
        </button>
      )}
    </>
  );
}

const Choice = ({ choice }: { choice: AskedQuestion["choices"][number] }) => (
  <>
    {choice.icon && (
      <span className="kf-choice-icon">
        <PageIcon icon={choice.icon} size={16} />
      </span>
    )}
    {choice.color ? (
      <span className="kf-tag" style={tint(choice.color)}>
        {choice.name}
      </span>
    ) : (
      <span className="kf-choice-name">{choice.name}</span>
    )}
  </>
);

function Dropdown(props: { question: AskedQuestion; picked: string[]; single: boolean; full: boolean; labelled: Labelled; onToggle: (id: string) => void }) {
  const { question: q, picked, single, full } = props;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [at, setAt] = useState(0);
  const close = () => {
    setOpen(false);
    setSearch("");
    setAt(0);
  };
  const box = useClickAway(open, close);
  const button = useRef<HTMLButtonElement>(null);
  const wanted = search.trim().toLowerCase();
  const list = wanted ? q.choices.filter((c) => c.name.toLowerCase().includes(wanted)) : q.choices;
  const pick = (id: string) => {
    if (full && !picked.includes(id)) return;
    props.onToggle(id);
    if (!single) return;
    close();
    button.current?.focus();
  };
  return (
    <div
      ref={box}
      className="kf-drop"
      onKeyDown={(e) => {
        if (!open) return;
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
          button.current?.focus();
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const next = Math.min(list.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)));
          setAt(next);
          box.current?.querySelectorAll(".kf-drop-item")[next]?.scrollIntoView({ block: "nearest" });
        } else if (e.key === "Enter" && list[at] && e.target instanceof HTMLInputElement) {
          e.preventDefault();
          pick(list[at].id);
        }
      }}
    >
      <button ref={button} type="button" {...props.labelled} aria-haspopup="listbox" aria-expanded={open} className={`kf-input kf-drop-btn${open ? " is-open" : ""}`} onClick={() => (open ? close() : setOpen(true))}>
        <span className="kf-drop-picked">
          {picked.length ? picked.flatMap((id) => q.choices.find((c) => c.id === id) ?? []).map((c) => <Choice key={c.id} choice={c} />) : <span className="kf-placeholder">{q.type === "person" ? "Choose people" : "Choose"}</span>}
        </span>
        <ChevronDown size={16} />
      </button>
      {open && (
        <div ref={intoView} className="kf-pop">
          {/* A finger gets the list, not a keyboard over it. */}
          <div className="kf-drop-search">
            <Search size={14} />
            <input
              autoFocus={!matchMedia("(pointer: coarse)").matches}
              value={search}
              placeholder="Search"
              aria-label="Search"
              onChange={(e) => {
                setSearch(e.target.value);
                setAt(0);
              }}
            />
          </div>
          <div className="kf-drop-list" role="listbox" aria-multiselectable={!single}>
            {list.map((c, i) => (
              <button
                key={c.id}
                type="button"
                role="option"
                aria-selected={picked.includes(c.id)}
                className={`kf-drop-item${i === at ? " is-at" : ""}`}
                disabled={full && !picked.includes(c.id)}
                onPointerMove={() => setAt(i)}
                onClick={() => pick(c.id)}
              >
                <Choice choice={c} />
                {picked.includes(c.id) && <Check size={15} />}
              </button>
            ))}
            {!list.length && <div className="kf-empty">No matches</div>}
          </div>
        </div>
      )}
    </div>
  );
}

/** A menu opened near the end of the form scrolls whole into view. */
const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

/** Close on a press outside. */
function useClickAway(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => !ref.current?.contains(e.target as Node) && latest.current();
    addEventListener("pointerdown", away, true);
    return () => removeEventListener("pointerdown", away, true);
  }, [open]);
  return ref;
}

// ── Dates ────────────────────────────────────────────────────────────────────

const dayText = (v: string) =>
  new Date(v.length === 10 ? `${v}T00:00` : v).toLocaleString(undefined, { year: "numeric", month: "long", day: "numeric", ...(v.length > 10 ? { hour: "numeric", minute: "2-digit" } : {}) });

function DateAnswer({ value, labelled, onChange }: { value: string; labelled: Labelled; onChange: (v: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const box = useClickAway(open, () => setOpen(false));
  const { start, end } = splitDate(value);
  return (
    <div ref={box} className="kf-drop" onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        setOpen(false);
      }}
    >
      <button type="button" {...labelled} aria-haspopup="dialog" aria-expanded={open} className={`kf-input kf-drop-btn${open ? " is-open" : ""}`} onClick={() => setOpen(!open)}>
        <Calendar size={16} />
        <span className="kf-drop-picked">{start ? `${dayText(start)}${end ? ` → ${dayText(end)}` : ""}` : <span className="kf-placeholder">Choose a date</span>}</span>
      </button>
      {open && (
        <div ref={intoView} className="kf-pop kf-pop-date">
          <DateCalendar
            value={value}
            onChange={onChange}
            onClear={() => {
              onChange(null);
              setOpen(false);
            }}
          />
        </div>
      )}
    </div>
  );
}

// ── Files ────────────────────────────────────────────────────────────────────

const MB = 1024 * 1024;
const sizeText = (n: number) => (n >= MB ? `${(n / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function FilesAnswer({ files, onChange, onProblem }: { files: File[]; onChange: (files: File[]) => void; onProblem: (problem: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const add = (list: FileList | null | undefined) => {
    const all = [...files, ...Array.from(list ?? [])];
    const fits = all.filter((f) => f.size <= MAX_ANSWER_FILE_BYTES);
    onChange(fits.slice(0, MAX_ANSWER_FILES));
    if (fits.length < all.length) onProblem(`Each file can be up to ${MAX_ANSWER_FILE_BYTES / MB} MB`);
    else if (fits.length > MAX_ANSWER_FILES) onProblem(`Choose up to ${MAX_ANSWER_FILES} files`);
  };
  return (
    <div>
      {files.map((f, i) => (
        <div key={i} className="kf-file">
          <Paperclip size={15} />
          <span className="kf-file-name">{f.name}</span>
          <span className="kf-file-size">{sizeText(f.size)}</span>
          <button type="button" aria-label={`Remove ${f.name}`} title="Remove" onClick={() => onChange(files.filter((_, j) => j !== i))}>
            <X size={14} />
          </button>
        </div>
      ))}
      <button
        type="button"
        className={`kf-upload${over ? " is-over" : ""}`}
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          add(e.dataTransfer.files);
        }}
      >
        <Upload size={15} /> Upload
        <span className="kf-upload-note">
          Up to {MAX_ANSWER_FILES} files, {MAX_ANSWER_FILE_BYTES / MB} MB each
        </span>
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          add(e.target.files);
          e.target.value = "";
        }}
      />
    </div>
  );
}
