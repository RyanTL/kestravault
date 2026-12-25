import { Suspense, lazy, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  Archive,
  ArrowDownToLine,
  ArrowUpRight,
  Bell,
  ChevronDown,
  ChevronRight,
  Copy,
  Ellipsis,
  FilePlus,
  FileText,
  Globe,
  GripVertical,
  ListChecks,
  ListFilter,
  MessageCircleQuestion,
  PenLine,
  Plus,
  Smile,
  SquarePlus,
  Table,
  Trash2,
  Variable,
  Webhook,
  X,
} from "lucide-react";
import type { Page, Property } from "../api";
import { useDirectory } from "../directory";
import { AiAvatar } from "../components/AiAvatar";
import { EmojiPicker } from "../components/EmojiPicker";
import { PageIcon } from "../components/PageIcon";
import { PopMenu } from "../components/PopMenu";
import { PropertyIcon } from "../database/cells";
import { AdvancedFilterEditor } from "../database/AdvancedFilter";
import { makeLinkContext } from "../database/relation";
import { PropertyPicker } from "../database/ViewRules";
import { linkPageCandidates, pageTrail } from "../editor/linkPages";
import { withScheme } from "../editor/linkHref";
import { pageTitle } from "../store";
import { MAX_PEOPLE, MAX_STEPS, TITLE_KEY, newStep, renameVar, stepProblem, type ActionValue, type Step, type StepKind, type StepOf, type Where, type Which } from "../../shared/actions.ts";
import { AUTOMATION_STEPS } from "../../shared/automation.ts";
import { groupRules } from "../../shared/dbquery.ts";
import { Pick, PickList, type PickRow } from "./Pick";
import { titleProperty, useSchema } from "./schemas";
import { TokenField, type Scope } from "./TokenField";
import { People, PeopleList, ValueField, settable, startValue, useFormulaScope, type ValuesStep } from "./ValueField";

// The editor behind "Insert blocks" is BlockNote: loaded when a step needs it.
const StepBlocks = lazy(() => import("./StepBlocks").then((m) => ({ default: m.StepBlocks })));

// ── The steps of a button ────────────────────────────────────────────────────
// "Do": a card per action, each with its choices in its title and its
// values below, dragged by the handle at its left, folded or removed from the
// right. "New action" lists what there is.

const ico = { size: 16, strokeWidth: 1.7 };

export const ACTIONS: { kind: StepKind; label: string; icon: ReactNode }[] = [
  { kind: "insert_blocks", label: "Insert blocks", icon: <SquarePlus {...ico} /> },
  { kind: "add_page", label: "Add page to…", icon: <FilePlus {...ico} /> },
  { kind: "edit_pages", label: "Edit pages in…", icon: <PenLine {...ico} /> },
  { kind: "archive_pages", label: "Archive pages in…", icon: <Archive {...ico} /> },
  { kind: "page_icon", label: "Edit page icon…", icon: <Smile {...ico} /> },
  { kind: "notify", label: "Send notification to…", icon: <Bell {...ico} /> },
  { kind: "confirm", label: "Show confirmation", icon: <MessageCircleQuestion {...ico} /> },
  { kind: "open", label: "Open page or URL", icon: <ArrowUpRight {...ico} /> },
  { kind: "ask_ai", label: "Send message to Kestra AI", icon: <AiAvatar size={17} /> },
  { kind: "webhook", label: "Send webhook", icon: <Webhook {...ico} /> },
  { kind: "variables", label: "Define variables", icon: <Variable {...ico} /> },
];
const iconOf = (kind: StepKind) => ACTIONS.find((a) => a.kind === kind)!.icon;

const PLACES: { id: Where; label: string }[] = [
  { id: "above", label: "Above button" },
  { id: "below", label: "Below button" },
  { id: "top", label: "At top of page" },
  { id: "bottom", label: "At bottom of page" },
];

interface Keyed {
  key: number;
  step: Step;
}
let nextKey = 1;
const keyed = (step: Step): Keyed => ({ key: nextKey++, step });

