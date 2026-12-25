import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpRight,
  Calendar,
  Check,
  CircleChevronDown,
  Clock,
  Hash,
  Radical,
  Link as LinkIcon,
  List,
  Loader,
  Mail,
  MapPin,
  Phone,
  Sigma,
  SquareCheck,
  TextAlignStart,
  User as UserIcon,
  X,
  AlarmClock,
  Paperclip,
  MousePointerClick,
  UserPen,
  UserRoundPlus,
} from "lucide-react";
import type { Property, PropertyType, PropertyValue, SelectOption, User } from "../api";
import {
  OPTION_COLORS,
  STATUS_GROUPS,
  formatId,
  formatNumber,
  formulaConfig,
  idPrefix,
  isReadOnly,
  isTextLike,
  numberConfig,
  numberFormatOf,
  relationConfig,
  type OptionColor,
} from "../../shared/dbschema.ts";
import { splitDate } from "../../shared/dbdate.ts";
import { hasPoint, pointText, readPlace } from "../../shared/place.ts";
import { PageIcon } from "../components/PageIcon";
import { DateCalendar } from "../components/DateCalendar";
import { askToNotify } from "../reminders";
import { isRemind, remindLabel } from "../../shared/reminder.ts";
import { FileThumbs, FilesCell } from "./files";
import { PlacePicker } from "./PlacePicker";
import { RowButton } from "./RowButton";
import { formatRollupNumber, linkedRows, rollupDisplay, toggleLink, type LinkContext } from "./relation";

// ── Property types ───────────────────────────────────────────────────────────

export const PROPERTY_TYPES: { type: PropertyType; label: string }[] = [
  { type: "text", label: "Text" },
  { type: "number", label: "Number" },
  { type: "select", label: "Select" },
  { type: "multi_select", label: "Multi-select" },
  { type: "status", label: "Status" },
  { type: "date", label: "Date" },
  { type: "person", label: "Person" },
  { type: "files", label: "Files & media" },
  { type: "checkbox", label: "Checkbox" },
  { type: "url", label: "URL" },
  { type: "phone", label: "Phone" },
  { type: "email", label: "Email" },
  { type: "place", label: "Place" },
  { type: "relation", label: "Relation" },
  { type: "rollup", label: "Rollup" },
  { type: "formula", label: "Formula" },
  { type: "button", label: "Button" },
  { type: "unique_id", label: "ID" },
  { type: "created_time", label: "Created time" },
  { type: "last_edited_time", label: "Last edited time" },
  { type: "created_by", label: "Created by" },
  { type: "last_edited_by", label: "Last edited by" },
];

export function PropertyIcon({ type, size = 14 }: { type: PropertyType; size?: number }) {
  if (type === "unique_id")
    return (
      <span className="db-prop-icon is-no" style={{ width: size, height: size, fontSize: size * 0.82 }} aria-hidden>
        №
      </span>
    );
  const Icon = {
    text: TextAlignStart,
    number: Hash,
    select: CircleChevronDown,
    multi_select: List,
    status: Loader,
    date: Calendar,
    checkbox: SquareCheck,
    person: UserIcon,
    url: LinkIcon,
    email: Mail,
    phone: Phone,
    place: MapPin,
    created_time: Clock,
    last_edited_time: Clock,
    relation: ArrowUpRight,
    rollup: Sigma,
    formula: Radical,
    files: Paperclip,
    button: MousePointerClick,
    created_by: UserRoundPlus,
    last_edited_by: UserPen,
  }[type];
  return <Icon size={size} strokeWidth={1.8} className="db-prop-icon" />;
}

// ── Popover ──────────────────────────────────────────────────────────────────
// Portaled to <body> so it escapes the editor's node views and table scroll.

export interface Anchor {
  left: number;
  top: number;
  bottom: number;
  width?: number;
}

export const anchorOf = (el: Element): Anchor => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, bottom: r.bottom, width: r.width };
};

