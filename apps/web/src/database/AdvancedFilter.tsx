import { useState } from "react";
import { ChevronDown, Copy, ListTree, MoreHorizontal, Plus, Trash2, Undo2 } from "lucide-react";
import type { Property, User, ViewFilter } from "../api";
import { MAX_FILTER_DEPTH, effectiveType, isFilterGroup, type QFilterGroup } from "../../shared/dbquery.ts";
import { isDateLike } from "../../shared/dbschema.ts";
import { Popover, PropertyIcon, anchorOf, type Anchor } from "./cells";
import { filterOps } from "./query";
import type { LinkContext } from "./relation";
import { FilterValue, PropertyPicker, filterLabel, newFilter } from "./ViewRules";

// ── Advanced filter ──────────────────────────────────────────────────────────
// rules one under the other, joined by "and" or "or" ("Where …, and
// …"), where a rule can be a group with its own join, up to three levels. Each
// row's ••• removes it, duplicates it or turns it into a group.

type Item = QFilterGroup["items"][number];

interface Shared {
  all: Property[];
  members: User[];
  links: LinkContext;
}

/** How many levels of groups an item holds, itself included (a rule holds none). */
const levels = (x: Item): number => (isFilterGroup(x) ? 1 + Math.max(0, ...x.items.map(levels)) : 0);

export function AdvancedFilterEditor(props: Shared & { group: QFilterGroup; onChange: (group: QFilterGroup | null) => void }) {
  return (
    <>
      <GroupEditor {...props} depth={1} onChange={(g) => props.onChange(g.items.length ? g : null)} />
      <div className="menu-sep" />
      <button className="menu-item danger" onClick={() => props.onChange(null)}>
        <Trash2 size={15} /> Delete filter
      </button>
    </>
  );
}

function GroupEditor(props: Shared & { group: QFilterGroup; depth: number; onChange: (group: QFilterGroup) => void }) {
  const { group, depth, onChange, ...shared } = props;
  const { all } = shared;
  const [adding, setAdding] = useState<Anchor | null>(null);
  const [more, setMore] = useState<{ index: number; anchor: Anchor } | null>(null);
  const setItems = (items: Item[]) => onChange({ ...group, items });
  const replace = (i: number, ...next: Item[]) => setItems(group.items.flatMap((x, j) => (j === i ? next : [x])));
  const rule = () => newFilter(all[0]!);
  const target = more ? group.items[more.index] : undefined;
  const act = (fn: () => void) => () => {
    setMore(null);
    setAdding(null);
    fn();
  };
  return (
    <div className="db-adv-group">
      {group.items.map((item, i) => (
        <div key={i} className="db-adv-row">
          <span className="db-adv-join">
            {i === 0 ? (
              "Where"
            ) : i === 1 ? (
              <select
                className="db-select"
                aria-label="Match all or any"
                value={group.mode}
                onChange={(e) => onChange({ ...group, mode: e.target.value as "and" | "or" })}
              >
                <option value="and">And</option>
                <option value="or">Or</option>
              </select>
            ) : group.mode === "or" ? (
              "Or"
            ) : (
              "And"
            )}
          </span>
          {isFilterGroup(item) ? (
            <div className="db-adv-nested">
              <GroupEditor {...shared} group={item} depth={depth + 1} onChange={(g) => replace(i, ...(g.items.length ? [g] : []))} />
            </div>
          ) : (
            <RuleEditor {...shared} rule={item} onChange={(f) => replace(i, f)} />
          )}
          <button
            className="icon-btn"
            title="More"
            aria-label={isFilterGroup(item) ? "Group options" : "Rule options"}
            onClick={(e) => setMore({ index: i, anchor: anchorOf(e.currentTarget) })}
          >
            <MoreHorizontal size={14} />
          </button>
        </div>
      ))}
      <button
        className="ghost-btn db-adv-add"
        onClick={(e) => (depth < MAX_FILTER_DEPTH ? setAdding(anchorOf(e.currentTarget)) : setItems([...group.items, rule()]))}
      >
        <Plus size={14} /> Add filter rule {depth < MAX_FILTER_DEPTH && <ChevronDown size={12} />}
      </button>
      {adding && (
        <Popover anchor={adding} onClose={() => setAdding(null)} width={220} sheet>
          <button className="menu-item" onClick={act(() => setItems([...group.items, rule()]))}>
            <Plus size={15} /> Add filter rule
          </button>
          <button className="menu-item" onClick={act(() => setItems([...group.items, { mode: "and", items: [rule()] }]))}>
            <ListTree size={15} /> Add filter group
          </button>
        </Popover>
      )}
      {more && target && (
        <Popover anchor={more.anchor} onClose={() => setMore(null)} width={200} sheet>
          <button className="menu-item" onClick={act(() => replace(more.index, target, target))}>
            <Copy size={15} /> Duplicate
          </button>
          {depth + levels(target) < MAX_FILTER_DEPTH && (
            <button className="menu-item" onClick={act(() => replace(more.index, { mode: "and", items: [target] }))}>
              <ListTree size={15} /> {isFilterGroup(target) ? "Wrap in group" : "Turn into group"}
            </button>
          )}
          {isFilterGroup(target) && target.items.length === 1 && (
            <button className="menu-item" onClick={act(() => replace(more.index, ...target.items))}>
              <Undo2 size={15} /> Turn into filter
            </button>
          )}
          <button className="menu-item danger" onClick={act(() => replace(more.index))}>
            <Trash2 size={15} /> Remove
          </button>
        </Popover>
      )}
    </div>
  );
}