export function StepsEditor(props: { steps: Step[]; onChange: (steps: Step[]) => void; pageId: string; theme: "light" | "dark"; /** For a button property: the database it's in. It has no page of its own to put blocks in. */ database?: string; /** For an automation: whether a page starts it, or a time does. */ starts?: "page" | "time"; /** Variables there from the start: what a webhook sends. */ given?: string[] }) {
  const { onChange, pageId, theme, starts } = props;
  const { pages } = useDirectory();
  const [items, setItems] = useState<Keyed[]>(() => props.steps.map(keyed));
  const [folded, setFolded] = useState<ReadonlySet<number>>(new Set());
  const [fresh, setFresh] = useState<number | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const list = useRef<HTMLDivElement>(null);

  // Changed somewhere else (undo, another device): the steps as they are now, keeping the cards that stay the same.
  const written = useRef(JSON.stringify(props.steps));
  const now = JSON.stringify(props.steps);
  const [seen, setSeen] = useState(now);
  if (seen !== now) {
    setSeen(now);
    if (now !== JSON.stringify(items.map((i) => i.step)))
      setItems(props.steps.map((step, i) => (items[i] && JSON.stringify(items[i].step) === JSON.stringify(step) ? items[i] : items[i]?.step.do === step.do ? { key: nextKey++, step } : keyed(step))));
  }

  const put = (next: Keyed[]) => {
    setItems(next);
    const steps = next.map((i) => i.step);
    written.current = JSON.stringify(steps);
    onChange(steps);
  };
  const latest = useRef(items);
  latest.current = items;
  const change = (key: number, step: Step) => put(latest.current.map((i) => (i.key === key ? { key, step } : i)));
  const add = (kind: Picked, at: number) => {
    const made = keyed(kind === "edit_this" ? { do: "edit_pages", database: database!, which: "this", values: {} } : newStep(kind));
    setFresh(made.key);
    put([...latest.current.slice(0, at), made, ...latest.current.slice(at)]);
  };

  const page = pages.get(pageId);
  const parent = page?.parentId ? pages.get(page.parentId) : undefined;
  // On a schedule there's no page that started it, so none of a page's properties either.
  const database = starts === "time" ? null : (props.database ?? (parent?.isDatabase ? parent.id : null));
  const actions = actionsFor(database, !!props.database || !!starts).filter((a) => !starts || a.kind === "edit_this" || (AUTOMATION_STEPS.includes(a.kind) && (starts === "page" || a.kind !== "page_icon")));
  const own = useSchema(database);
  const ownProps = useMemo(() => (own ? [own.titleName, ...own.properties.map((p) => p.name)] : []), [own]);

  // Drag by the handle: the cards make room as it goes past the middle of each.
  const grab = (e: ReactPointerEvent, key: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const move = (ev: PointerEvent) => {
      const cards = [...(list.current?.querySelectorAll<HTMLElement>(":scope > .kv-step") ?? [])];
      const from = latest.current.findIndex((i) => i.key === key);
      if (from < 0) return;
      let to = 0;
      cards.forEach((card, i) => {
        if (i === from) return;
        const r = card.getBoundingClientRect();
        if (ev.clientY > r.top + r.height / 2) to++;
      });
      if (to === from) return;
      const next = [...latest.current];
      const [it] = next.splice(from, 1);
      next.splice(to, 0, it!);
      latest.current = next;
      setItems(next);
    };
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", up);
      setDragged(null);
      put(latest.current);
    };
    setDragged(key);
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
  };

  const varsBefore = (at: number, own = false) => [
    ...(props.given ?? []),
    ...items.slice(0, own ? at + 1 : at).flatMap((i) => (i.step.do === "variables" ? i.step.variables.map((v) => v.name).filter(Boolean) : [])),
  ];

  return (
    <>
      <div className="kv-steps" ref={list}>
        {items.map(({ key, step }, i) => (
          <StepCard
            key={key}
            step={step}
            fresh={fresh === key}
            folded={folded.has(key)}
            dragged={dragged === key}
            onFold={() => setFolded((f) => new Set(f.has(key) ? [...f].filter((k) => k !== key) : [...f, key]))}
            onGrab={(e) => grab(e, key)}
            onChange={(s) => change(key, s)}
            onRename={(from, to) => put(latest.current.map((x) => ({ ...x, step: renameVar([x.step], from, to)[0]! })))}
            onAdd={(kind, below) => add(kind, i + (below ? 1 : 0))}
            onDuplicate={() => put([...items.slice(0, i + 1), keyed(step), ...items.slice(i + 1)])}
            onDelete={() => put(items.filter((x) => x.key !== key))}
            full={items.length >= MAX_STEPS}
            theme={theme}
            actions={actions}
            scopeAt={(within) => ({ pageId, database, vars: varsBefore(i, within), props: ownProps, added: items.slice(0, i).some((x) => x.step.do === "add_page"), who: starts === "time" ? "none" : starts ? "change" : "click" })}
          />
        ))}
      </div>
      {items.length < MAX_STEPS && <AddAction label={items.length ? "Add action" : "New action"} actions={actions} onPick={(kind) => add(kind, items.length)} />}
    </>
  );
}