/** Menus open as a bottom sheet on a phone-width screen, the way mobile shows them. */
const SHEET_QUERY = "(max-width: 640px)";

/** The menus open now, in the order they opened: Escape closes the last, wherever the focus is. */
const openMenus: { close: () => void }[] = [];

export function Popover(props: {
  anchor: Anchor;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  width?: number;
  /** On a phone, open as a sheet from the bottom of the screen (view settings, property menus) rather than at the anchor. */
  sheet?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: props.anchor.left, top: props.anchor.bottom + 4 });
  const [asSheet] = useState(() => !!props.sheet && matchMedia(SHEET_QUERY).matches);
  const [pull, setPull] = useState(0);
  const { onClose } = props;
  const menu = useRef({ close: onClose });

  useEffect(() => {
    menu.current.close = onClose;
  }, [onClose]);
  useEffect(() => {
    const mine = menu.current;
    openMenus.push(mine);
    return () => void openMenus.splice(openMenus.indexOf(mine), 1);
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || asSheet) return;
    const place = () => {
      const h = el.offsetHeight;
      const w = el.offsetWidth;
      const below = props.anchor.bottom + 4;
      setPos({
        left: Math.max(8, Math.min(props.anchor.left, innerWidth - w - 8)),
        // Under the anchor, else over it; too tall for either, as low as it goes.
        top: below + h <= innerHeight - 8 ? below : props.anchor.top - h - 4 >= 8 ? props.anchor.top - h - 4 : Math.max(8, innerHeight - h - 8),
      });
    };
    place();
    // One that grows (a search's results, a map) past the screen's edge moves back in; otherwise it stays put.
    const grown = new ResizeObserver(() => el.getBoundingClientRect().bottom > innerHeight && place());
    grown.observe(el);
    return () => grown.disconnect();
  }, [props.anchor, asSheet]);

  useEffect(() => {
    // Pointer events, not mouse ones: a finger that starts a swipe or scroll
    // outside sends no mousedown, which left the menu floating over the page.
    const outside = (e: Event) => {
      const t = e.target as Element | null;
      if (!t || ref.current?.contains(t)) return;
      // A menu opened from this one (a picker inside a filter) is portaled beside it.
      if (t instanceof Element && t.closest(".db-popover, .db-sheet-backdrop")) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || openMenus.at(-1) !== menu.current) return;
      e.stopImmediatePropagation();
      onClose();
    };
    addEventListener("pointerdown", outside, true);
    // The anchor stays put while the page scrolls, so scrolling away closes it.
    addEventListener("wheel", outside, { capture: true, passive: true });
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("pointerdown", outside, true);
      removeEventListener("wheel", outside, true);
      removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  // Drag the sheet's grabber down to put it away.
  const grab = (e: ReactPointerEvent) => {
    const startY = e.clientY;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    let dy = 0;
    const move = (ev: PointerEvent) => {
      dy = Math.max(0, ev.clientY - startY);
      setPull(dy);
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      if (dy > 70) onClose();
      else setPull(0);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  const panel = (
    <div
      ref={ref}
      className={`popover db-popover${asSheet ? " is-sheet" : ""} ${props.className ?? ""}`}
      style={
        asSheet
          ? { transform: pull ? `translateY(${pull}px)` : undefined, transition: pull ? "none" : undefined }
          : { ...pos, width: props.width, minWidth: props.anchor.width }
      }
      // Keep keys typed here away from the editor around an inline database.
      // (That keeps Escape from the window's listener too, so it closes from here.)
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") openMenus.at(-1)?.close();
      }}
    >
      {asSheet && <div className="db-sheet-grab" onPointerDown={grab} aria-hidden />}
      {props.children}
    </div>
  );
  if (!asSheet) return createPortal(panel, document.body);
  return createPortal(
    <>
      <div
        className="db-sheet-backdrop"
        style={{ opacity: pull ? Math.max(0, 1 - pull / 300) : undefined }}
        // Close on the tap's click (not its touch start), so the tap doesn't land on the row under it.
        onClick={onClose}
        onTouchMove={onClose}
        onWheel={onClose}
      />
      {panel}
    </>,
    document.body,
  );
}

