import { useEffect, useMemo, useRef, useState } from "react";
import { api, type Database, type Property, type PropertyType } from "../api";
import {
  ROLLUP_LABELS,
  cleanPrefix,
  formatId,
  formulaConfig,
  idPrefix,
  relationConfig,
  rollupConfig,
  rollupFunctionsFor,
  type RollupConfig,
  type RollupFunction,
} from "../../shared/dbschema.ts";
import { FORMULA_FUNCTIONS, previewFormula, type FormulaContext } from "../../shared/dbformula.ts";
import { PROPERTY_TYPES, PropertyIcon } from "./cells";
import { canRollUp, type LinkContext } from "./relation";
import type { Row } from "./query";
import type { DatabaseHandle } from "./useDatabase";
import { openButtonSetup } from "./buttonSetup";

// ── Relation and rollup settings ─────────────────────────────────────────────
// A relation needs a target database and a rollup needs a relation, a property
// of its rows and a calculation, so these two types are made through a small
// form rather than straight from the type menu. The same fields edit them later.

const databaseTitle = (links: LinkContext, id: string) => links.database(id)?.title || "Untitled";

/** A database's properties, loaded when a rollup needs to offer them. */
function useTargetProperties(databaseId: string | undefined): Property[] | null {
  const [loaded, setLoaded] = useState<{ id: string; properties: Property[] } | null>(null);
  useEffect(() => {
    if (!databaseId) return;
    let live = true;
    api
      .get<{ database: Database }>(`/api/databases/${databaseId}`)
      .then((res) => live && setLoaded({ id: databaseId, properties: res.database.properties }))
      .catch(() => live && setLoaded({ id: databaseId, properties: [] }));
    return () => {
      live = false;
    };
  }, [databaseId]);
  return loaded && loaded.id === databaseId ? loaded.properties : null;
}

interface RollupDraft {
  relationPropertyId: string;
  targetPropertyId: string;
  function: RollupFunction | "";
}

const isComplete = (d: RollupDraft): d is RollupConfig => !!(d.relationPropertyId && d.targetPropertyId && d.function);

