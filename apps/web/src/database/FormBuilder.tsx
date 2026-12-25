import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowUp,
  ArrowUpToLine,
  Check,
  ChevronRight,
  Copy,
  Eye,
  Globe,
  GripVertical,
  ImageIcon,
  Link2,
  Lock,
  MoreHorizontal,
  Plus,
  SlidersHorizontal,
  SmilePlus,
  Split,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import { api, uploadFile, type Database, type DbView, type Property, type PropertyType, type SelectOption, type User } from "../api";
import { copyText } from "../copyText";
import { EmojiPicker } from "../components/EmojiPicker";
import { PageIcon } from "../components/PageIcon";
import { FormView } from "../form/FormView";
import { PlaceAnswer } from "./PlaceAnswer";
import { loadForm, submitForm, type FormState } from "../form/load";
import { isChoice } from "../../shared/dbschema.ts";
import {
  DEFAULT_FORM,
  DONE_BODY,
  DONE_TITLE,
  MAX_ANSWER_FILES,
  MAX_ANSWER_FILE_BYTES,
  MAX_QUESTIONS,
  SUBMIT_COLORS,
  SUBMIT_TEXT,
  TITLE_QUESTION,
  canBranch,
  isAskable,
  isInsideOnly,
  isManyPick,
  newQuestion,
  type FormAccess,
  type FormQuestion,
  type FormRule,
  type FormSettings,
} from "../../shared/dbform.ts";
import { PROPERTY_TYPES, Popover, PropertyIcon, anchorOf, type Anchor } from "./cells";
import type { DatabaseHandle } from "./useDatabase";
import { useRowDrag } from "./useRowDrag";

// ── The form builder ─────────────────────────────────────────────────────────
// A database's form view, laid out like the form as people will see
// it, each question a card with its settings behind •••, a round + that adds
// one, and Preview, Share form and the form's settings in the database's bar.
// Filling it out is src/form; the settings themselves, shared/dbform.ts.

interface FormProps {
  view: DbView;
  data: Database;
  handle: DatabaseHandle;
  user: User;
}

/** The form's settings, and how to change some of them (several changes in a row build on each other). */
function useForm({ view, handle }: Pick<FormProps, "view" | "handle">) {
  const latest = useRef(view.config);
  latest.current = view.config;
  const form = view.config.form ?? DEFAULT_FORM;
  const save = (patch: Partial<FormSettings> | ((f: FormSettings) => Partial<FormSettings>)) => {
    const now = latest.current.form ?? DEFAULT_FORM;
    latest.current = { ...latest.current, form: { ...now, ...(typeof patch === "function" ? patch(now) : patch) } };
    handle.updateView(view.id, { config: latest.current });
  };
  return { form, save };
}

/** The question types to add, standard, and the property each one makes. */
const QUESTION_TYPES: { type: PropertyType; label: string }[] = [
  { type: "text", label: "Text" },
  { type: "multi_select", label: "Multiple choice" },
  { type: "date", label: "Date" },
  { type: "person", label: "Person" },
  { type: "files", label: "Files & media" },
  { type: "number", label: "Number" },
  { type: "checkbox", label: "Checkbox" },
  { type: "email", label: "Email" },
  { type: "url", label: "URL" },
  { type: "phone", label: "Phone" },
  { type: "place", label: "Place" },
];
const typeLabel = (type: PropertyType) => QUESTION_TYPES.find((t) => t.type === type)?.label ?? PROPERTY_TYPES.find((t) => t.type === type)?.label ?? type;
const THREE_OPTIONS = [1, 2, 3].map((n) => ({ name: `Option ${n}` }));

const Switch = ({ on }: { on: boolean }) => <span className={`kv-switch${on ? " is-on" : ""}`} aria-hidden />;
function SwitchRow({ on, label, icon, disabled, onChange }: { on: boolean; label: ReactNode; icon?: ReactNode; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button className="menu-item db-config-switch" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}>
      {icon}
      {label}
      <Switch on={on} />
    </button>
  );
}