// ── Value display ────────────────────────────────────────────────────────────

/** An option's color; status options without one take their group's. */
export function optionColor(option: SelectOption, type: PropertyType): OptionColor {
  if (option.color) return option.color;
  if (type === "status") return STATUS_GROUPS.find((g) => g.id === option.group)?.color ?? "gray";
  return "default";
}

export function Tag({
  name,
  color = "default",
  dot,
  onRemove,
}: {
  name: string;
  color?: OptionColor;
  /** A colored dot before the name, as on a status. */
  dot?: boolean;
  onRemove?: () => void;
}) {
  return (
    <span className={`db-tag c-${color}${dot ? " has-dot" : ""}`}>
      {dot && <span className="db-tag-dot" />}
      {name}
      {onRemove && (
        <button
          className="db-tag-x"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          <X size={10} />
        </button>
      )}
    </span>
  );
}

export function Person({ user }: { user: User | undefined }) {
  return (
    <span className="db-person">
      <span className="avatar sm" style={{ background: user?.color ?? "var(--bg-selected)" }}>
        {user?.name[0]?.toUpperCase() ?? "?"}
      </span>
      {user?.name ?? "Former member"}
    </span>
  );
}

export const formatDate = (v: string) => {
  const d = new Date(v.length === 10 ? `${v}T00:00` : v);
  return Number.isNaN(d.getTime())
    ? v
    : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
};

/** A local date-and-time ("2026-10-01T09:00") with its time: "Oct 1, 2026, 9:00 AM". */
const formatLocalTime = (v: string, opts: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric" }) => {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleString(undefined, { ...opts, hour: "numeric", minute: "2-digit" });
};

/**
 * A date property's value as shown: "Oct 1, 2026", "Oct 1, 2026, 9:00 AM", or a
 * range, "Oct 1 → Oct 5, 2026" (the year once when both ends share it).
 */
export function formatDateValue(v: string): string {
  const { start, end } = splitDate(v);
  const one = (x: string) => (x.length > 10 ? formatLocalTime(x) : formatDate(x));
  if (!end) return one(start);
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const short = { month: "short", day: "numeric" } as const;
  const first = !sameYear ? one(start) : start.length > 10 ? formatLocalTime(start, short) : new Date(`${start}T00:00`).toLocaleDateString(undefined, short);
  return `${first} → ${one(end)}`;
}