/** A kind of action, or "Edit property…": the same as editing pages, for the one the button is on. */
type Picked = StepKind | "edit_this";
type ActionRow = { kind: Picked; label: string; icon: ReactNode };

/** What a button can do where it is: in a database's page it can edit that page, and one in every row can't insert blocks. */
const actionsFor = (database: string | null, everyRow: boolean): ActionRow[] => [
  ...(database ? [{ kind: "edit_this" as const, label: "Edit property…", icon: <ListChecks {...ico} /> }] : []),
  ...ACTIONS.filter((a) => !everyRow || a.kind !== "insert_blocks"),
];

function ActionList({ actions, onPick }: { actions: ActionRow[]; onPick: (kind: Picked) => void }) {
  return <PickList search="Search actions…" empty="No actions match." rows={actions.map((a) => ({ id: a.kind, label: a.label, icon: a.icon }))} onPick={(id) => onPick(id as Picked)} />;
}

function AddAction({ label, actions, onPick }: { label: string; actions: ActionRow[]; onPick: (kind: Picked) => void }) {
  return (
    <Pick
      className="kv-step-add"
      width={280}
      title={label}
      label={
        <>
          <Plus size={16} strokeWidth={1.8} /> {label}
        </>
      }
    >
      {(close) => (
        <ActionList
          actions={actions}
          onPick={(kind) => {
            close();
            onPick(kind);
          }}
        />
      )}
    </Pick>
  );
}

interface CardProps {
  step: Step;
  /** Just added: its first field takes the cursor. */
  fresh: boolean;
  folded: boolean;
  dragged: boolean;
  full: boolean;
  theme: "light" | "dark";
  onFold: () => void;
  onGrab: (e: ReactPointerEvent) => void;
  onChange: (step: Step) => void;
  onRename: (from: string, to: string) => void;
  onAdd: (kind: Picked, below: boolean) => void;
  actions: ActionRow[];
  onDuplicate: () => void;
  onDelete: () => void;
  /** What it can name; `within`: its own variables too. */
  scopeAt: (within?: boolean) => Scope;
}