/** Text that's saved when you leave it (or it goes away), growing with what's in it. */
function SavedText(props: { value: string; placeholder: string; label: string; className?: string; lines?: boolean; autoFocus?: boolean; maxLength?: number; onSave: (text: string) => void; onFocus?: () => void }) {
  const [text, setText] = useState(props.value);
  const ref = useRef<HTMLTextAreaElement>(null);
  const state = useRef({ text, value: props.value, onSave: props.onSave });
  state.current = { text, value: props.value, onSave: props.onSave };
  useEffect(() => setText(props.value), [props.value]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  const flush = () => {
    const s = state.current;
    if (s.text === s.value) return;
    s.value = s.text;
    s.onSave(s.text);
  };
  useEffect(() => flush, []);
  return (
    <textarea
      ref={ref}
      rows={1}
      className={`fb-text ${props.className ?? ""}`}
      value={text}
      placeholder={props.placeholder}
      aria-label={props.label}
      autoFocus={props.autoFocus}
      maxLength={props.maxLength}
      onFocus={props.onFocus}
      onChange={(e) => setText(props.lines ? e.target.value : e.target.value.replace(/\n/g, " "))}
      onBlur={flush}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || (e.key === "Enter" && !props.lines && !e.nativeEvent.isComposing)) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
    />
  );
}

