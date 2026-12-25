import { useState } from "react";
import { CheckSquare, Eye, EyeOff, GripVertical, Square } from "lucide-react";
import type { Property, User, ViewConfig } from "../api";
import { PropertyIcon, Person, Tag, optionColor } from "./cells";
import type { LinkContext } from "./relation";
import { PageIcon } from "../components/PageIcon";
import { STATUS_GROUPS, isDateLike, isPeople, isTextLike, type OptionColor } from "../../shared/dbschema.ts";
import { DEFAULT_GROUP_SETTINGS, isGroupable, type GroupSettings, type TableGroup } from "../../shared/dbgroup.ts";

// ── Grouping UI ──────────────────────────────────────────────────────────────
// For grouped tables and board columns alike: the Group menu ("Group" panel: property, how dates / text / status
// / numbers group, sort, hide empty groups, and every group with a drag handle
// and an eye), and the label each group header or column shows.

const DATE_LABELS = { relative: "Relative", day: "Day", week: "Week", month: "Month", year: "Year" } as const;
const SORT_LABELS = { manual: "Manual", asc: "Alphabetical", desc: "Reverse alphabetical" } as const;
const SORT_LABELS_ORDERED = { manual: "Manual", asc: "Oldest first", desc: "Newest first" } as const;
const SORT_LABELS_NUMBER = { manual: "Manual", asc: "Ascending", desc: "Descending" } as const;

export const settingsOf = (config: ViewConfig): GroupSettings => ({ ...DEFAULT_GROUP_SETTINGS, ...config.groupSettings });

/** The part of a view's config its sub-groups run on, as if they were its groups. */
export const subConfig = (config: ViewConfig): ViewConfig => ({
  ...config,
  groupBy: config.subGroupBy ?? null,
  groupSettings: { ...DEFAULT_GROUP_SETTINGS, ...config.subGroupSettings },
  collapsedGroups: config.collapsedSubGroups ?? [],
});
/** A change to those, back under the sub-groups' names. */
export const subPatch = (p: Partial<ViewConfig>): Partial<ViewConfig> => ({
  ...(p.groupBy !== undefined ? { subGroupBy: p.groupBy } : {}),
  ...(p.groupSettings ? { subGroupSettings: p.groupSettings } : {}),
  ...(p.collapsedGroups ? { collapsedSubGroups: p.collapsedGroups } : {}),
});

