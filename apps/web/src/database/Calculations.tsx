import { Fragment, useState } from "react";
import { ChevronDown, ChevronRight, Sigma } from "lucide-react";
import type { Property } from "../api";
import { PropertyPicker } from "./ViewRules";
import { Popover, anchorOf, formatDate, type Anchor } from "./cells";
import type { Row } from "./query";
import { formatNumber, numberFormatOf } from "../../shared/dbschema.ts";
import {
  CALCULATION_LABELS,
  CALCULATION_SHORT,
  calculate,
  calculationSections,
  calculationType,
  type Calculation,
  type ColumnCalculation,
  type CalculationResult,
} from "../../shared/dbgroup.ts";

// ── Column calculations ──────────────────────────────────────────────────────
// table footer: each column can count, sum, average… its rows. A
// grouped table shows the footer under every group, worked out for that group.

/** A result as the footer shows it: the column's number format for sums, a date, "40%", "3 days". */
export function formatResult(r: CalculationResult, fn: Calculation, prop: Property | null): string {
  if (!r) return "—";
  if (r.kind === "percent") return `${Number(r.value).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
  if (r.kind === "days") return `${r.value} ${r.value === 1 ? "day" : "days"}`;
  if (r.kind === "date") return formatDate(String(r.value));
  const n = Number(r.value);
  const valued = ["sum", "average", "median", "min", "max", "range"].includes(fn);
  if (valued && prop && (prop.type === "number" || numberFormatOf(prop))) return formatNumber(n, numberFormatOf(prop));
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/** The calculation picker: None, then the column's calculations under Count, Percent and so on. */
function CalcMenu(props: { prop: Property | null; fn: Calculation | undefined; anchor: Anchor; onPick: (fn: Calculation | null) => void; onClose: () => void }) {
  const pick = (fn: Calculation | null) => {
    props.onClose();
    props.onPick(fn);
  };
  return (
    <Popover anchor={props.anchor} onClose={props.onClose} width={220} sheet>
      <button className={`menu-item${!props.fn ? " is-current" : ""}`} onClick={() => pick(null)}>
        None
      </button>
      {calculationSections(props.prop ? calculationType(props.prop) : "title").map((section) => (
        <Fragment key={section.label}>
          <div className="db-picker-hint">{section.label}</div>
          {section.fns.map((fn) => (
            <button key={fn} className={`menu-item${props.fn === fn ? " is-current" : ""}`} onClick={() => pick(fn)}>
              {CALCULATION_LABELS[fn]}
            </button>
          ))}
        </Fragment>
      ))}
    </Popover>
  );
}

/**
 * One footer cell: its result ("Sum 42"), or blank until the pointer is on it,
 * when it offers "Calculate". Only that cell does, so the word never repeats across the row.
 */
export function CalcCell(props: {
  /** The column's property, or null for the title column. */
  prop: Property | null;
  fn: Calculation | undefined;
  rows: Row[];
  onChange: (fn: Calculation | null) => void;
}) {
  const [menu, setMenu] = useState<Anchor | null>(null);
  const id = props.prop?.id ?? "title";
  return (
    <>
      <button
        className={`db-calc${props.fn ? " is-set" : ""}${menu ? " is-open" : ""}`}
        onClick={(e) => setMenu(anchorOf(e.currentTarget))}
        title={props.fn ? CALCULATION_LABELS[props.fn] : undefined}
      >
        {props.fn ? (
          <>
            <span className="db-calc-label">{CALCULATION_SHORT[props.fn]}</span>
            <span className="db-calc-value">{formatResult(calculate(props.fn, props.rows, id), props.fn, props.prop)}</span>
          </>
        ) : (
          <span className="db-calc-hint">
            Calculate <ChevronDown size={12} />
          </span>
        )}
      </button>
      {menu && <CalcMenu prop={props.prop} fn={props.fn} anchor={menu} onPick={props.onChange} onClose={() => setMenu(null)} />}
    </>
  );
}

/** "Calculate" in a column header's menu: the way in on a phone, where nothing hovers. */
export function CalcMenuItem(props: { prop: Property | null; fn: Calculation | undefined; onChange: (fn: Calculation | null) => void }) {
  const [menu, setMenu] = useState<Anchor | null>(null);
  return (
    <>
      <button className="menu-item" aria-haspopup="menu" onClick={(e) => setMenu(anchorOf(e.currentTarget))}>
        <Sigma size={15} /> Calculate
        <span className="db-calc-current">
          {props.fn && CALCULATION_LABELS[props.fn]} <ChevronRight size={14} />
        </span>
      </button>
      {menu && <CalcMenu prop={props.prop} fn={props.fn} anchor={menu} onPick={props.onChange} onClose={() => setMenu(null)} />}
    </>
  );
}

/**
 * The number beside a board column's name: its card count, or a property's
 * calculation over its cards. Clicking it picks one, for every column.
 */
export function ColumnCount(props: {
  rows: Row[];
  /** Properties to calculate, the title first. */
  all: Property[];
  value: ColumnCalculation | null | undefined;
  onChange: (value: ColumnCalculation | null) => void;
}) {
  const { value } = props;
  const [menu, setMenu] = useState<Anchor | null>(null);
  const [picked, setPicked] = useState<Property | null>(null);
  const prop = value ? props.all.find((p) => p.id === value.propertyId) : undefined;
  const calcProp = (p: Property) => (p.id === "title" ? null : p);
  const close = () => {
    setMenu(null);
    setPicked(null);
  };
  return (
    <>
      <button
        className="db-count db-count-btn"
        title={value && prop ? `${prop.name}: ${CALCULATION_LABELS[value.fn]}` : "Count all"}
        onClick={(e) => setMenu(anchorOf(e.currentTarget))}
      >
        {value && prop ? formatResult(calculate(value.fn, props.rows, prop.id), value.fn, calcProp(prop)) : props.rows.length}
      </button>
      {menu && !picked && (
        <Popover anchor={menu} onClose={close} width={240} sheet>
          <button
            className={`menu-item${value ? "" : " is-current"}`}
            onClick={() => {
              close();
              props.onChange(null);
            }}
          >
            Count all
          </button>
          <div className="db-picker-hint">Calculate a property</div>
          <PropertyPicker properties={props.all} onPick={setPicked} />
        </Popover>
      )}
      {menu && picked && (
        <CalcMenu
          prop={calcProp(picked)}
          fn={value?.propertyId === picked.id ? value.fn : undefined}
          anchor={menu}
          onPick={(fn) => props.onChange(fn && { propertyId: picked.id, fn })}
          onClose={close}
        />
      )}
    </>
  );
}