function RollupFields(props: {
  relations: Property[];
  links: LinkContext;
  value: RollupDraft;
  onChange: (draft: RollupDraft) => void;
}) {
  const { relations, links, value } = props;
  const relation = relations.find((r) => r.id === value.relationPropertyId);
  const targetDb = relation && relationConfig(relation)?.databaseId;
  const targetProps = useTargetProperties(targetDb);
  const target = value.targetPropertyId === "title" ? "title" : targetProps?.find((p) => p.id === value.targetPropertyId)?.type;
  const functions = target ? rollupFunctionsFor(target as PropertyType | "title") : [];
  return (
    <div className="db-config">
      <label className="db-config-field">
        <span>Relation</span>
        <select
          className="db-select"
          value={value.relationPropertyId}
          onChange={(e) => props.onChange({ relationPropertyId: e.target.value, targetPropertyId: "", function: "" })}
        >
          <option value="">Choose…</option>
          {relations.map((r) => {
            const db = relationConfig(r)?.databaseId;
            return (
              <option key={r.id} value={r.id}>
                {r.name}
                {db ? ` (${databaseTitle(links, db)})` : ""}
              </option>
            );
          })}
        </select>
      </label>
      {relation && (
        <label className="db-config-field">
          <span>Property</span>
          <select
            className="db-select"
            value={value.targetPropertyId}
            onChange={(e) => props.onChange({ ...value, targetPropertyId: e.target.value, function: "" })}
          >
            <option value="">Choose…</option>
            <option value="title">Name</option>
            {(targetProps ?? []).filter((p) => canRollUp(p.type)).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {target && (
        <label className="db-config-field">
          <span>Calculate</span>
          <select
            className="db-select"
            value={value.function}
            onChange={(e) => props.onChange({ ...value, function: e.target.value as RollupFunction })}
          >
            <option value="">Choose…</option>
            {functions.map((fn) => (
              <option key={fn} value={fn}>
                {ROLLUP_LABELS[fn]}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

/** The "Add a property" menu: plain types are created at once; relation and rollup open their form. */
export function AddPropertyMenu(props: {
  handle: DatabaseHandle;
  links: LinkContext;
  properties: Property[];
  onClose: () => void;
}) {
  const { handle, links, properties } = props;
  const [step, setStep] = useState<"relation" | "rollup" | "formula" | null>(null);
  const [named, setNamed] = useState("");
  const [target, setTarget] = useState("");
  const [twoWay, setTwoWay] = useState(true);
  const [draft, setDraft] = useState<RollupDraft>({ relationPropertyId: "", targetPropertyId: "", function: "" });
  const relations = properties.filter((p) => p.type === "relation");
  const create = async (type: PropertyType, name: string, config?: unknown) => {
    props.onClose();
    const databaseId = handle.data?.id;
    const added = await handle.addProperty(type, named.trim() || name, config);
    // A button does nothing until it's told what to do.
    if (added?.type === "button" && databaseId) openButtonSetup({ databaseId, prop: added });
  };
  const choose = (type: PropertyType, label: string) => {
    if (type === "relation" || type === "rollup" || type === "formula") setStep(type);
    else void create(type, type === "files" ? "Files" : label);
  };

  if (step === "relation")
    return (
      <div className="db-config-form">
        <div className="db-picker-hint">Relate to a database</div>
        <div className="db-config">
          <select className="db-select" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">Choose a database…</option>
            {links.databases().map((d) => (
              <option key={d.id} value={d.id}>
                {d.title || "Untitled"}
              </option>
            ))}
          </select>
          <label className="db-config-check">
            <input type="checkbox" checked={twoWay} onChange={(e) => setTwoWay(e.target.checked)} />
            Show a matching property on {target ? databaseTitle(links, target) : "that database"}
          </label>
          <button
            className="btn btn-primary"
            disabled={!target}
            onClick={() => void create("relation", target ? databaseTitle(links, target) : "Relation", { databaseId: target, twoWay })}
          >
            Add relation
          </button>
        </div>
      </div>
    );

  if (step === "formula")
    return (
      <div className="db-config-form">
        <div className="db-picker-hint">Formula</div>
        <FormulaEditor sample={handle.rows[0]} context={handle.formulaContext} properties={properties} initial="" submitLabel="Add formula" onSubmit={(expression) => void create("formula", "Formula", { expression })} />
      </div>
    );

  if (step === "rollup")
    return (
      <div className="db-config-form">
        <div className="db-picker-hint">Roll up a relation</div>
        {relations.length ? (
          <>
            <RollupFields relations={relations} links={links} value={draft} onChange={setDraft} />
            <div className="db-config">
              <button
                className="btn btn-primary"
                disabled={!isComplete(draft)}
                onClick={() => void create("rollup", ROLLUP_LABELS[draft.function as RollupFunction], draft)}
              >
                Add rollup
              </button>
            </div>
          </>
        ) : (
          <div className="db-picker-hint">A rollup reads a relation. Add a relation property first.</div>
        )}
      </div>
    );

  const hasId = properties.some((p) => p.type === "unique_id");
  return (
    <div className="db-add-prop">
      <input
        className="db-menu-input"
        autoFocus={matchMedia("(pointer: fine)").matches}
        aria-label="Property name"
        placeholder="Type property name…"
        maxLength={200}
        value={named}
        onChange={(e) => setNamed(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing || !named.trim()) return;
          e.preventDefault();
          choose("text", "Text");
        }}
      />
      <div className="db-picker-hint">Type</div>
      <div className="db-type-grid">
        {PROPERTY_TYPES.filter((t) => t.type !== "unique_id" || !hasId).map((t) => (
          <button key={t.type} className="menu-item" onClick={() => choose(t.type, t.label)}>
            <PropertyIcon type={t.type} size={15} /> {t.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** In an ID's menu: what goes before the number. It saves when you leave the field, as only one database can have a prefix. */
export function IdSettings({ databaseId, prop }: { databaseId: string; prop: Property }) {
  const current = idPrefix(prop);
  const [draft, setDraft] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const prefix = cleanPrefix(draft);
  const save = async () => {
    if (prefix === null) return setError("2 to 10 letters, digits or hyphens, starting with a letter.");
    if (prefix === current) return;
    try {
      await api.patch(`/api/databases/${databaseId}/properties/${prop.id}`, { config: { prefix } });
      setDraft(prefix);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <div className="db-config">
      <label className="db-config-field">
        <span>Prefix</span>
        <input
          className="db-menu-input db-id-prefix"
          value={draft}
          maxLength={10}
          placeholder="None"
          autoCapitalize="characters"
          spellCheck={false}
          aria-invalid={!!error}
          onChange={(e) => {
            setError(null);
            setDraft(e.target.value.toUpperCase());
          }}
          onBlur={() => void save()}
          onKeyDown={(e) => e.key === "Enter" && void save()}
        />
      </label>
      {error ? (
        <div className="db-file-error" role="alert">
          {error}
        </div>
      ) : (
        <div className="db-config-note">
          {[1, 2, 3].map((n) => formatId(n, prefix ?? "")).join(", ")}, …
        </div>
      )}
    </div>
  );
}

/** In a relation property's menu: where it points, and whether the other database shows the links too. */
export function RelationSettings(props: { prop: Property; links: LinkContext; onTwoWay: (on: boolean) => void }) {
  const cfg = relationConfig(props.prop);
  if (!cfg) return null;
  const target = props.links.database(cfg.databaseId);
  return (
    <div className="db-config">
      <div className="db-picker-hint">Relation</div>
      <div className="db-config-note">{target ? `Linked to ${target.title || "Untitled"}` : "Its database isn't available (it may be in the Trash)"}</div>
      {target && (
        <label className="db-config-check">
          <input type="checkbox" checked={!!cfg.syncedPropertyId} onChange={(e) => props.onTwoWay(e.target.checked)} />
          Show a matching property on {target.title || "Untitled"}
        </label>
      )}
    </div>
  );
}

/** In a rollup property's menu: change what it reads and how it calculates. */
export function RollupSettings(props: {
  prop: Property;
  properties: Property[];
  links: LinkContext;
  onChange: (config: RollupConfig) => void;
}) {
  const cfg = rollupConfig(props.prop);
  const [draft, setDraft] = useState<RollupDraft>(cfg ?? { relationPropertyId: "", targetPropertyId: "", function: "" });
  return (
    <>
      <div className="db-picker-hint">Rollup</div>
      <RollupFields
        relations={props.properties.filter((p) => p.type === "relation")}
        links={props.links}
        value={draft}
        onChange={(next) => {
          setDraft(next);
          if (isComplete(next)) props.onChange(next);
        }}
      />
    </>
  );
}

// ── Formulas ─────────────────────────────────────────────────────────────────
// formula editor: type an expression, see what it gives for a row as
// you type (or why it can't run), and pick properties and functions to insert.

const FORMULA_EXAMPLES = ['prop("Points") * 2', 'if(prop("Done"), "✅", "")', 'dateBetween(prop("Due"), now(), "days")'];

/** The expression editor, for a new formula and for an existing one's menu. */
export function FormulaEditor(props: {
  /** The row its result is shown for, and what formulas read names as. */
  sample: Row | undefined;
  context: FormulaContext;
  properties: Property[];
  /** The formula being edited (absent while adding one). */
  prop?: Property;
  initial: string;
  submitLabel: string;
  onSubmit: (expression: string) => void;
}) {
  const { sample, context, properties, prop } = props;
  const [draft, setDraft] = useState(props.initial);
  const [caret, setCaret] = useState(props.initial.length);
  const area = useRef<HTMLTextAreaElement>(null);
  const result = useMemo(
    () => previewFormula(draft, properties, sample, context, prop),
    [draft, properties, sample, context, prop],
  );
  // The word being typed, to narrow the function list ("date" → dateAdd, dateBetween…).
  const word = /[A-Za-z_]\w*$/.exec(draft.slice(0, caret))?.[0] ?? "";
  const functions = FORMULA_FUNCTIONS.filter((f) => !word || f.name.toLowerCase().startsWith(word.toLowerCase()));
  const titleName = context.titleName ?? "Name";
  const readable = [titleName, ...properties.filter((p) => p.id !== prop?.id).map((p) => p.name)];

  /** Put text at the caret (replacing the word being typed, for a function). */
  const insert = (text: string, replaceWord = false) => {
    const start = replaceWord ? caret - word.length : caret;
    const next = draft.slice(0, start) + text + draft.slice(caret);
    setDraft(next);
    const at = start + text.length;
    setCaret(at);
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(at, at);
    });
  };
  const track = () => setCaret(area.current?.selectionStart ?? draft.length);
  const shown = (v: string | number | boolean | undefined) =>
    v === undefined ? "empty" : v === true ? "✓ checked" : typeof v === "number" ? v.toLocaleString(undefined, { maximumFractionDigits: 10 }) : String(v);

  return (
    <div className="db-config db-formula">
      <textarea
        ref={area}
        className="db-formula-input"
        autoFocus
        spellCheck={false}
        rows={3}
        aria-label="Formula"
        placeholder={FORMULA_EXAMPLES.join("\n")}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setCaret(e.target.selectionStart);
        }}
        onSelect={track}
        onKeyUp={track}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !result.error) {
            e.preventDefault();
            props.onSubmit(draft);
          }
        }}
      />
      {result.error ? (
        <div className="db-formula-error" role="alert">
          {result.error}
          {result.at !== undefined && draft.trim() ? ` (at character ${result.at + 1})` : ""}
        </div>
      ) : (
        draft.trim() && (
          <div className="db-formula-preview">
            {sample ? (
              <>
                <span className="db-formula-row">{sample.title || "Untitled"}</span> = <strong>{shown(result.value)}</strong>
              </>
            ) : (
              "No rows to preview yet"
            )}
            <span className="db-formula-type">{result.resultType}</span>
          </div>
        )
      )}
      <button className="btn btn-primary" disabled={!!result.error} onClick={() => props.onSubmit(draft)}>
        {props.submitLabel}
      </button>
      <div className="db-picker-hint">Properties</div>
      <div className="db-formula-props">
        {readable.map((name) => (
          <button key={name} className="db-formula-chip" onClick={() => insert(`prop(${JSON.stringify(name)})`)}>
            {name}
          </button>
        ))}
      </div>
      <div className="db-picker-hint">Functions{word ? ` starting with “${word}”` : ""}</div>
      <div className="db-formula-functions">
        {functions.map((f) => (
          <button key={f.name} className="db-formula-fn" title={f.hint} onClick={() => insert(`${f.name}(`, !!word)}>
            <code>{f.name}</code>
            <span>{f.hint.replace(/^[^:]*:\s*/, "")}</span>
          </button>
        ))}
        {!functions.length && <div className="db-config-note">No function starts with “{word}”</div>}
      </div>
    </div>
  );
}

/** In a formula property's menu: edit its expression. */
export function FormulaSettings(props: { prop: Property; properties: Property[]; handle: DatabaseHandle; onChange: (config: { expression: string }) => void }) {
  const cfg = formulaConfig(props.prop);
  return (
    <>
      <div className="db-picker-hint">Formula</div>
      {cfg?.error && <div className="db-formula-error db-formula-stored">This formula can’t run: {cfg.error}</div>}
      <FormulaEditor
        sample={props.handle.rows[0]}
        context={props.handle.formulaContext}
        properties={props.properties}
        prop={props.prop}
        initial={cfg?.expression ?? ""}
        submitLabel="Save"
        onSubmit={(expression) => props.onChange({ expression })}
      />
    </>
  );
}