export function FormBuilder(props: FormProps & { databaseId: string }) {
  const { data, handle, databaseId } = props;
  const { form, save } = useForm(props);
  const [selected, setSelected] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ kind: "question"; id: string; anchor: Anchor } | { kind: "add" | "share"; anchor: Anchor } | null>(null);
  const [iconAt, setIconAt] = useState<Anchor | null>(null);
  const cover = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const property = (id: string) => data.properties.find((p) => p.id === id);
  // A property deleted since, or turned into one nobody can answer, asks nothing.
  const questions = form.questions.filter((q) => q.id === TITLE_QUESTION || isAskable(property(q.id)?.type ?? "formula"));
  const nameOf = (id: string) => (id === TITLE_QUESTION ? data.titleName : (property(id)?.name ?? ""));
  const labelOf = (q: FormQuestion) => q.label ?? nameOf(q.id);
  const setQuestion = (id: string, patch: Partial<FormQuestion>) => save((f) => ({ questions: f.questions.map((q) => (q.id === id ? { ...q, ...patch } : q)) }));
  const renameProperty = (id: string, name: string) => (id === TITLE_QUESTION ? handle.renameTitle(name) : void handle.updateProperty(id, { name }));
  const relabel = (q: FormQuestion, text: string) => {
    const name = text.trim();
    if (!name) return;
    if (q.label === null) renameProperty(q.id, name.slice(0, 200));
    else setQuestion(q.id, { label: name });
  };

  const unasked = [...(questions.some((q) => q.id === TITLE_QUESTION) ? [] : [TITLE_QUESTION]), ...data.properties.filter((p) => isAskable(p.type) && !questions.some((q) => q.id === p.id)).map((p) => p.id)];
  const ask = (q: FormQuestion) => {
    save((f) => ({ questions: [...f.questions.filter((x) => x.id !== q.id), q] }));
    setSelected(q.id);
    setFresh(q.id);
  };
  const freeName = (base: string, n: number) => {
    while ([data.titleName, ...data.properties.map((p) => p.name)].includes(`${base} ${n}`)) n++;
    return `${base} ${n}`;
  };
  const add = async (type: PropertyType) => {
    setMenu(null);
    const made = await handle.addProperty(type, freeName("Question", questions.length + 1), undefined, type === "multi_select" ? THREE_OPTIONS : undefined);
    if (made) ask(newQuestion(made.id, type === "multi_select" ? { max: 1 } : {}));
  };
  const duplicate = async (q: FormQuestion, p: Property) => {
    setMenu(null);
    const made = await handle.addProperty(p.type, freeName(nameOf(q.id).replace(/ \d+$/, ""), 2), p.config ?? undefined, p.options.map(({ id: _id, ...o }) => o));
    if (!made) return;
    save((f) => {
      const at = f.questions.findIndex((x) => x.id === q.id) + 1;
      return { questions: [...f.questions.slice(0, at), { ...q, id: made.id, label: q.label, rules: [] }, ...f.questions.slice(at)] };
    });
    setSelected(made.id);
  };
  const remove = (id: string) => {
    setMenu(null);
    save((f) => ({ questions: f.questions.filter((q) => q.id !== id).map((q) => ({ ...q, rules: q.rules.map((r) => ({ ...r, show: r.show.filter((s) => s !== id) })) })) }));
  };
  const move = (id: string, to: number) =>
    save((f) => {
      const rest = f.questions.filter((q) => q.id !== id);
      const q = f.questions.find((x) => x.id === id);
      return q ? { questions: [...rest.slice(0, Math.max(0, to)), q, ...rest.slice(Math.max(0, to))] } : {};
    });
  const drag = useRowDrag({
    scope: `form:${props.view.id}`,
    onDrop: (item, spot) => {
      const rest = form.questions.filter((q) => q.id !== item.rowId);
      const at = rest.findIndex((q) => q.id === spot.rowId);
      if (spot.rowId !== item.rowId && at >= 0) move(item.rowId, at + (spot.where === "after" ? 1 : 0));
    },
  });

  // Filling the form with the database's own questions, or from nothing: asks which.
  if (!questions.length) {
    const askable = [TITLE_QUESTION, ...data.properties.filter((p) => isAskable(p.type)).map((p) => p.id)].slice(0, MAX_QUESTIONS);
    return (
      <div className="fb-start">
        <h3>Create questions from this database's properties?</h3>
        <p>Each question fills in a property, and each response becomes a new row. You can change them afterwards.</p>
        <button className="btn btn-primary" onClick={() => save({ questions: askable.map((id) => newQuestion(id)) })}>
          Create {askable.length} {askable.length === 1 ? "question" : "questions"}
        </button>
        <button className="btn btn-outline" onClick={() => ask(newQuestion(TITLE_QUESTION))}>
          Start from scratch
        </button>
      </div>
    );
  }

  const setCover = (file: File | undefined) => {
    if (file)
      void uploadFile(databaseId, file, file.name).then(
        (url) => save({ cover: url }),
        (err: Error) => setProblem(err.message),
      );
  };
  const access = ACCESS[form.access];
  const open = menu?.kind === "question" ? questions.find((q) => q.id === menu.id) : undefined;
  const at = open ? questions.indexOf(open) : -1;
  return (
    <div className="fb" onPointerDown={(e) => e.target === e.currentTarget && setSelected(null)}>
      {form.cover && (
        <div className="fb-cover">
          <img src={form.cover} alt="" draggable={false} />
          <div className="page-cover-tools">
            <button className="page-cover-btn" onClick={() => cover.current?.click()}>
              Change cover
            </button>
            <button className="page-cover-btn" onClick={() => save({ cover: null })}>
              Remove
            </button>
          </div>
        </div>
      )}
      <input
        ref={cover}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          setCover(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <div className="fb-page">
        {form.icon && (
          <button className={`fb-icon${form.cover ? " has-cover" : ""}`} title="Change icon" onClick={(e) => setIconAt(anchorOf(e.currentTarget))}>
            <PageIcon icon={form.icon} size={56} />
          </button>
        )}
        <div className="fb-hover">
          {!form.icon && (
            <button className="ghost-btn" onClick={(e) => setIconAt(anchorOf(e.currentTarget))}>
              <SmilePlus size={14} /> Form icon
            </button>
          )}
          {!form.cover && (
            <button className="ghost-btn" onClick={() => cover.current?.click()}>
              <ImageIcon size={14} /> Form cover
            </button>
          )}
        </div>
        <SavedText className="fb-title" value={form.title} placeholder="Form title" label="Form title" maxLength={300} onFocus={() => setSelected(null)} onSave={(title) => save({ title: title.trim() })} />
        <SavedText className="fb-description" lines value={form.description} placeholder="Description (optional)" label="Form description" maxLength={5000} onFocus={() => setSelected(null)} onSave={(description) => save({ description: description.trim() })} />
        <div className="fb-access">
          {access.icon} <span>{access.banner}</span>
          <button onClick={(e) => setMenu({ kind: "share", anchor: anchorOf(e.currentTarget) })}>Change</button>
        </div>
        {problem && (
          <p className="danger small" role="alert">
            {problem}
          </p>
        )}

        {questions.map((q) => {
          const p = property(q.id);
          const item = { rowId: q.id, group: null };
          const type = p?.type ?? "title";
          const shownBy = questions.flatMap((s) => s.rules.filter((r) => r.show.includes(q.id) && r.options.length).map((r) => ({ s, r })));
          return (
            <section
              key={q.id}
              className={`fb-card${selected === q.id ? " is-selected" : ""} ${drag.dropClass(q.id)}`}
              aria-label={labelOf(q)}
              onPointerDownCapture={() => setSelected(q.id)}
              {...drag.rowAttrs(item)}
            >
              <span className="fb-grip" title="Drag to move" {...drag.gripProps(item)}>
                <GripVertical size={14} />
              </span>
              <button className="fb-more" title="Question options" aria-label={`Options of ${labelOf(q)}`} onClick={(e) => setMenu({ kind: "question", id: q.id, anchor: anchorOf(e.currentTarget) })}>
                <MoreHorizontal size={16} />
              </button>
              <div className="fb-label">
                <SavedText value={labelOf(q)} placeholder="Question" label="Question" maxLength={500} autoFocus={fresh === q.id} onSave={(text) => relabel(q, text)} />
                {q.required && (
                  <span className="kf-required" title="Required">
                    *
                  </span>
                )}
              </div>
              {q.description !== null && <SavedText className="fb-help" lines value={q.description} placeholder="Add description" label="Question description" maxLength={2000} onSave={(description) => setQuestion(q.id, { description })} />}
              {shownBy.length > 0 && (
                <div className="fb-when">
                  <Split size={13} /> Shows when {shownBy.map(({ s, r }) => `${labelOf(s)} is ${r.options.flatMap((o) => property(s.id)?.options.find((x) => x.id === o)?.name ?? []).join(" or ")}`).join(", or ")}
                </div>
              )}
              {form.access === "web" && isInsideOnly(type) && <div className="fb-when">Left out while anyone on the web can open this form: its choices are only for the workspace.</div>}
              <AnswerSample question={q} property={p} onOptions={(options) => void handle.updateProperty(q.id, { options })} />
            </section>
          );
        })}

        <button className="fb-add" title="Add a question" aria-label="Add a question" disabled={form.questions.length >= MAX_QUESTIONS} onClick={(e) => setMenu({ kind: "add", anchor: anchorOf(e.currentTarget) })}>
          <Plus size={18} />
        </button>
      </div>

      {iconAt &&
        createPortal(
          <EmojiPicker
            anchor={{ top: iconAt.bottom + 6, left: iconAt.left }}
            onPick={(icon) => {
              save({ icon });
              setIconAt(null);
            }}
            onClose={() => setIconAt(null)}
          />,
          document.querySelector(".app") ?? document.body,
        )}
      {menu?.kind === "share" && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={360} sheet>
          <ShareForm view={props.view} form={form} save={save} />
        </Popover>
      )}
      {menu?.kind === "add" && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={240} sheet>
          <div className="menu-label">Select type</div>
          {QUESTION_TYPES.map((t) => (
            <button key={t.type} className="menu-item" onClick={() => void add(t.type)}>
              <PropertyIcon type={t.type} size={15} /> {t.label}
            </button>
          ))}
          {unasked.length > 0 && (
            <>
              <div className="menu-sep" />
              <div className="menu-label">Already in this database</div>
              {unasked.map((id) => (
                <button
                  key={id}
                  className="menu-item"
                  onClick={() => {
                    setMenu(null);
                    ask(newQuestion(id));
                  }}
                >
                  {id === TITLE_QUESTION ? <span className="db-prop-icon db-title-icon">Aa</span> : <PropertyIcon type={property(id)!.type} size={15} />} {nameOf(id)}
                </button>
              ))}
            </>
          )}
        </Popover>
      )}
      {open && menu?.kind === "question" && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={290} className="fb-menu" sheet>
          <QuestionMenu
            question={open}
            property={property(open.id)}
            others={questions.filter((q) => q.id !== open.id).map((q) => ({ id: q.id, label: labelOf(q) }))}
            onChange={(patch) => setQuestion(open.id, patch)}
            onType={(type) => {
              void handle.updateProperty(open.id, { type });
              setQuestion(open.id, { max: type === "multi_select" ? 1 : null, rules: [] });
            }}
            onSync={(on) => {
              if (on && open.label) renameProperty(open.id, open.label.slice(0, 200));
              setQuestion(open.id, { label: on ? null : nameOf(open.id) });
            }}
            onDuplicate={() => {
              const p = property(open.id);
              if (p) void duplicate(open, p);
            }}
            onDelete={() => remove(open.id)}
            first={at === 0}
            last={at === questions.length - 1}
            onMove={(to) => {
              setMenu(null);
              // Past a question that isn't showing (its property is gone), too.
              const beside = to === "up" ? questions[at - 1] : to === "down" ? questions[at + 1] : null;
              move(open.id, to === "top" ? 0 : to === "bottom" ? form.questions.length : form.questions.findIndex((q) => q.id === beside?.id));
            }}
          />
        </Popover>
      )}
    </div>
  );
}