/** One rule on one line: property, condition, value. */
function RuleEditor(props: Shared & { rule: ViewFilter; onChange: (rule: ViewFilter) => void }) {
  const { rule, all } = props;
  const [open, setOpen] = useState<{ kind: "property" | "value"; anchor: Anchor } | null>(null);
  const prop = all.find((p) => p.id === rule.propertyId) ?? all[0]!;
  const type = effectiveType(prop);
  const ops = filterOps(prop.type, prop.config);
  const op = ops.find((o) => o.op === rule.op) ?? ops[0]!;
  const typed = !isDateLike(type) && ["text", "url", "email", "phone", "number"].includes(type);
  // The value as its chip words it, without the condition, which has its own menu here.
  const label = filterLabel({ ...rule, op: op.op }, prop, props).detail;
  const value = label.startsWith(`${op.label} `) ? label.slice(op.label.length + 1) : label;
  return (
    <div className="db-adv-rule">
      <button className="db-rule-prop" onClick={(e) => setOpen({ kind: "property", anchor: anchorOf(e.currentTarget) })}>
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
          // "is within" takes a range, the other date conditions a day.
          const reset = isDateLike(type) && (next === "within") !== (op.op === "within");
          props.onChange({ ...rule, op: next, value: reset ? null : rule.value });
        }}
      >
        {ops.map((o) => (
          <option key={o.op} value={o.op}>
            {o.label}
          </option>
        ))}
      </select>
      {op.needsValue &&
        (typed ? (
          <input
            className="db-select db-adv-value"
            type={type === "number" ? "number" : "text"}
            placeholder="Value"
            aria-label="Value"
            value={rule.value === null || rule.value === undefined ? "" : String(rule.value)}
            onChange={(e) =>
              props.onChange({ ...rule, value: e.target.value === "" ? null : type === "number" ? Number(e.target.value) : e.target.value })
            }
          />
        ) : (
          <button className="db-select db-adv-value" onClick={(e) => setOpen({ kind: "value", anchor: anchorOf(e.currentTarget) })}>
            <span className="db-props-name">{value || "Select…"}</span>
            <ChevronDown size={13} />
          </button>
        ))}
      {open && (
        <Popover anchor={open.anchor} onClose={() => setOpen(null)} width={260} sheet>
          {open.kind === "property" ? (
            <PropertyPicker
              properties={all}
              onPick={(p) => {
                setOpen(null);
                if (p.id !== prop.id) props.onChange(newFilter(p));
              }}
            />
          ) : (
            <FilterValue prop={prop} op={op.op} value={rule.value} members={props.members} links={props.links} onChange={(v) => props.onChange({ ...rule, value: v })} />
          )}
        </Popover>
      )}
    </div>
  );
}