const formatDateTime = (v: string) => {
  const d = new Date(v);
  return Number.isNaN(d.getTime())
    ? v
    : d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

/** The link a url / email / phone value opens, or null when it isn't safe to link. */
export function linkHref(type: PropertyType, value: string): string | null {
  const v = value.trim();
  if (type === "email") return /^[^\s@]+@[^\s@]+$/.test(v) ? `mailto:${v}` : null;
  if (type === "phone") return /^[+\d][\d\s().-]{3,}$/.test(v) ? `tel:${v.replace(/[^\d+]/g, "")}` : null;
  if (type !== "url") return null;
  if (/^https?:\/\//i.test(v)) return v;
  return /^[\w-]+(\.[\w-]+)+(\/.*)?$/.test(v) ? `https://${v}` : null; // example.com, but never javascript:
}

/** Read-only rendering of a value (cards, and cells while not editing). */
export function ValueView({
  prop,
  value,
  members,
  links,
  rowId,
}: {
  prop: Property;
  value: PropertyValue | undefined;
  members: User[];
  /** The row it's in, for a button to act on (a template has none). */
  rowId?: string;
  /** Needed to show a relation's linked rows. */
  links?: LinkContext;
}) {
  if (prop.type === "button") return <RowButton prop={prop} rowId={rowId} />;
  // A checkbox formula shows its box unchecked too, like a checkbox.
  if (value === undefined && formulaConfig(prop)?.resultType === "checkbox") return <span className="db-check is-readonly" />;
  if (value === undefined || value === "" || (Array.isArray(value) && !value.length)) return null;
  const option = (id: string) => prop.options.find((o) => o.id === id);
  switch (prop.type) {
    case "text":
      return <span className="db-text">{String(value)}</span>;
    case "url":
    case "email":
    case "phone": {
      const href = linkHref(prop.type, String(value));
      return href ? (
        <a
          className="db-link"
          href={href}
          target={prop.type === "url" ? "_blank" : undefined}
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
        >
          {String(value)}
        </a>
      ) : (
        <span className="db-text">{String(value)}</span>
      );
    }
    case "place": {
      const place = readPlace(value);
      if (!place) return null;
      return (
        <span className="db-place-value">
          {place.name || (hasPoint(place) ? pointText(place.lat, place.lon) : "")}
          {place.address && <span className="dim">{place.address}</span>}
        </span>
      );
    }
    case "number":
      return <span className="db-number">{formatNumber(value as number, numberConfig(prop)?.format)}</span>;
    case "date":
      return <span>{formatDateValue(String(value))}</span>;
    case "unique_id":
      return <span className="db-id">{formatId(value as number, idPrefix(prop))}</span>;
    case "files":
      return <FileThumbs value={value} />;
    case "created_time":
    case "last_edited_time":
      return <span className="db-computed">{formatDateTime(String(value))}</span>;
    case "checkbox":
      return <span className={`db-check${value ? " is-on" : ""}`}>{value && <Check size={11} strokeWidth={3} />}</span>;
    case "select":
    case "status": {
      const o = option(String(value));
      return o ? <Tag name={o.name} color={optionColor(o, prop.type)} dot={prop.type === "status"} /> : null;
    }
    case "multi_select":
      return (
        <span className="db-tags">
          {(value as string[]).map((id) => {
            const o = option(id);
            return o ? <Tag key={id} name={o.name} color={optionColor(o, prop.type)} /> : null;
          })}
        </span>
      );
    case "person":
    case "created_by":
    case "last_edited_by":
      return (
        <span className="db-tags">
          {(value as string[]).map((id) => (
            <Person key={id} user={members.find((m) => m.id === id)} />
          ))}
        </span>
      );
    case "relation":
      return links ? (
        <span className="db-tags">
          {linkedRows(value, links).map((row) => (
            <RowChip key={row.id} row={row} links={links} />
          ))}
        </span>
      ) : null;
    case "rollup": {
      const display = rollupDisplay(prop.config);
      if (Array.isArray(value))
        return (
          <span className="db-tags">
            {value.map((text, i) => (
              <Tag key={i} name={text} />
            ))}
          </span>
        );
      if (display === "date") return <span className="db-computed">{formatDate(String(value))}</span>;
      return <span className="db-number db-computed">{typeof value === "number" ? formatRollupNumber(value, prop.config) : String(value)}</span>;
    }
    case "formula":
      // Drawn as what it produces: a number, a checkmark, a date (with its time, if it has one) or text.
      switch (formulaConfig(prop)?.resultType) {
        case "number":
          return <span className="db-number db-computed">{typeof value !== "number" ? String(value) : numberFormatOf(prop) ? formatNumber(value, numberFormatOf(prop)) : value.toLocaleString(undefined, { maximumFractionDigits: 10 })}</span>;
        case "checkbox":
          return <span className={`db-check is-readonly${value === true ? " is-on" : ""}`}>{value === true && <Check size={11} strokeWidth={3} />}</span>;
        case "date":
          return <span className="db-computed">{String(value).length > 10 ? formatDateTime(String(value)) : formatDate(String(value))}</span>;
        default:
          return <span className="db-text db-computed">{String(value)}</span>;
      }
  }
}

/** A linked row: its icon and name, opening the row's page on click. */
export function RowChip({ row, links, onRemove }: { row: { id: string; title: string; icon: string | null }; links: LinkContext; onRemove?: () => void }) {
  return (
    <span className="db-row-chip">
      <button
        className="db-row-chip-link"
        title="Open"
        onClick={(e) => {
          e.stopPropagation();
          links.open(row.id);
        }}
      >
        {row.icon && <PageIcon icon={row.icon} size={13} />}
        <span className={row.title ? "" : "db-untitled"}>{row.title || "Untitled"}</span>
      </button>
      {onRemove && (
        <button
          className="db-tag-x"
          aria-label={`Unlink ${row.title || "Untitled"}`}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          <X size={10} />
        </button>
      )}
    </span>
  );
}

// ── Editors ──────────────────────────────────────────────────────────────────

interface EditorProps {
  prop: Property;
  value: PropertyValue | undefined;
  members: User[];
  onChange: (value: PropertyValue | null) => void;
  /** Create an option on a select/multi-select and return it. */
  onCreateOption: (name: string) => Promise<SelectOption | undefined>;
  /** The workspace's pages, for relation cells. */
  links?: LinkContext;
  /** A date's reminder, and what sets it (a template's date can't have one). */
  remind?: string;
  onRemind?: (remind: string | null) => void;
  /** Where its files are kept: the row's page, or the database for a template's. */
  pageId?: string;
  /** The row a button acts on. */
  rowId?: string;
}

/**
 * One editable cell. Text-like types edit in place; checkboxes toggle;
 * selects, multi-selects and people open a picker.
 */
export function PropertyCell(props: EditorProps & { className?: string }) {
  const { prop, value, onChange } = props;
  const [editing, setEditing] = useState(false);
  const [anchor, setAnchor] = useState<Anchor | null>(null);

  if (prop.type === "checkbox") {
    return (
      <div className={`db-cell is-checkbox ${props.className ?? ""}`}>
        <button
          className={`db-check${value ? " is-on" : ""}`}
          role="checkbox"
          aria-checked={!!value}
          aria-label={prop.name}
          onClick={() => onChange(!value)}
        >
          {value && <Check size={11} strokeWidth={3} />}
        </button>
      </div>
    );
  }

  if (isReadOnly(prop.type)) {
    return (
      <div className={`db-cell is-readonly ${props.className ?? ""}`}>
        <ValueView prop={prop} value={value} members={props.members} links={props.links} rowId={props.rowId} />
      </div>
    );
  }

  if (prop.type === "files") return <FilesCell prop={prop} value={value} pageId={props.pageId} className={props.className} onChange={onChange} />;

  if (prop.type === "date") {
    return (
      <div className={`db-cell is-pick ${props.className ?? ""}`} onClick={(e) => setAnchor(anchorOf(e.currentTarget))}>
        <ValueView prop={prop} value={value} members={props.members} />
        {value && isRemind(props.remind) && (
          <span className="db-alarm" title={`Reminder: ${remindLabel(props.remind)}`}>
            <AlarmClock size={13} strokeWidth={1.9} />
          </span>
        )}
        {anchor && (
          <Popover anchor={anchor} onClose={() => setAnchor(null)} width={260}>
            <DatePicker value={typeof value === "string" ? value : ""} onChange={onChange} remind={props.remind} onRemind={props.onRemind} />
          </Popover>
        )}
      </div>
    );
  }

  if (isTextLike(prop.type) || prop.type === "number") {
    return (
      <div className={`db-cell ${props.className ?? ""}`} onClick={() => setEditing(true)}>
        {editing ? (
          <InlineInput
            type={prop.type === "number" ? prop.type : "text"}
            value={value === undefined ? "" : String(value)}
            onDone={(v) => {
              setEditing(false);
              if (v !== (value === undefined ? "" : String(value))) onChange(v === "" ? null : prop.type === "number" ? Number(v) : v);
            }}
          />
        ) : (
          <ValueView prop={prop} value={value} members={props.members} />
        )}
      </div>
    );
  }

  return (
    <div className={`db-cell is-pick ${props.className ?? ""}`} onClick={(e) => setAnchor(anchorOf(e.currentTarget))}>
      <ValueView prop={prop} value={value} members={props.members} links={props.links} />
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} width={prop.type === "place" ? 320 : prop.type === "relation" ? 300 : 260}>
          {prop.type === "place" ? (
            <PlacePicker value={value} onChange={onChange} />
          ) : prop.type === "person" ? (
            <PersonPicker {...props} />
          ) : prop.type === "relation" ? (
            <RelationPicker {...props} />
          ) : (
            <OptionPicker {...props} onClose={() => setAnchor(null)} />
          )}
        </Popover>
      )}
    </div>
  );
}