/** How a question will be answered, and for options, the options themselves to edit. */
function AnswerSample({ question: q, property: p, onOptions }: { question: FormQuestion; property: Property | undefined; onOptions: (options: SelectOption[]) => void }) {
  const [adding, setAdding] = useState(0);
  if (!p || p.type === "text") return <div className={`fb-box${q.long ? " is-long" : ""}`}>Respondent's answer</div>;
  if (p.type === "checkbox")
    return (
      <div className="fb-option">
        <span className="kf-tick" /> Yes
      </div>
    );
  if (p.type === "files")
    return (
      <div className="fb-box">
        <Upload size={15} /> Upload
        <span className="fb-note">
          Up to {MAX_ANSWER_FILES} files, {MAX_ANSWER_FILE_BYTES / 1024 / 1024} MB each
        </span>
      </div>
    );
  if (!isChoice(p.type))
    return (
      <div className="fb-box">
        <PropertyIcon type={p.type} size={15} />
        {{ date: "Choose a date", person: "Choose people", relation: "Choose pages", number: "A number", email: "name@example.com", url: "example.com", phone: "A phone number", place: "Search for a location" }[p.type as string] ?? "Respondent's answer"}
      </div>
    );
  const max = isManyPick(p.type) ? q.max : 1;
  const names = p.options.map((o) => o.name.toLowerCase());
  return (
    <div className="fb-options">
      <div className="fb-note">
        {q.dropdown ? "Options below will appear in the dropdown. " : ""}
        {max === null ? "Respondents can select any number" : `Respondents can select up to ${max}`}
      </div>
      {p.options.map((o) => (
        <div key={o.id} className="fb-option">
          <span className={max === 1 ? "kf-radio" : "kf-tick"} />
          <SavedText
            value={o.name}
            placeholder="Option"
            label="Option"
            maxLength={100}
            onSave={(name) => {
              const next = name.trim();
              if (next && !names.includes(next.toLowerCase())) onOptions(p.options.map((x) => (x.id === o.id ? { ...x, name: next } : x)));
              else if (next && next.toLowerCase() === o.name.toLowerCase()) onOptions(p.options.map((x) => (x.id === o.id ? { ...x, name: next } : x)));
            }}
          />
          <button className="icon-btn" title="Remove option" aria-label={`Remove ${o.name}`} onClick={() => onOptions(p.options.filter((x) => x.id !== o.id))}>
            <X size={13} />
          </button>
        </div>
      ))}
      <div className="fb-option is-new" key={`new-${adding}-${p.options.length}`}>
        <Plus size={16} />
        <input
          className="fb-text"
          placeholder="Add option"
          aria-label="Add option"
          maxLength={100}
          autoFocus={adding > 0}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") e.currentTarget.blur();
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            const name = e.currentTarget.value.trim();
            if (!name || names.includes(name.toLowerCase())) return;
            setAdding(adding + 1);
            e.currentTarget.value = "";
            onOptions([...p.options, { id: "", name }]);
          }}
          onBlur={(e) => {
            const name = e.currentTarget.value.trim();
            e.currentTarget.value = "";
            if (name && !names.includes(name.toLowerCase())) onOptions([...p.options, { id: "", name }]);
          }}
        />
      </div>
    </div>
  );
}