function StepCard(props: CardProps) {
  const { step, folded } = props;
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [adding, setAdding] = useState<boolean | null>(null);
  const problem = stepProblem(step);
  const body = <StepBody {...props} />;
  const run = (fn: () => void) => () => {
    setMenu(null);
    fn();
  };
  const closeMenu = () => {
    setMenu(null);
    setAdding(null);
  };
  return (
    <div className={`kv-step is-${step.do.replace("_", "-")}${folded ? " is-folded" : ""}${props.dragged ? " is-dragged" : ""}`} data-step={step.do}>
      <button type="button" className="kv-step-grip" aria-label="Drag to move" title="Drag to move" onPointerDown={props.onGrab}>
        <GripVertical size={14} />
      </button>
      <div className="kv-step-head">
        <span className="kv-step-icon">{iconOf(step.do)}</span>
        <div className="kv-step-title">
          <StepTitle {...props} />
        </div>
        <div className="kv-step-tools">
          {folded && problem && <span className="kv-step-todo">{problem}</span>}
          <button type="button" className="icon-btn" title={folded ? "Expand" : "Collapse"} aria-label={folded ? "Expand" : "Collapse"} aria-expanded={!folded} onClick={props.onFold}>
            {folded ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
          </button>
          <button type="button" className="icon-btn" title="More" aria-label="More" aria-haspopup="menu" onClick={(e) => setMenu(e.currentTarget.getBoundingClientRect())}>
            <Ellipsis size={16} />
          </button>
        </div>
      </div>
      {!folded && body}
      {menu && (
        <PopMenu anchor={menu} onClose={closeMenu} className={`kv-pick-menu${adding === null ? "" : " is-list"}`}>
          {adding === null ? (
            <>
              {!props.full && (
                <>
                  <button type="button" className="menu-item" onClick={() => setAdding(false)}>
                    <Plus {...ico} /> Add action above
                  </button>
                  <button type="button" className="menu-item" onClick={() => setAdding(true)}>
                    <Plus {...ico} /> Add action below
                  </button>
                  <button type="button" className="menu-item" onClick={run(props.onDuplicate)}>
                    <Copy {...ico} /> Duplicate
                  </button>
                </>
              )}
              <button type="button" className="menu-item danger" onClick={run(props.onDelete)}>
                <Trash2 {...ico} /> Delete
              </button>
            </>
          ) : (
            <ActionList
              actions={props.actions}
              onPick={(kind) => {
                closeMenu();
                props.onAdd(kind, adding);
              }}
            />
          )}
        </PopMenu>
      )}
    </div>
  );
}

// ── Titles ──

const pageFace = (p: Page) => <PageIcon icon={p.icon} size={15} fallback={p.isDatabase ? <Table size={15} strokeWidth={1.7} /> : <FileText size={15} strokeWidth={1.7} />} />;

function DatabasePick({ id, onPick }: { id: string; onPick: (id: string) => void }) {
  const { pages } = useDirectory();
  const database = pages.get(id);
  return (
    <Pick
      empty={!database}
      title="Database"
      width={300}
      label={
        database ? (
          <>
            {pageFace(database)} {pageTitle(database)}
          </>
        ) : id ? (
          "Database not found"
        ) : (
          "Select a database"
        )
      }
    >
      {(close) => (
        <PickList
          search="Search databases…"
          empty="No databases"
          rows={linkPageCandidates([...pages.values()].filter((p) => p.isDatabase), "").map((p) => ({ id: p.id, label: pageTitle(p), icon: pageFace(p), hint: pageTrail(pages, p), checked: p.id === id || undefined }))}
          onPick={(next) => {
            close();
            if (next !== id) onPick(next);
          }}
        />
      )}
    </Pick>
  );
}

function StepTitle(props: CardProps) {
  const { step, onChange } = props;
  switch (step.do) {
    case "insert_blocks":
      return (
        <>
          Insert blocks
          <Pick label={PLACES.find((p) => p.id === step.where)!.label.toLowerCase()} title="Where" width={200}>
            {(close) => (
              <PickList
                rows={PLACES.map((p) => ({ ...p, checked: p.id === step.where || undefined }))}
                onPick={(id) => {
                  close();
                  onChange({ ...step, where: id as Where });
                }}
              />
            )}
          </Pick>
        </>
      );
    case "add_page":
      return <AddPageTitle step={step} onChange={onChange} />;
    case "edit_pages":
      return <EditPagesTitle {...props} step={step} />;
    case "archive_pages":
      return <EditPagesTitle {...props} step={step} />;
    case "page_icon":
      return <IconTitle step={step} onChange={onChange} />;
    case "notify":
      return (
        <>
          Send notification to
          <Pick label={<People ids={step.people} placeholder="select people" who={props.scopeAt().who} />} empty={!step.people.length} title="People">
            {() => <PeopleList ids={step.people} who={props.scopeAt().who} onChange={(people) => onChange({ ...step, people: people.slice(0, MAX_PEOPLE) })} />}
          </Pick>
        </>
      );
    case "confirm":
      return <>Show confirmation</>;
    case "open":
      return <OpenTitle {...props} step={step} />;
    case "ask_ai":
      return <>Send message to Kestra AI</>;
    case "webhook":
      return <>Send webhook</>;
    case "variables":
      return <>Define variables</>;
  }
}

function IconTitle({ step, onChange }: { step: StepOf<"page_icon">; onChange: (s: Step) => void }) {
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  return (
    <>
      Edit page icon to
      <button
        type="button"
        className={`kv-pick${step.icon ? "" : " is-empty"}`}
        title="Icon"
        aria-haspopup="dialog"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ top: r.bottom + 4, left: r.left });
        }}
      >
        <span className="kv-pick-label">{step.icon ? <PageIcon icon={step.icon} size={17} /> : "choose an icon"}</span>
      </button>
      {at && (
        <EmojiPicker
          anchor={at}
          onClose={() => setAt(null)}
          onPick={(icon) => {
            setAt(null);
            onChange({ ...step, icon: icon ?? "" });
          }}
        />
      )}
    </>
  );
}