/**
 * Any property's editor on its own, for a menu that isn't a cell (bulk edit):
 * the same pickers, a checkbox as two choices, and text typed then saved with Enter.
 */
export function ValuePicker(props: EditorProps & { onClose: () => void }) {
  const { prop, value, onChange, onClose } = props;
  const [text, setText] = useState(value === undefined ? "" : String(value));
  switch (prop.type) {
    case "date":
      return <DatePicker value={typeof value === "string" ? value : ""} onChange={onChange} />;
    case "place":
      return <PlacePicker value={value} onChange={onChange} />;
    case "person":
      return <PersonPicker {...props} />;
    case "relation":
      return <RelationPicker {...props} />;
    case "select":
    case "multi_select":
    case "status":
      return <OptionPicker {...props} />;
    case "checkbox":
      return (
        <div className="db-picker">
          {[true, false].map((on) => (
            <button
              key={String(on)}
              className="menu-item"
              onClick={() => {
                onChange(on);
                onClose();
              }}
            >
              <span className={`db-check${on ? " is-on" : ""}`}>{on && <Check size={11} strokeWidth={3} />}</span> {on ? "Checked" : "Unchecked"}
            </button>
          ))}
        </div>
      );
    default:
      return (
        <form
          className="db-value-form"
          onSubmit={(e) => {
            e.preventDefault();
            const v = text.trim();
            const n = Number(v);
            if (prop.type === "number" && v && !Number.isFinite(n)) return;
            onChange(v === "" ? null : prop.type === "number" ? n : v);
            onClose();
          }}
        >
          <input className="db-menu-input" autoFocus inputMode={prop.type === "number" ? "decimal" : undefined} aria-label={prop.name} placeholder={prop.type === "number" ? "A number, or nothing to clear" : "Text, or nothing to clear"} value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn btn-primary">Set</button>
        </form>
      );
  }
}

