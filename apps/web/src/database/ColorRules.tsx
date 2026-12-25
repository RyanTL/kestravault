import { useState } from "react";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import type { Property, User, ViewConfig } from "../api";
import { Popover, PropertyIcon, anchorOf, type Anchor } from "./cells";
import { FilterEditor, PropertyPicker, filterLabel } from "./ViewRules";
import type { LinkContext } from "./relation";
import { MAX_COLOR_RULES, RULE_COLORS, type ColorRule } from "../../shared/dbcolor.ts";

// ── Conditional color ────────────────────────────────────────────────────────
// The menu behind "Conditional color" in a view's settings: a card per rule
// with what it looks for, its color and, in a table, whether it colors the
// whole row or only that property. The first rule a row matches wins.

const COLOR_LABEL = (c: string) => c[0]!.toUpperCase() + c.slice(1);

export function ColorRulesMenu(props: {
  rules: ColorRule[];
  all: Property[];
  members: User[];
  links: LinkContext;
  /** A table can color a single cell. */
  cells: boolean;
  onChange: (patch: Partial<ViewConfig>) => void;
}) {
  const { rules, all } = props;
  const [adding, setAdding] = useState<Anchor | null>(null);
  const [open, setOpen] = useState<{ index: number; anchor: Anchor } | null>(null);
  const set = (next: ColorRule[]) => props.onChange({ colorRules: next });
  const patch = (i: number, p: Partial<ColorRule>) => set(rules.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const add = (p: Property) => {
    setAdding(null);
    // It starts out coloring every row with a value, in a color no other rule has.
    const color = ["green" as const, ...RULE_COLORS].find((c) => !rules.some((r) => r.color === c)) ?? "green";
    set([...rules, { propertyId: p.id, op: p.type === "checkbox" ? "checked" : "is_not_empty", value: null, color, target: "row" }]);
  };
  const editing = open ? rules[open.index] : undefined;
  const editingProp = editing && all.find((p) => p.id === editing.propertyId);
  return (
    <div className="db-color-rules">
      {!rules.length && <div className="db-picker-hint">Color rows by what's in them, like red for the ones that are overdue.</div>}
      {rules.map((rule, i) => {
        const prop = all.find((p) => p.id === rule.propertyId);
        const says = prop && filterLabel(rule, prop, props);
        return (
          <div key={i} className="db-color-rule">
            <div className="db-color-when">
              <button className="db-rule-prop" disabled={!prop} title="Change when it applies" onClick={(e) => setOpen({ index: i, anchor: anchorOf(e.currentTarget) })}>
                {prop && <PropertyIcon type={prop.type} />}
                <span className="db-props-name">
                  {says ? says.name : "Deleted property"} <span className="dim">{says ? says.detail || "choose a value" : ""}</span>
                </span>
                <ChevronDown size={13} />
              </button>
              <button className="icon-btn" title="Delete color" aria-label="Delete color" onClick={() => set(rules.filter((_, j) => j !== i))}>
                <Trash2 size={14} />
              </button>
            </div>
            <div className="db-swatches" role="radiogroup" aria-label="Background">
              {RULE_COLORS.map((c) => (
                <button key={c} role="radio" aria-checked={c === rule.color} className={`db-swatch c-${c}${c === rule.color ? " is-current" : ""}`} title={COLOR_LABEL(c)} onClick={() => patch(i, { color: c })} />
              ))}
            </div>
            {props.cells && (
              <label className="db-color-target">
                <span>Apply to</span>
                <select className="db-select" value={rule.target} onChange={(e) => patch(i, { target: e.target.value as ColorRule["target"] })}>
                  <option value="row">Entire row</option>
                  <option value="property">Only {prop?.name ?? "the property"}</option>
                </select>
              </label>
            )}
          </div>
        );
      })}
      {rules.length < MAX_COLOR_RULES && (
        <button className="menu-item" onClick={(e) => setAdding(anchorOf(e.currentTarget))}>
          <Plus size={15} /> {rules.length ? "Add another" : "New color"}
        </button>
      )}
      {adding && (
        <Popover anchor={adding} onClose={() => setAdding(null)} width={260}>
          <PropertyPicker placeholder="Color by…" properties={all} onPick={add} />
        </Popover>
      )}
      {open && editing && editingProp && (
        <Popover anchor={open.anchor} onClose={() => setOpen(null)} width={280}>
          <FilterEditor
            filter={editing}
            prop={editingProp}
            all={all}
            members={props.members}
            links={props.links}
            onChange={(f) => patch(open.index, { propertyId: f.propertyId, op: f.op, value: f.value ?? null })}
            onDelete={() => {
              setOpen(null);
              set(rules.filter((_, j) => j !== open.index));
            }}
          />
        </Popover>
      )}
    </div>
  );
}