function AddPageTitle({ step, onChange }: { step: StepOf<"add_page">; onChange: (s: Step) => void }) {
  const schema = useSchema(step.database);
  const templates = schema?.templates ?? [];
  const template = templates.find((t) => t.id === step.template);
  return (
    <>
      Add page to
      <DatabasePick id={step.database} onPick={(database) => onChange({ do: "add_page", database, values: { [TITLE_KEY]: step.values[TITLE_KEY] ?? "" } })} />
      {templates.length > 0 && (
        <>
          as
          <Pick label={template ? template.title || "Untitled" : "empty page"} title="Template" width={220}>
            {(close) => (
              <PickList
                rows={[{ id: "", label: "Empty page", checked: !template || undefined }, ...templates.map((t) => ({ id: t.id, label: t.title || "Untitled", icon: <PageIcon icon={t.icon} size={15} fallback={<FileText size={15} strokeWidth={1.7} />} />, checked: t.id === step.template || undefined }))]}
                onPick={(id) => {
                  close();
                  const { template: _, ...rest } = step;
                  onChange(id ? { ...rest, template: id } : rest);
                }}
              />
            )}
          </Pick>
        </>
      )}
    </>
  );
}

function EditPagesTitle({ step, onChange, scopeAt }: CardProps & { step: StepOf<"edit_pages" | "archive_pages"> }) {
  const { pages, ws, navigate } = useDirectory();
  const schema = useSchema(step.database);
  const here = scopeAt().database === step.database && !!step.database;
  const links = useMemo(() => makeLinkContext([...pages.values()], (id) => navigate(`/p/${id}`)), [pages, navigate]);
  const rules = typeof step.which === "object" ? groupRules(step.which).length : 0;
  const filtered = typeof step.which === "object";
  const set = (which: Which) => onChange({ ...step, which });
  const archives = step.do === "archive_pages";
  const all = schema ? [titleProperty(schema), ...schema.properties] : [];
  const rows: PickRow[] = [
    ...(here ? [{ id: "this", label: "This page", icon: <FileText {...ico} />, checked: step.which === "this" || undefined }] : []),
    { id: "all", label: "All pages", icon: <Table {...ico} />, checked: step.which === "all" || undefined },
    { id: "filter", label: "Pages that match a filter…", icon: <ListFilter {...ico} />, checked: filtered || undefined },
  ];
  return (
    <>
      {archives ? "Archive" : "Edit"}
      <Pick label={step.which === "this" ? "this page" : step.which === "all" ? "all pages" : rules ? `pages matching ${rules} ${rules === 1 ? "rule" : "rules"}` : "pages matching a filter"} empty={filtered && !rules} title="Which pages" width={filtered ? 460 : 260}>
        {(close) =>
          filtered && schema && typeof step.which === "object" ? (
            <div className="kv-step-filter">
              <AdvancedFilterEditor group={step.which} all={all} members={ws?.members ?? []} links={links} onChange={(g) => set(g ?? "all")} />
            </div>
          ) : (
            <PickList
              rows={rows}
              onPick={(id) => {
                if (id === "filter") return set({ mode: "and", items: [] });
                close();
                set(id as "this" | "all");
              }}
            />
          )
        }
      </Pick>
      in
      <DatabasePick id={step.database} onPick={(database) => {
          const own = database === scopeAt().database;
          onChange(archives ? { do: "archive_pages", database, which: own ? "this" : { mode: "and", items: [] } } : { do: "edit_pages", database, which: own ? "this" : "all", values: {} });
        }}
      />
    </>
  );
}

