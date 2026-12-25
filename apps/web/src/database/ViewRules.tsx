import { useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Check, ChevronDown, ListFilter, ListTree, Plus, Search, Trash2, X } from "lucide-react";
import type { Property, User, ViewConfig, ViewFilter } from "../api";
import { Person, Popover, PropertyIcon, Tag, anchorOf, formatDate, optionColor, type Anchor } from "./cells";
import { DATE_RANGES, RELATIVE_DATES, effectiveType, groupRules, orderedOptions } from "../../shared/dbquery.ts";
import { isChoice, isDateLike, relationConfig } from "../../shared/dbschema.ts";
import { filterOps } from "./query";
import type { LinkContext } from "./relation";
import { AdvancedFilterEditor } from "./AdvancedFilter";

// ── Sorts and filters, the way ────────────────────────────────────────
// Under the view's toolbar sits a bar of its rules: one chip for the sorts and
// one per filter, each opening its own little editor, then "+ Filter". Adding
// a rule starts from a searchable list of properties. A filter on a choice,
// person or relation can pick several values ("is any of"), a date can compare
// with a day relative to today or a range ("is within the past week"), and a
// view can keep rows matching all of its filters or any one.

/** A searchable list of properties to sort, filter or calculate by. A button holds nothing, so it isn't one. */
export function PropertyPicker(props: { properties: Property[]; onPick: (p: Property) => void; placeholder?: string }) {
  const [q, setQ] = useState("");
  const hits = props.properties.filter((p) => p.type !== "button" && p.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="db-prop-picker">
      <label className="db-picker-search">
        <Search size={14} />
        <input
          autoFocus
          placeholder={props.placeholder ?? "Search properties…"}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && hits[0] && props.onPick(hits[0])}
        />
      </label>
      {hits.map((p) => (
        <button key={p.id} className="menu-item" onClick={() => props.onPick(p)}>
          <PropertyIcon type={p.type} size={15} /> <span className="db-props-name">{p.name}</span>
        </button>
      ))}
      {!hits.length && <div className="db-picker-hint">No properties match.</div>}
    </div>
  );
}

// ── Sorts ────────────────────────────────────────────────────────────────────