/**
 * Edits a date value with date picker (components/DateCalendar): the
 * date to type or click on a month calendar, "End date" for a range, "Include
 * time", and Clear. Every change saves at once.
 */
export function DatePicker(props: {
  value: string;
  onChange: (value: PropertyValue | null) => void;
  remind?: string;
  onRemind?: (remind: string | null) => void;
}) {
  const [value, setValue] = useState(props.value);
  const save = (next: string) => {
    setValue(next);
    if (next !== props.value) props.onChange(next === "" ? null : next);
  };
  const { onRemind } = props;
  const remind =
    onRemind &&
    ((r: string | null) => {
      if (r) askToNotify();
      onRemind(r);
    });
  return (
    <div className="db-date-picker">
      <DateCalendar value={value} onChange={save} onClear={value ? () => save("") : undefined} remind={props.remind} onRemind={remind} />
    </div>
  );
}

function InlineInput(props: { type: "text" | "number"; value: string; onDone: (v: string) => void }) {
  const [v, setV] = useState(props.value);
  const done = useRef(false);
  const finish = (val: string) => {
    if (done.current) return;
    done.current = true;
    props.onDone(val);
  };
  if (props.type === "text") {
    return <CellTextEditor value={props.value} onDone={(val) => finish(val ?? props.value)} />;
  }
  return (
    <input
      className="db-input"
      autoFocus
      type={props.type}
      step={props.type === "number" ? "any" : undefined}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => finish(v)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(v);
        if (e.key === "Escape") finish(props.value);
      }}
    />
  );
}