const looksLikeAddress = (q: string) => /^(https?:\/\/|mailto:)\S+$/i.test(q) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(q);

function OpenTitle({ step, onChange, scopeAt }: CardProps & { step: StepOf<"open"> }) {
  const { pages } = useDirectory();
  const target = step.page && step.page !== "new" ? pages.get(step.page) : undefined;
  const { added } = scopeAt();
  const label = step.url ? (
    <>
      <Globe size={14} strokeWidth={1.8} /> {step.url.replace(/^https?:\/\/(www\.)?/, "")}
    </>
  ) : step.page === "new" ? (
    <>
      <FilePlus size={14} strokeWidth={1.8} /> Page added
    </>
  ) : target ? (
    <>
      {pageFace(target)} {pageTitle(target)}
    </>
  ) : step.page ? (
    "Page not found"
  ) : (
    "select a page or paste a link"
  );
  return (
    <>
      Open
      <Pick label={label} empty={!step.url && !target && step.page !== "new"} title="What to open" width={320}>
        {(close) => (
          <PickList
            search="Search pages or paste a link…"
            empty="No pages match"
            extra={(q) => (looksLikeAddress(q) ? [{ id: `url:${withScheme(q)}`, label: q, hint: "Open this link", icon: <Globe {...ico} /> }] : [])}
            rows={[
              ...(added ? [{ id: "new", label: "Page added", hint: "By the step before", icon: <FilePlus {...ico} />, checked: step.page === "new" || undefined }] : []),
              ...[...pages.values()]
                .filter((p) => !p.deletedAt && !p.archivedAt)
                .sort((a, b) => b.updatedAt - a.updatedAt)
                .map((p) => ({ id: p.id, label: pageTitle(p), icon: pageFace(p), hint: pageTrail(pages, p), checked: p.id === step.page || undefined })),
            ]}
            onPick={(id) => {
              close();
              onChange(id.startsWith("url:") ? { do: "open", url: id.slice(4) } : { do: "open", page: id });
            }}
          />
        )}
      </Pick>
    </>
  );
}

// ── Bodies ──

function StepBody(props: CardProps) {
  const { step, onChange, scopeAt } = props;
  const from = scopeAt();
  // The fields' menus are made for a scope: the same one while nothing in it changes.
  const key = JSON.stringify(from);
  const scope = useMemo(() => JSON.parse(key) as Scope, [key]);
  switch (step.do) {
    case "insert_blocks":
      return (
        <div className="kv-step-body">
          <Suspense fallback={<div className="kv-step-blocks" />}>
            <StepBlocks markdown={step.markdown} onChange={(markdown) => onChange({ ...step, markdown })} scope={scope} theme={props.theme} autoFocus={props.fresh} />
          </Suspense>
        </div>
      );
    case "add_page":
    case "edit_pages":
      return <ValuesBody {...props} step={step} scope={scope} />;
    case "notify":
    case "ask_ai":
      return (
        <div className="kv-step-body">
          <Labeled label="Message">
            <TokenField lines value={step.message} onChange={(message) => onChange({ ...step, message })} scope={scope} label="Message" placeholder={step.do === "notify" ? "What to tell them" : "Ask Kestra AI for something"} />
          </Labeled>
        </div>
      );
    case "confirm":
      return (
        <div className="kv-step-body">
          <Labeled label="Confirmation message">
            <TokenField value={step.message} onChange={(message) => onChange({ ...step, message })} scope={scope} label="Confirmation message" placeholder="Are you sure you want to continue?" />
          </Labeled>
          <div className="kv-step-pair">
            <Labeled label="Continue button text">
              <Words value={step.yes} fallback="Continue" label="Continue button text" onChange={(yes) => onChange({ ...step, yes })} />
            </Labeled>
            <Labeled label="Cancel button text">
              <Words value={step.no} fallback="Cancel" label="Cancel button text" onChange={(no) => onChange({ ...step, no })} />
            </Labeled>
          </div>
        </div>
      );
    case "open":
    case "page_icon":
    case "archive_pages":
      return null;
    case "webhook":
      return <WebhookBody step={step} onChange={onChange} who={scope.who} />;
    case "variables":
      return <VariablesBody {...props} step={step} />;
  }
}