export function SortMenu(props: { sorts: ViewConfig["sorts"]; all: Property[]; onChange: (sorts: ViewConfig["sorts"]) => void }) {
  const { sorts, all } = props;
  const [picking, setPicking] = useState<{ index: number | null; anchor: Anchor } | null>(null);
  const set = (i: number, patch: Partial<ViewConfig["sorts"][number]>) => props.onChange(sorts.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const used = new Set(sorts.map((s) => s.propertyId));
  const move = (i: number, by: number) => {
    const next = [...sorts];
    const [s] = next.splice(i, 1);
    next.splice(i + by, 0, s!);
    props.onChange(next);
  };
  if (!sorts.length && !picking)
    return (
      <PropertyPicker
        placeholder="Sort by…"
        properties={all}
        onPick={(p) => props.onChange([{ propertyId: p.id, direction: "asc" }])}
      />
    );
  return (
    <div className="db-rules">
      {sorts.map((s, i) => {
        const prop = all.find((p) => p.id === s.propertyId);
        return (
          <div key={`${s.propertyId}-${i}`} className="db-rule">
            {sorts.length > 1 && (
              <span className="db-rule-order">
                <button className="icon-btn" title="Sort by this earlier" disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowUp size={12} />
                </button>
                <button className="icon-btn" title="Sort by this later" disabled={i === sorts.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDown size={12} />
                </button>
              </span>
            )}
            <button className="db-rule-prop" onClick={(e) => setPicking({ index: i, anchor: anchorOf(e.currentTarget) })}>
              {prop && <PropertyIcon type={prop.type} />}
              <span className="db-props-name">{prop?.name ?? "Deleted property"}</span>
              <ChevronDown size={13} />
            </button>
            <select
              className="db-select db-rule-dir"
              aria-label="Direction"
              value={s.direction}
              onChange={(e) => set(i, { direction: e.target.value as "asc" | "desc" })}
            >
              <option value="asc">Ascending</option>
              <option value="desc">Descending</option>
            </select>
            <button className="icon-btn" title="Remove sort" onClick={() => props.onChange(sorts.filter((_, j) => j !== i))}>
              <X size={14} />
            </button>
          </div>
        );
      })}
      <div className="menu-sep" />
      {all.some((p) => !used.has(p.id)) && (
        <button className="menu-item" onClick={(e) => setPicking({ index: null, anchor: anchorOf(e.currentTarget) })}>
          <Plus size={15} /> Add sort
        </button>
      )}
      <button className="menu-item danger" onClick={() => props.onChange([])}>
        <Trash2 size={15} /> Delete {sorts.length === 1 ? "sort" : "sorts"}
      </button>
      {picking && (
        <Popover anchor={picking.anchor} onClose={() => setPicking(null)} width={260}>
          <PropertyPicker
            placeholder="Sort by…"
            properties={all.filter((p) => !used.has(p.id) || (picking.index !== null && sorts[picking.index]?.propertyId === p.id))}
            onPick={(p) => {
              if (picking.index === null) props.onChange([...sorts, { propertyId: p.id, direction: "asc" }]);
              else set(picking.index, { propertyId: p.id });
              setPicking(null);
            }}
          />
        </Popover>
      )}
    </div>
  );
}

/** What the sort chip says: the one property and its direction, or how many. */
export function sortLabel(sorts: ViewConfig["sorts"], all: Property[]): string {
  if (sorts.length !== 1) return `${sorts.length} sorts`;
  return all.find((p) => p.id === sorts[0]!.propertyId)?.name ?? "Sort";
}

// ── Filters ──────────────────────────────────────────────────────────────────

/** A new filter on a property: its first operator, no value yet (so it hides nothing). */
export const newFilter = (p: Property): ViewFilter => ({ propertyId: p.id, op: filterOps(p.type, p.config)[0]!.op, value: null });

const valueList = (v: ViewFilter["value"]): string[] =>
  v === null || v === undefined || v === "" ? [] : Array.isArray(v) ? v.map(String) : [String(v)];

/** A filter chip's text: "Status: Done, Doing", "Name: contains kv", "Due: is within the past week". */
export function filterLabel(f: ViewFilter, prop: Property, ctx: { members: User[]; links: LinkContext }): { name: string; detail: string; set: boolean } {
  const ops = filterOps(prop.type, prop.config);
  const op = ops.find((o) => o.op === f.op) ?? ops[0]!;
  if (!op.needsValue) return { name: prop.name, detail: op.label, set: true };
  const said = valueWords(f, prop, ctx);
  if (!said) return { name: prop.name, detail: "", set: false };
  // The first operator is the default one, so the chip leaves it out ("Status: Done", not "Status: is Done").
  const prefix = op.op === ops[0]!.op && !isDateLike(effectiveType(prop)) ? "" : `${op.label} `;
  return { name: prop.name, detail: `${prefix}${said}`, set: true };
}

/** What a rule compares with, in words: "Done, Doing", "Ana", "today". Empty while it has nothing. */
export function valueWords(f: Pick<ViewFilter, "value">, prop: Property, ctx: { members: User[]; links: LinkContext }): string {
  const named = valueList(f.value).map((v) => {
    if (isChoice(prop.type)) return prop.options.find((o) => o.id === v)?.name ?? "Deleted option";
    if (effectiveType(prop) === "person") return ctx.members.find((m) => m.id === v)?.name ?? "Former member";
    if (prop.type === "relation") return ctx.links.row(v)?.title || "Untitled";
    if (isDateLike(effectiveType(prop)))
      return (
        [...RELATIVE_DATES, ...DATE_RANGES].find((d) => d.id === v)?.label.toLowerCase() ?? formatDate(v)
      );
    return v;
  });
  return named.join(", ");
}

/** The editor one filter chip opens: the operator, the value, and a way to delete it. */
export function FilterEditor(props: {
  filter: ViewFilter;
  prop: Property;
  all: Property[];
  members: User[];
  links: LinkContext;
  onChange: (f: ViewFilter) => void;
  onDelete: () => void;
  /** Move this rule into the view's advanced filter. */
  onAdvanced?: () => void;
}) {
  const { filter, prop } = props;
  const [picking, setPicking] = useState<Anchor | null>(null);
  const ops = filterOps(prop.type, prop.config);
  const op = ops.find((o) => o.op === filter.op) ?? ops[0]!;
  return (
    <div className="db-filter-editor">
      <div className="db-filter-head">
        <button className="db-rule-prop" title="Filter by another property" onClick={(e) => setPicking(anchorOf(e.currentTarget))}>
          <PropertyIcon type={prop.type} />
          <span className="db-props-name">{prop.name}</span>
          <ChevronDown size={13} />
        </button>
        <select
          className="db-select db-filter-op"
          aria-label="Condition"
          value={op.op}
          onChange={(e) => {
            const next = e.target.value;
            // "is within" takes a range, the other date conditions a day: a value from one doesn't fit the other.
            const reset = isDateLike(effectiveType(prop)) && (next === "within") !== (op.op === "within");
            props.onChange({ ...filter, op: next, value: reset ? null : filter.value });
          }}
        >
          {ops.map((o) => (
            <option key={o.op} value={o.op}>
              {o.label}
            </option>
          ))}
        </select>
        <button className="icon-btn" title="Delete" onClick={props.onDelete}>
          <Trash2 size={14} />
        </button>
      </div>
      {op.needsValue && (
        <FilterValue
          prop={prop}
          op={op.op}
          value={filter.value}
          members={props.members}
          links={props.links}
          onChange={(value) => props.onChange({ ...filter, value })}
        />
      )}
      {props.onAdvanced && (
        <>
          <div className="menu-sep" />
          <button className="menu-item" onClick={props.onAdvanced}>
            <ListTree size={15} /> Add to advanced filter
          </button>
        </>
      )}
      {picking && (
        <Popover anchor={picking} onClose={() => setPicking(null)} width={260}>
          <PropertyPicker
            properties={props.all}
            onPick={(p) => {
              setPicking(null);
              if (p.id !== prop.id) props.onChange(newFilter(p));
            }}
          />
        </Popover>
      )}
    </div>
  );
}

export function FilterValue(props: {
  prop: Property;
  op: string;
  value: ViewFilter["value"];
  members: User[];
  links: LinkContext;
  onChange: (v: ViewFilter["value"]) => void;
}) {
  const { prop } = props;
  const type = effectiveType(prop); // a rollup filters like what it produces
  const [q, setQ] = useState("");

  if (isChoice(prop.type) || type === "person" || prop.type === "relation") {
    const target = relationConfig(prop)?.databaseId;
    const query = q.trim().toLowerCase();
    const picked = valueList(props.value);
    // Several values match any of them; one stays a plain value, as agents and older builds write it.
    const toggle = (id: string) => {
      const next = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
      props.onChange(next.length === 0 ? null : next.length === 1 ? next[0]! : next);
    };
    const choices =
      type === "person"
        ? props.members.filter((m) => m.name.toLowerCase().includes(query)).map((m) => ({ id: m.id, node: <Person user={m} /> }))
        : prop.type === "relation"
          ? target
            ? props.links.candidates(target, q).map((r) => ({ id: r.id, node: <span>{r.title || "Untitled"}</span> }))
            : []
          : orderedOptions(prop)
              .filter((o) => o.name.toLowerCase().includes(query))
              .map((o) => ({ id: o.id, node: <Tag name={o.name} color={optionColor(o, prop.type)} dot={prop.type === "status"} /> }));
    return (
      <div className="db-filter-choices">
        <label className="db-picker-search">
          <Search size={14} />
          <input placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        {choices.map((c) => {
          const on = picked.includes(c.id);
          return (
            <button key={c.id} className="menu-item" role="menuitemcheckbox" aria-checked={on} onClick={() => toggle(c.id)}>
              <span className={`db-check${on ? " is-on" : ""}`}>{on && <Check size={11} strokeWidth={3} />}</span>
              {c.node}
            </button>
          );
        })}
        {!choices.length && <div className="db-picker-hint">Nothing to choose.</div>}
      </div>
    );
  }

  const v = props.value === null || props.value === undefined ? "" : String(props.value);
  if (isDateLike(type)) {
    if (props.op === "within")
      return (
        <select className="db-select db-filter-value" aria-label="Range" value={v} onChange={(e) => props.onChange(e.target.value || null)}>
          <option value="">Choose a range…</option>
          {DATE_RANGES.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </select>
      );
    const relative = RELATIVE_DATES.some((d) => d.id === v);
    return (
      <div className="db-filter-date">
        <select
          className="db-select"
          aria-label="Day"
          value={relative ? v : "exact"}
          onChange={(e) => props.onChange(e.target.value === "exact" ? null : e.target.value)}
        >
          {RELATIVE_DATES.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
          <option value="exact">Exact date</option>
        </select>
        {!relative && (
          <input
            className="db-select"
            type="date"
            aria-label="Date"
            value={v.slice(0, 10)}
            onChange={(e) => props.onChange(e.target.value || null)}
          />
        )}
      </div>
    );
  }
  return (
    <input
      className="db-select db-filter-value"
      autoFocus
      type={type === "number" ? "number" : "text"}
      inputMode={type === "number" ? "decimal" : undefined}
      placeholder="Type a value…"
      value={v}
      onChange={(e) => props.onChange(e.target.value === "" ? null : type === "number" ? Number(e.target.value) : e.target.value)}
    />
  );
}

/** Which rule menu is open: the sorts, the property list for a new filter, or one filter's editor. */
export type RuleMenu = { kind: "sort" | "add" | "filter" | "advanced"; index?: number; anchor: Anchor } | null;

/**
 * The bar of a view's rules under its toolbar: the sorts chip, a chip per
 * filter, "match all / any" once there are two, and "+ Filter". It also holds
 * the rule menus, which the toolbar's Sort and Filter buttons open too.
 */
export function RulesBar(props: {
  config: ViewConfig;
  all: Property[];
  members: User[];
  links: LinkContext;
  /** Show the chips (the toolbar's Filter button folds them away). */
  shown: boolean;
  open: RuleMenu;
  setOpen: (m: RuleMenu) => void;
  onChange: (patch: Partial<ViewConfig>) => void;
}) {
  const { config, all, open, setOpen } = props;
  const filters = config.filters;
  const setFilters = (next: ViewFilter[]) => props.onChange({ filters: next });
  const mode = config.filterMode ?? "and";
  const advanced = config.advancedFilter ?? null;
  const rules = groupRules(advanced).length;
  const chips = props.shown && (filters.length > 0 || !!advanced || config.sorts.length > 0);
  return (
    <>
      {chips && (
        <div className="db-chips">
      {config.sorts.length > 0 && (
        <button className="db-chip is-set" onClick={(e) => setOpen({ kind: "sort", anchor: anchorOf(e.currentTarget) })}>
          {config.sorts.length === 1 ? (
            config.sorts[0]!.direction === "asc" ? <ArrowUp size={13} /> : <ArrowDown size={13} />
          ) : (
            <ArrowUpDown size={13} />
          )}
          {sortLabel(config.sorts, all)}
          <ChevronDown size={12} />
        </button>
      )}
      {config.sorts.length > 0 && (filters.length > 0 || advanced) && <span className="db-chips-sep" />}
      {advanced && (
        <button className="db-chip is-set" onClick={(e) => setOpen({ kind: "advanced", anchor: anchorOf(e.currentTarget) })}>
          <ListFilter size={13} /> {rules} {rules === 1 ? "rule" : "rules"}
          <ChevronDown size={12} />
        </button>
      )}
      {filters.map((f, i) => {
        const prop = all.find((p) => p.id === f.propertyId);
        if (!prop) return null;
        const label = filterLabel(f, prop, props);
        return (
          <span key={`${f.propertyId}-${i}`} className="db-chip-wrap">
            {i > 0 && filters.length > 1 && <span className="db-chip-join">{mode === "or" ? "or" : "and"}</span>}
            <button
              className={`db-chip${label.set ? " is-set" : ""}`}
              onClick={(e) => setOpen({ kind: "filter", index: i, anchor: anchorOf(e.currentTarget) })}
            >
              <PropertyIcon type={prop.type} size={13} />
              <span className="db-chip-text">
                <span className="db-chip-name">{label.name}</span>
                {label.detail && `: ${label.detail}`}
              </span>
              <ChevronDown size={12} />
            </button>
          </span>
        );
      })}
      {filters.length > 1 && (
        <button
          className="db-chip is-mode"
          title="Rows must match every filter, or any one of them"
          onClick={() => props.onChange({ filterMode: mode === "or" ? "and" : "or" })}
        >
          Match {mode === "or" ? "any" : "all"}
        </button>
      )}
      <button className="db-chip is-add" onClick={(e) => setOpen({ kind: "add", anchor: anchorOf(e.currentTarget) })}>
        <Plus size={13} /> Filter
      </button>
      {(filters.length > 0 || advanced || config.sorts.length > 0) && (
        <button className="db-chip is-clear" title="Remove every sort and filter" onClick={() => props.onChange({ filters: [], advancedFilter: null, sorts: [] })}>
          Clear
        </button>
      )}
        </div>
      )}

      {open?.kind === "sort" && (
        <Popover anchor={open.anchor} onClose={() => setOpen(null)} width={340} sheet>
          <SortMenu sorts={config.sorts} all={all} onChange={(sorts) => props.onChange({ sorts })} />
        </Popover>
      )}
      {open?.kind === "add" && (
        <Popover anchor={open.anchor} onClose={() => setOpen(null)} width={260} sheet>
          <PropertyPicker
            placeholder="Filter by…"
            properties={all}
            onPick={(p) => {
              setFilters([...filters, newFilter(p)]);
              setOpen({ kind: "filter", index: filters.length, anchor: open.anchor });
            }}
          />
          <div className="menu-sep" />
          <button
            className="menu-item"
            onClick={() => {
              if (!advanced) props.onChange({ advancedFilter: { mode: "and", items: [newFilter(all[0]!)] } });
              setOpen({ kind: "advanced", anchor: open.anchor });
            }}
          >
            <ListTree size={15} /> {advanced ? "Edit advanced filter" : "Add advanced filter"}
          </button>
        </Popover>
      )}
      {open?.kind === "advanced" && advanced && (
        <Popover anchor={open.anchor} onClose={() => setOpen(null)} width={600} className="db-advanced" sheet>
          <AdvancedFilterEditor
            group={advanced}
            all={all}
            members={props.members}
            links={props.links}
            onChange={(next) => {
              props.onChange({ advancedFilter: next });
              if (!next) setOpen(null);
            }}
          />
        </Popover>
      )}
      {open?.kind === "filter" && open.index !== undefined && filters[open.index] && (
        <Popover anchor={open.anchor} onClose={() => setOpen(null)} width={320} sheet>
          <FilterEditor
            filter={filters[open.index]!}
            prop={all.find((p) => p.id === filters[open.index!]!.propertyId) ?? all[0]!}
            all={all}
            members={props.members}
            links={props.links}
            onChange={(f) => setFilters(filters.map((x, j) => (j === open.index ? f : x)))}
            onAdvanced={() => {
              const rule = filters[open.index!]!;
              props.onChange({
                filters: filters.filter((_, j) => j !== open.index),
                advancedFilter: advanced ? (advanced.mode === "and" ? { ...advanced, items: [...advanced.items, rule] } : { mode: "and", items: [advanced, rule] }) : { mode: "and", items: [rule] },
              });
              setOpen({ kind: "advanced", anchor: open.anchor });
            }}
            onDelete={() => {
              setFilters(filters.filter((_, j) => j !== open.index));
              setOpen(null);
            }}
          />
        </Popover>
      )}
    </>
  );
}