/**
 * Edits a text cell in place: a textarea that wraps and grows like the value
 * it replaces, so the row keeps its height instead of collapsing to one
 * scrolled line. The caret starts at the end; Enter (or clicking away) saves,
 * Shift+Enter breaks the line, Escape cancels. `onDone(null)` means cancelled.
 */
export function CellTextEditor(props: {
  value: string;
  placeholder?: string;
  /** Shift+Enter adds a line break unless this is set (a row's title is one line). */
  singleLine?: boolean;
  onDone: (v: string | null) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  const finish = (val: string | null) => {
    if (done.current) return;
    done.current = true;
    props.onDone(val);
  };
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    fit();
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  return (
    <textarea
      ref={ref}
      className="db-input db-textarea"
      rows={1}
      defaultValue={props.value}
      placeholder={props.placeholder}
      onInput={fit}
      onBlur={(e) => finish(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter" && (props.singleLine || !e.shiftKey)) {
          e.preventDefault();
          finish(e.currentTarget.value);
        }
        if (e.key === "Escape") {
          e.preventDefault();
          finish(null);
        }
      }}
    />
  );
}

function OptionPicker(props: EditorProps & { onClose: () => void }) {
  const { prop, value, onChange } = props;
  const [q, setQ] = useState("");
  const multi = prop.type === "multi_select";
  const status = prop.type === "status";
  const selected = multi ? ((value as string[] | undefined) ?? []) : value ? [String(value)] : [];
  const matches = prop.options.filter((o) => o.name.toLowerCase().includes(q.trim().toLowerCase()));
  const exact = prop.options.some((o) => o.name.toLowerCase() === q.trim().toLowerCase());

  const pick = (id: string) => {
    if (multi) onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
    else {
      onChange(selected[0] === id ? null : id);
      props.onClose();
    }
    setQ("");
  };

  const create = async () => {
    const name = q.trim();
    if (!name) return;
    const option = await props.onCreateOption(name);
    if (option) {
      if (multi) onChange([...selected, option.id]);
      else {
        onChange(option.id);
        props.onClose();
      }
    }
    setQ("");
  };

  return (
    <div className="db-picker">
      <div className="db-picker-field">
        {selected.map((id) => {
          const o = prop.options.find((x) => x.id === id);
          return o ? <Tag key={id} name={o.name} color={optionColor(o, prop.type)} dot={status} onRemove={() => pick(id)} /> : null;
        })}
        <input
          autoFocus
          placeholder={prop.options.length ? "Search or create an option" : "Type to create an option"}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (matches.length === 1 && q.trim()) pick(matches[0]!.id);
              else if (!exact) void create();
            } else if (e.key === "Backspace" && !q && selected.length) pick(selected[selected.length - 1]!);
          }}
        />
      </div>
      <div className="db-picker-hint">Select an option or create one</div>
      {(status ? STATUS_GROUPS : [null]).map((g) => {
        const inGroup = g ? matches.filter((o) => (o.group ?? "todo") === g.id) : matches;
        if (!inGroup.length) return null;
        return (
          <div key={g?.id ?? "all"}>
            {g && <div className="db-picker-group">{g.name}</div>}
            {inGroup.map((o) => (
              <button key={o.id} className="menu-item" onClick={() => pick(o.id)}>
                <Tag name={o.name} color={optionColor(o, prop.type)} dot={status} />
                <span className="grow" />
                {selected.includes(o.id) && <Check size={14} />}
              </button>
            ))}
          </div>
        );
      })}
      {q.trim() && !exact && (
        <button className="menu-item" onClick={() => void create()}>
          Create <Tag name={q.trim()} dot={status} />
        </button>
      )}
    </div>
  );
}