function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="kv-step-labeled">
      <span className="kv-step-label">{label}</span>
      {children}
    </div>
  );
}

/** A short text that goes back to what it was when it's left empty. */
function Words(props: { value: string; fallback: string; label: string; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState(props.value);
  return (
    <input
      className="kv-step-input"
      aria-label={props.label}
      value={draft}
      placeholder={props.fallback}
      onChange={(e) => {
        setDraft(e.target.value);
        props.onChange(e.target.value.trim() || props.fallback);
      }}
      onBlur={() => !draft.trim() && setDraft(props.fallback)}
    />
  );
}

function ValuesBody(props: CardProps & { step: ValuesStep; scope: Scope }) {
  const { step, scope, onChange } = props;
  const schema = useSchema(step.database);
  const own = useSchema(scope.database);
  const edit = step.do === "edit_pages";
  // A formula reads the page it edits; for a new page, the one the button is on.
  const formulas = useFormulaScope(edit ? schema : scope.database ? own : null, edit ? undefined : scope.pageId, scope.vars);
  if (!step.database) return null;
  if (schema === undefined) return <div className="kv-step-body kv-step-note">Loading…</div>;
  if (schema === null) return <div className="kv-step-body kv-step-note">This database was deleted, or you don't have access to it.</div>;
  const all = settable(schema);
  const byId = new Map(all.map((p) => [p.id, p]));
  const set = (values: Record<string, ActionValue>) => onChange({ ...step, values });
  const shown = Object.keys(step.values).flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  const left = all.filter((p) => !(p.id in step.values));
  return (
    <div className="kv-step-body">
      {shown.map((p) => (
        <div key={p.id} className="kv-step-row">
          <span className="kv-step-prop" title={p.name}>
            <PropertyIcon type={p.type} size={15} /> <span>{p.name}</span>
          </span>
          <ValueField edit={edit} prop={p} databaseId={schema.id} value={step.values[p.id]!} onChange={(v) => set({ ...step.values, [p.id]: v })} scope={scope} formulas={formulas} />
          {(edit || p.id !== TITLE_KEY) && (
            <button
              type="button"
              className="kv-step-x"
              title="Remove"
              aria-label={`Remove ${p.name}`}
              onClick={() => set(Object.fromEntries(Object.entries(step.values).filter(([id]) => id !== p.id)))}
            >
              <X size={14} />
            </button>
          )}
        </div>
      ))}
      {left.length > 0 && (
        <Pick
          className="kv-step-more"
          title="Edit property"
          label={
            <>
              <Plus size={14} strokeWidth={1.8} /> {shown.length || !edit ? "Edit property" : "Edit a property"}
            </>
          }
        >
          {(close) => (
            <PropertyPicker
              properties={left}
              onPick={(p: Property) => {
                close();
                set({ ...step.values, [p.id]: startValue(p) });
              }}
            />
          )}
        </Pick>
      )}
    </div>
  );
}

function WebhookBody({ step, onChange, who }: { step: StepOf<"webhook">; onChange: (s: Step) => void; who?: Scope["who"] }) {
  const [headers, setHeaders] = useState(() => Object.entries(step.headers ?? {}));
  const put = (next: [string, string][]) => {
    setHeaders(next);
    const kept = next.filter(([k]) => k.trim());
    const { headers: _, ...rest } = step;
    onChange(kept.length ? { ...rest, headers: Object.fromEntries(kept) } : rest);
  };
  return (
    <div className="kv-step-body">
      <Labeled label="URL">
        <input className="kv-step-input" type="url" aria-label="Webhook URL" placeholder="https://" value={step.url} onChange={(e) => onChange({ ...step, url: e.target.value })} />
      </Labeled>
      {headers.map(([k, v], i) => (
        <div key={i} className="kv-step-row">
          <input className="kv-step-input" aria-label="Header" placeholder="Header" value={k} onChange={(e) => put(headers.map((h, j) => (j === i ? [e.target.value, h[1]] : h)))} />
          <input className="kv-step-input" aria-label="Header's value" placeholder="Value" value={v} onChange={(e) => put(headers.map((h, j) => (j === i ? [h[0], e.target.value] : h)))} />
          <button type="button" className="kv-step-x" title="Remove" aria-label="Remove header" onClick={() => put(headers.filter((_, j) => j !== i))}>
            <X size={14} />
          </button>
        </div>
      ))}
      <button type="button" className="kv-pick kv-step-more" onClick={() => put([...headers, ["", ""]])}>
        <span className="kv-pick-label">
          <Plus size={14} strokeWidth={1.8} /> Add a header
        </span>
      </button>
      <div className="kv-step-note">
        <ArrowDownToLine size={13} strokeWidth={1.8} /> {who === "none" ? "Sends your variables there as JSON." : "Sends this page, its properties and your variables there as JSON."} Anyone who can edit this {who === "click" || !who ? "page" : "database"} can read the headers.
      </div>
    </div>
  );
}

function VariablesBody(props: CardProps & { step: StepOf<"variables"> }) {
  const { step, onChange, scopeAt } = props;
  const from = scopeAt();
  const own = useSchema(from.database);
  // Each can use the ones above it.
  const names = step.variables.map((v) => v.name);
  const put = (variables: StepOf<"variables">["variables"]) => onChange({ ...step, variables });
  const fresh = () => {
    const taken = new Set([...from.vars, ...names]);
    let n = names.length + 1;
    while (taken.has(`Variable ${n}`)) n++;
    return `Variable ${n}`;
  };
  return (
    <div className="kv-step-body">
      {step.variables.map((v, i) => (
        <VariableRow
          key={i}
          name={v.name}
          value={v.value}
          own={own}
          vars={[...from.vars, ...names.slice(0, i)].filter(Boolean).join("\n")}
          scope={from}
          onRename={(name) => {
            const next = name.trim();
            if (!next || next === v.name || names.includes(next) || from.vars.includes(next)) return false;
            props.onRename(v.name, next);
            return true;
          }}
          onChange={(value) => put(step.variables.map((x, j) => (j === i ? { ...x, value } : x)))}
          onRemove={step.variables.length > 1 ? () => put(step.variables.filter((_, j) => j !== i)) : undefined}
        />
      ))}
      <button type="button" className="kv-pick kv-step-more" onClick={() => put([...step.variables, { name: fresh(), value: "" }])}>
        <span className="kv-pick-label">
          <Plus size={14} strokeWidth={1.8} /> Define another variable
        </span>
      </button>
    </div>
  );
}

const VARIABLE = { id: "variable", type: "text", options: [], position: 0 } as unknown as Property;

function VariableRow(props: { name: string; value: ActionValue; own: ReturnType<typeof useSchema>; vars: string; scope: Scope; onRename: (name: string) => boolean; onChange: (v: ActionValue) => void; onRemove?: () => void }) {
  const [name, setName] = useState(props.name);
  const { vars, scope } = props;
  const key = JSON.stringify({ ...scope, vars: vars.split("\n").filter(Boolean) });
  const at = useMemo(() => JSON.parse(key) as Scope, [key]);
  const formulas = useFormulaScope(scope.database ? props.own : null, scope.pageId, at.vars);
  return (
    <div className="kv-step-row">
      <span className="kv-step-prop is-named">
        <Variable size={15} strokeWidth={1.7} />
        <input
          aria-label="Variable name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => !props.onRename(name) && setName(props.name)}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && e.currentTarget.blur()}
        />
      </span>
      <ValueField prop={{ ...VARIABLE, name: props.name }} databaseId="" value={props.value} onChange={props.onChange} scope={at} formulas={formulas} />
      {props.onRemove && (
        <button type="button" className="kv-step-x" title="Remove" aria-label={`Remove ${props.name}`} onClick={props.onRemove}>
          <X size={14} />
        </button>
      )}
    </div>
  );
}