const LIMITS = [null, 1, 2, 3, 4, 5, 10];

function QuestionMenu(props: {
  question: FormQuestion;
  property: Property | undefined;
  others: { id: string; label: string }[];
  first: boolean;
  last: boolean;
  onChange: (patch: Partial<FormQuestion>) => void;
  onType: (type: PropertyType) => void;
  onSync: (on: boolean) => void;
  onMove: (to: "up" | "down" | "top" | "bottom") => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { question: q, property: p, onChange } = props;
  const [step, setStep] = useState<"type" | "max" | "logic" | null>(null);
  const type = p?.type ?? "text";
  const back = (label: string) => (
    <button className="menu-item fb-back" onClick={() => setStep(null)}>
      <ArrowLeft size={15} /> {label}
    </button>
  );
  if (step === "type")
    return (
      <>
        {back("Question type")}
        {QUESTION_TYPES.map((t) => (
          <button
            key={t.type}
            className="menu-item"
            onClick={() => {
              if (t.type !== type) props.onType(t.type);
              setStep(null);
            }}
          >
            <PropertyIcon type={t.type} size={15} /> {t.label}
            {t.type === type && <Check size={14} className="menu-check" />}
          </button>
        ))}
      </>
    );
  if (step === "max")
    return (
      <>
        {back("Max selection")}
        {LIMITS.map((n) => (
          <button
            key={n ?? 0}
            className="menu-item"
            onClick={() => {
              onChange({ max: n });
              setStep(null);
            }}
          >
            {n ?? "Unlimited"}
            {n === q.max && <Check size={14} className="menu-check" />}
          </button>
        ))}
      </>
    );
  if (step === "logic" && p)
    return (
      <>
        {back("Conditional logic")}
        <LogicEditor rules={q.rules} options={p.options} others={props.others} onChange={(rules) => onChange({ rules })} />
      </>
    );
  const rules = q.rules.filter((r) => r.options.length && r.show.length).length;
  return (
    <>
      <div className="menu-label">Question options</div>
      <SwitchRow label="Required" on={q.required} onChange={(required) => onChange({ required })} />
      <SwitchRow label="Description" on={q.description !== null} onChange={(on) => onChange({ description: on ? "" : null })} />
      {(!p || p.type === "text") && <SwitchRow label="Long answer" on={q.long} onChange={(long) => onChange({ long })} />}
      {p && isChoice(p.type) && <SwitchRow label="Show as a dropdown" on={q.dropdown} onChange={(dropdown) => onChange({ dropdown })} />}
      {isManyPick(type) && (
        <button className="menu-item" onClick={() => setStep("max")}>
          Max selection
          <span className="db-calc-current">
            {q.max ?? "Unlimited"} <ChevronRight size={14} />
          </span>
        </button>
      )}
      <div className="menu-sep" />
      {p && (
        <button className="menu-item" onClick={() => setStep("type")}>
          Question type
          <span className="db-calc-current">
            {typeLabel(p.type)} <ChevronRight size={14} />
          </span>
        </button>
      )}
      <SwitchRow label="Sync with property name" on={q.label === null} onChange={props.onSync} />
      {p && canBranch(p.type) && props.others.length > 0 && (
        <button className="menu-item" onClick={() => setStep("logic")}>
          <Split size={15} /> {rules ? "Conditional logic" : "Add conditional logic"}
          <span className="db-calc-current">
            {rules || ""} <ChevronRight size={14} />
          </span>
        </button>
      )}
      <div className="menu-sep" />
      {!props.first && (
        <>
          <button className="menu-item" onClick={() => props.onMove("up")}>
            <ArrowUp size={15} /> Move up
          </button>
          <button className="menu-item" onClick={() => props.onMove("top")}>
            <ArrowUpToLine size={15} /> Move to top
          </button>
        </>
      )}
      {!props.last && (
        <>
          <button className="menu-item" onClick={() => props.onMove("down")}>
            <ArrowDown size={15} /> Move down
          </button>
          <button className="menu-item" onClick={() => props.onMove("bottom")}>
            <ArrowDownToLine size={15} /> Move to bottom
          </button>
        </>
      )}
      {p && (
        <button className="menu-item" onClick={props.onDuplicate}>
          <Copy size={15} /> Duplicate question
        </button>
      )}
      {props.others.length > 0 && (
        <button className="menu-item danger" title="Its property and answers stay in the database" onClick={props.onDelete}>
          <Trash2 size={15} /> Delete question
        </button>
      )}
    </>
  );
}

/** "If the answer is [these], show [those questions]", as many times as needed. */
function LogicEditor(props: { rules: FormRule[]; options: SelectOption[]; others: { id: string; label: string }[]; onChange: (rules: FormRule[]) => void }) {
  const rules = props.rules.length ? props.rules : [{ options: [], show: [] }];
  const set = (i: number, patch: Partial<FormRule>) => props.onChange(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const flip = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const chips = (all: { id: string; name: string }[], on: string[], change: (next: string[]) => void) => (
    <div className="fb-chips">
      {all.map((x) => (
        <button key={x.id} className={`fb-chip${on.includes(x.id) ? " is-on" : ""}`} aria-pressed={on.includes(x.id)} onClick={() => change(flip(on, x.id))}>
          {x.name}
        </button>
      ))}
    </div>
  );
  return (
    <div className="fb-logic">
      {rules.map((r, i) => (
        <div key={i} className="fb-rule">
          <div className="fb-rule-head">
            If the answer is
            {props.rules.length > 0 && (
              <button className="icon-btn" title="Remove rule" aria-label="Remove rule" onClick={() => props.onChange(rules.filter((_, j) => j !== i))}>
                <X size={13} />
              </button>
            )}
          </div>
          {props.options.length ? chips(props.options, r.options, (options) => set(i, { options })) : <div className="fb-note">Add options to this question first.</div>}
          <div className="fb-rule-head">show</div>
          {chips(
            props.others.map((o) => ({ id: o.id, name: o.label })),
            r.show,
            (show) => set(i, { show }),
          )}
        </div>
      ))}
      <button className="menu-item" onClick={() => props.onChange([...rules, { options: [], show: [] }])}>
        <Plus size={15} /> Add rule
      </button>
      <div className="fb-note">A question chosen here stays hidden until one of its answers is picked.</div>
    </div>
  );
}

// ── Preview, Share form and settings ─────────────────────────────────────────

const ACCESS: Record<FormAccess, { icon: ReactNode; name: string; banner: string }> = {
  workspace: { icon: <Users size={15} />, name: "Anyone here with the link", banner: "Only people in this workspace can fill out this form." },
  web: { icon: <Globe size={15} />, name: "Anyone on the web with the link", banner: "Anyone with the link can fill out this form." },
  closed: { icon: <Lock size={15} />, name: "No one", banner: "This form is closed: it takes no responses." },
};

/** The form's buttons in the database's bar. */
export function FormTools(props: FormProps & { onOpen: (pageId: string) => void }) {
  const { view, user } = props;
  const { form, save } = useForm(props);
  const [panel, setPanel] = useState<{ kind: "settings" | "share"; anchor: Anchor } | null>(null);
  const [preview, setPreview] = useState(false);
  if (!form.questions.length) return null;
  return (
    <>
      <button className="icon-btn" title="Form settings" aria-label="Form settings" onClick={(e) => setPanel({ kind: "settings", anchor: anchorOf(e.currentTarget) })}>
        <SlidersHorizontal size={15} />
      </button>
      <button className="btn btn-outline fb-tool" onClick={() => setPreview(true)}>
        <Eye size={14} /> Preview
      </button>
      <button className="btn btn-primary fb-tool" onClick={(e) => setPanel({ kind: "share", anchor: anchorOf(e.currentTarget) })}>
        Share form
      </button>
      {panel?.kind === "share" && (
        <Popover anchor={panel.anchor} onClose={() => setPanel(null)} width={360} sheet>
          <ShareForm view={view} form={form} save={save} />
        </Popover>
      )}
      {panel?.kind === "settings" && (
        <Popover anchor={panel.anchor} onClose={() => setPanel(null)} width={320} className="fb-menu" sheet>
          <SwitchRow
            label="Tell me about each response"
            on={form.notify.includes(user.id)}
            onChange={(on) => save({ notify: on ? [...form.notify, user.id] : form.notify.filter((id) => id !== user.id) })}
          />
          <div className="menu-sep" />
          <div className="menu-label">Submit button</div>
          <SavedText className="fb-field" value={form.submitText} placeholder={SUBMIT_TEXT} label="Submit button text" maxLength={60} onSave={(submitText) => save({ submitText: submitText.trim() })} />
          <div className="fb-colors" role="radiogroup" aria-label="Submit button color">
            {SUBMIT_COLORS.map((c) => (
              <button
                key={c}
                role="radio"
                aria-checked={form.submitColor === c}
                aria-label={c === "default" ? "Default blue" : c}
                title={c === "default" ? "Default" : c}
                className={form.submitColor === c ? "is-on" : ""}
                style={{ background: c === "default" ? "#2383e2" : `var(--tag-${c}-bg)` }}
                onClick={() => save({ submitColor: c })}
              />
            ))}
          </div>
          <div className="menu-label">After submitting</div>
          <SavedText className="fb-field" value={form.doneTitle} placeholder={DONE_TITLE} label="Confirmation title" maxLength={300} onSave={(doneTitle) => save({ doneTitle: doneTitle.trim() })} />
          <SavedText className="fb-field" lines value={form.doneBody} placeholder={DONE_BODY} label="Confirmation message" maxLength={5000} onSave={(doneBody) => save({ doneBody: doneBody.trim() })} />
        </Popover>
      )}
      {preview && (
        <PreviewForm
          viewId={view.id}
          onClose={() => setPreview(false)}
          onOpen={(id) => {
            setPreview(false);
            props.onOpen(id);
          }}
        />
      )}
    </>
  );
}

function ShareForm({ view, form, save }: { view: DbView; form: FormSettings; save: (patch: Partial<FormSettings>) => void }) {
  /** Where forms open from outside the network; null when the server isn't set up for it, undefined until it says. */
  const [formsUrl, setFormsUrl] = useState<string | null | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    api.get<{ formsUrl: string | null }>("/api/agents/config").then(
      (c) => setFormsUrl(c.formsUrl ?? null),
      () => setFormsUrl(null),
    );
  }, []);
  const web = form.access === "web";
  const link = web && formsUrl ? `${formsUrl}/${view.id}` : `${location.origin}/form/${view.id}`;
  return (
    <div className="fb-share">
      <div className="menu-label">Who can fill out</div>
      {(["workspace", "web", "closed"] as const).map((a) => (
        <button key={a} role="menuitemradio" aria-checked={form.access === a} className="menu-item" onClick={() => save({ access: a })}>
          {ACCESS[a].icon} {ACCESS[a].name}
          {form.access === a && <Check size={14} className="menu-check" />}
        </button>
      ))}
      {web && formsUrl === null && (
        <p className="fb-note">
          For now the link only opens for people who can reach this server. To open forms to everyone, run <code>./kv public on</code> on the server (its setup guide has the steps).
        </p>
      )}
      <div className="menu-sep" />
      <SwitchRow label="Anonymous responses" on={web || form.anonymous} disabled={web} onChange={(anonymous) => save({ anonymous })} />
      <p className="fb-note">{web ? "Responses from the web don't say who sent them." : form.anonymous ? "Responses don't say who sent them." : "Each response says who sent it."}</p>
      <div className="fb-link">
        <span title={link}>{link.replace(/^https?:\/\//, "")}</span>
        <button
          className="btn btn-primary"
          disabled={form.access === "closed"}
          onClick={() => {
            copyText(link);
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          }}
        >
          {copied ? <Check size={14} /> : <Link2 size={14} />} {copied ? "Copied" : "Copy form link"}
        </button>
      </div>
    </div>
  );
}

/** The form as it'll look, over the page. Sending it makes a real response. */
function PreviewForm({ viewId, onClose, onOpen }: { viewId: string; onClose: () => void; onOpen: (pageId: string) => void }) {
  const [state, setState] = useState<FormState>({ state: "loading" });
  const load = useCallback(() => void loadForm(viewId, true).then(setState), [viewId]);
  useEffect(load, [load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && onClose();
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div className="modal-backdrop fb-preview-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal fb-preview" role="dialog" aria-modal="true" aria-label="Form preview">
        <button className="icon-btn fb-preview-x" title="Close" aria-label="Close" onClick={onClose}>
          <X size={16} />
        </button>
        <div className="fb-preview-scroll">
          {state.state === "open" ? (
            <FormView form={state.form} place={PlaceAnswer} onSubmit={(answers, files) => submitForm(viewId, answers, files)} onOpenResponse={onOpen} />
          ) : (
            state.state !== "loading" && (
              <div className="db-loading">
                <span>The form didn't load.</span>
                <button className="db-retry-btn" onClick={load}>
                  Retry
                </button>
              </div>
            )
          )}
        </div>
      </div>
    </div>,
    document.querySelector(".app") ?? document.body,
  );
}