export function GroupMenu(props: {
  properties: Property[];
  config: ViewConfig;
  /** The groups as they stand (hidden ones included), for the list. */
  groups: TableGroup<unknown>[] | null;
  /** A board always groups: no "None". */
  required?: boolean;
  /** What the property field is called ("Group by" unless given). */
  label?: string;
  /** For a chart's X axis: its groups can also sort by their value. */
  chart?: { valueSort: "none" | "asc" | "desc"; onValueSort: (valueSort: "none" | "asc" | "desc", sort?: GroupSettings["sort"]) => void };
  members: User[];
  links: LinkContext;
  onChange: (patch: Partial<ViewConfig>) => void;
}) {
  const { config } = props;
  const s = settingsOf(config);
  const prop = props.properties.find((p) => p.id === config.groupBy && isGroupable(p.type));
  const [dragging, setDragging] = useState<string | null>(null);
  const setSettings = (patch: Partial<GroupSettings>) => props.onChange({ groupSettings: { ...s, ...patch } });
  // A different width of group (or property) gives different groups: forget hidden, order and folded ones.
  const regroup = (patch: Partial<GroupSettings>) =>
    props.onChange({ groupSettings: { ...s, ...patch, hidden: [], order: [] }, collapsedGroups: [] });
  const sortLabels = prop && isDateLike(prop.type) ? SORT_LABELS_ORDERED : prop?.type === "number" ? SORT_LABELS_NUMBER : SORT_LABELS;
  const groups = props.groups ?? [];
  const allHidden = groups.length > 0 && groups.every((g) => s.hidden.includes(g.key));

  return (
    <div className="db-config db-group-menu">
      <label className="db-config-field">
        <span>{props.chart ? "What to show" : (props.label ?? "Group by")}</span>
        <select
          className="db-select"
          value={prop?.id ?? ""}
          onChange={(e) =>
            (e.target.value || !props.required) &&
            props.onChange({
              groupBy: e.target.value || null,
              collapsedGroups: [],
              // A chart of dates starts by month; "Today / Last 7 days" is for lists.
              groupSettings: { ...s, ...(props.chart && s.date === "relative" ? { date: "month" as const } : {}), hidden: [], order: [] },
            })
          }
        >
          {(!props.required || !prop) && <option value="">None</option>}
          {props.properties
            .filter((p) => isGroupable(p.type))
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </select>
      </label>
      {prop && isDateLike(prop.type) && (
        <label className="db-config-field">
          <span>Date by</span>
          <select className="db-select" value={s.date} onChange={(e) => regroup({ date: e.target.value as GroupSettings["date"] })}>
            {Object.entries(DATE_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      {prop && isTextLike(prop.type) && (
        <label className="db-config-field">
          <span>Show groups by</span>
          <select className="db-select" value={s.text} onChange={(e) => regroup({ text: e.target.value as GroupSettings["text"] })}>
            <option value="exact">Exact</option>
            <option value="alphabetical">Alphabetical</option>
          </select>
        </label>
      )}
      {prop?.type === "status" && (
        <label className="db-config-field">
          <span>Show groups by</span>
          <select className="db-select" value={s.status} onChange={(e) => regroup({ status: e.target.value as GroupSettings["status"] })}>
            <option value="option">Option</option>
            <option value="group">Group</option>
          </select>
        </label>
      )}
      {prop?.type === "number" && (
        <div className="db-group-range">
          <NumberField label="From" value={s.numberStart} onDone={(n) => n < s.numberEnd && regroup({ numberStart: n })} />
          <NumberField label="To" value={s.numberEnd} onDone={(n) => n > s.numberStart && regroup({ numberEnd: n })} />
          <NumberField label="Every" value={s.numberInterval} onDone={(n) => n > 0 && regroup({ numberInterval: n })} />
        </div>
      )}
      {prop && (
        <>
          <label className="db-config-field">
            <span>Sort</span>
            <select
              className="db-select"
              value={props.chart && props.chart.valueSort !== "none" ? `value_${props.chart.valueSort}` : s.sort}
              onChange={(e) => {
                const v = e.target.value;
                if (!props.chart) setSettings({ sort: v as GroupSettings["sort"] });
                else if (v === "value_asc" || v === "value_desc") props.chart.onValueSort(v === "value_asc" ? "asc" : "desc");
                else props.chart.onValueSort("none", v as GroupSettings["sort"]);
              }}
            >
              {Object.entries(sortLabels).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
              {props.chart && (
                <>
                  <option value="value_asc">Low to high value</option>
                  <option value="value_desc">High to low value</option>
                </>
              )}
            </select>
          </label>
          <label className="db-config-check">
            <input type="checkbox" checked={s.hideEmpty} onChange={(e) => setSettings({ hideEmpty: e.target.checked })} />
            {props.chart ? "Leave out zero values" : "Hide empty groups"}
          </label>
          {props.required && !props.chart && (
            <label className="db-config-check">
              <input type="checkbox" checked={s.colorColumns} onChange={(e) => setSettings({ colorColumns: e.target.checked })} />
              Color columns
            </label>
          )}
          {groups.length > 0 && (
            <div className="db-group-list">
              <div className="db-group-list-head">
                <span>Groups</span>
                <button
                  className="ghost-btn"
                  onClick={() => setSettings({ hidden: allHidden ? [] : groups.map((g) => g.key) })}
                >
                  {allHidden ? "Show all" : "Hide all"}
                </button>
              </div>
              {groups.map((g) => {
                const hidden = s.hidden.includes(g.key);
                return (
                  <div
                    key={g.key}
                    className={`db-group-item${dragging === g.key ? " is-dragging" : ""}`}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", g.key);
                      setDragging(g.key);
                    }}
                    onDragEnd={() => setDragging(null)}
                    onDragOver={(e) => dragging && e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (!dragging || dragging === g.key) return;
                      // Dropping sets a manual order: the dragged group moves to where it landed.
                      const keys = groups.map((x) => x.key).filter((k) => k !== dragging);
                      keys.splice(keys.indexOf(g.key), 0, dragging);
                      setSettings({ order: keys, sort: "manual" });
                      setDragging(null);
                    }}
                  >
                    <GripVertical size={14} className="db-group-grip" />
                    <span className="db-group-item-label">
                      <GroupLabel group={g} prop={prop} members={props.members} links={props.links} />
                    </span>
                    <span className="db-count">{g.rows.length}</span>
                    <button
                      className="icon-btn"
                      title={hidden ? "Show group" : "Hide group"}
                      onClick={() => setSettings({ hidden: hidden ? s.hidden.filter((k) => k !== g.key) : [...s.hidden, g.key] })}
                    >
                      {hidden ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
      {!props.properties.some((p) => isGroupable(p.type)) && (
        <div className="db-config-note">Add a property (select, person, date, checkbox…) to group by.</div>
      )}
    </div>
  );
}

function NumberField(props: { label: string; value: number; onDone: (n: number) => void }) {
  return (
    <label className="db-config-field">
      <span>{props.label}</span>
      <input
        className="db-select"
        type="number"
        defaultValue={props.value}
        key={props.value}
        onBlur={(e) => {
          const n = Number(e.target.value);
          if (e.target.value !== "" && Number.isFinite(n) && n !== props.value) props.onDone(n);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
    </label>
  );
}

/** A group header's label: the option or status group as a tag, the page or person, a checkbox, or the group's name. */
export function GroupLabel(props: { group: TableGroup<unknown>; prop: Property; members: User[]; links: LinkContext }) {
  const { group: g, prop, links } = props;
  if (g.option) return <Tag name={g.option.name} color={optionColor(g.option, prop.type)} dot={prop.type === "status"} />;
  if (g.statusGroup) {
    const color = (STATUS_GROUPS.find((x) => x.id === g.statusGroup)?.color ?? "gray") as OptionColor;
    return <Tag name={g.name} color={color} dot />;
  }
  if (g.ref && prop.type === "relation") {
    const page = links.row(g.ref);
    return (
      <button
        className="db-group-page"
        onClick={(e) => {
          e.stopPropagation();
          links.open(g.ref!);
        }}
      >
        {page?.icon && <PageIcon icon={page.icon} size={16} />}
        <span>{g.name}</span>
      </button>
    );
  }
  if (g.ref && isPeople(prop.type)) return <Person user={props.members.find((m) => m.id === g.ref)} />;
  if (prop.type === "checkbox")
    return (
      <span className="db-group-text">
        {g.key === "checked" ? <CheckSquare size={15} /> : <Square size={15} />} {g.name}
      </span>
    );
  return (
    <span className={g.key === "none" ? "dim" : "db-group-text"}>
      {g.key === "none" && <PropertyIcon type={prop.type} />} {g.name}
    </span>
  );
}