/** Link and unlink rows of the relation's database; every click saves. */
function RelationPicker(props: EditorProps) {
  const { prop, value, links, onChange } = props;
  const [q, setQ] = useState("");
  const cfg = relationConfig(prop);
  const target = cfg && links?.database(cfg.databaseId);
  if (!cfg || !links || !target)
    return <div className="db-picker-hint">This relation's database isn't available. It may be in the Trash.</div>;
  const selected = linkedRows(value, links);
  const ids = Array.isArray(value) ? value : [];
  const matches = links.candidates(cfg.databaseId, q).slice(0, 100);
  const set = (next: string[]) => onChange(next.length ? next : null);
  return (
    <div className="db-picker">
      <div className="db-picker-field">
        {selected.map((row) => (
          <RowChip key={row.id} row={row} links={links} onRemove={() => set(ids.filter((x) => x !== row.id))} />
        ))}
        <input
          autoFocus
          placeholder={`Search ${target.title || "Untitled"}`}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && matches.length === 1) {
              e.preventDefault();
              set(toggleLink(value, matches[0]!.id));
              setQ("");
            } else if (e.key === "Backspace" && !q && ids.length) set(ids.slice(0, -1));
          }}
        />
      </div>
      <div className="db-picker-hint">Select a page to link</div>
      <div className="db-picker-list">
        {matches.map((row) => (
          <button key={row.id} className="menu-item" onClick={() => set(toggleLink(value, row.id))}>
            {row.icon && <PageIcon icon={row.icon} size={15} />}
            <span className={row.title ? "" : "db-untitled"}>{row.title || "Untitled"}</span>
            <span className="grow" />
            {ids.includes(row.id) && <Check size={14} />}
          </button>
        ))}
        {!matches.length && <div className="db-picker-hint">{q ? "No matching pages" : "This database has no pages yet"}</div>}
      </div>
    </div>
  );
}

function PersonPicker(props: EditorProps) {
  const selected = (props.value as string[] | undefined) ?? [];
  return (
    <div className="db-picker">
      <div className="db-picker-hint">Select people</div>
      {props.members.map((m) => (
        <button
          key={m.id}
          className="menu-item"
          onClick={() =>
            props.onChange(selected.includes(m.id) ? selected.filter((x) => x !== m.id) : [...selected, m.id])
          }
        >
          <Person user={m} />
          <span className="grow" />
          {selected.includes(m.id) && <Check size={14} />}
        </button>
      ))}
    </div>
  );
}

// ── Option editor ────────────────────────────────────────────────────────────
// Name, color and (for a status) group of each option, shown in a property's menu.

export function OptionsEditor(props: { prop: Property; onChange: (options: SelectOption[]) => void }) {
  const { prop, onChange } = props;
  const [colorFor, setColorFor] = useState<string | null>(null);
  const set = (id: string, patch: Partial<SelectOption>) =>
    onChange(prop.options.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  return (
    <div className="db-options-editor">
      {prop.options.map((o) => (
        <div key={o.id} className="db-option-row">
          <button
            className={`db-swatch c-${optionColor(o, prop.type)}`}
            title="Change color"
            aria-label={`Color of ${o.name}`}
            onClick={() => setColorFor(colorFor === o.id ? null : o.id)}
          />
          <input
            className="db-option-name"
            defaultValue={o.name}
            onBlur={(e) => e.target.value.trim() && e.target.value !== o.name && set(o.id, { name: e.target.value })}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
          {prop.type === "status" && (
            <select
              className="db-select db-option-group"
              value={o.group ?? "todo"}
              onChange={(e) => set(o.id, { group: e.target.value as SelectOption["group"] })}
            >
              {STATUS_GROUPS.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          )}
          <button className="icon-btn" title="Remove option" onClick={() => onChange(prop.options.filter((x) => x.id !== o.id))}>
            <X size={13} />
          </button>
          {colorFor === o.id && (
            <div className="db-swatches">
              {OPTION_COLORS.map((c) => (
                <button
                  key={c}
                  className={`db-swatch c-${c}${c === optionColor(o, prop.type) ? " is-current" : ""}`}
                  title={c}
                  aria-label={c}
                  onClick={() => {
                    set(o.id, { color: c });
                    setColorFor(null);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
