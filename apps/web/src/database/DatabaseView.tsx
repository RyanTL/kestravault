import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  MoreHorizontal,
  Copy,
  Eye,
  EyeOff,
  GripVertical,
  Info,
  Group,
  Link as LinkIcon,
  CalendarDays,
  CalendarRange,
  PaintBucket,
  ListTree,
  ListFilter,
  Maximize2,
  MousePointerClick,
  PanelTop,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Repeat2,
  Rows3,
  Scaling,
  SlidersHorizontal,
  SquareCheck,
  Trash2,
  UserRound,
  Workflow,
  WrapText,
  Zap,
} from "lucide-react";
import type { DbTemplate, DbView, Page, Property, PropertyType, PropertyValue, SelectOption, User, ViewConfig } from "../api";
import { pageTitle, useLocalPref, type Workspace } from "../store";
import { openPeek } from "../peek";
import { CellTextEditor, OptionsEditor, PROPERTY_TYPES, Popover, PropertyCell, PropertyIcon, ValueView, anchorOf, type Anchor } from "./cells";
import { openButtonSetup } from "./buttonSetup";
import { AddPropertyMenu, FormulaSettings, IdSettings, RelationSettings, RollupSettings } from "./PropertyConfig";
import { makeLinkContext, type LinkContext } from "./relation";
import { BulkBar, PickBox } from "./BulkBar";
import { toggleRow } from "./bulk";
import { CalendarView, dayKey } from "./CalendarView";
import { TAB_DISPLAY, ViewTabs, useTabDisplay, type TabDisplay } from "./ViewTabs";
import { copyText } from "../copyText";
import { ColorRulesMenu } from "./ColorRules";
import { rowTint, type RowTint } from "./rowTint";
import { GalleryView } from "./GalleryView";
import { FeedView } from "./FeedView";
import { MapView } from "./MapView";
import { Dashboard } from "./Dashboard";
import { widgetFilters, type FilterRules, type FilterSource } from "../../shared/dbdashboard.ts";
import { DependenciesMenu } from "./dependencies";
import { TimelineView } from "./TimelineView";
import { ListView } from "./ListView";
import { ChartMenu, ChartView } from "./ChartView";
import { CARD_SIZE_LABEL, cardProperties, showsOnCard } from "./cards";
import { TITLE, applyView, type Row } from "./query";
import { NewSubItem, SubItemsMenu, TreeToggle, indent, treeLines, type RowTree } from "./subItems";
import { flattenRows, parentsOf, viewRows, withSubItems, type ViewRows } from "../../shared/dbtree.ts";
import { groupRules, isFilterGroup, type QFilterGroup } from "../../shared/dbquery.ts";
import {
  CARD_SIZES,
  NUMBER_FORMATS,
  NUMBER_FORMAT_LABELS,
  STATUS_GROUPS,
  VIEW_TYPES,
  formatNumber,
  isChoice,
  isFixedType,
  isSingleChoice,
  formulaConfig,
  numberFormatOf,
  rollupConfig,
  rollupFormats,
} from "../../shared/dbschema.ts";
import { VIEW_ICON } from "./ViewIcon";
import { useDatabase, type DatabaseHandle } from "./useDatabase";
import { PageIcon } from "../components/PageIcon";
import { PAGE_DRAG } from "../components/TabBar";
import { GroupLabel, GroupMenu, settingsOf, subConfig, subPatch } from "./Grouping";
import { CalcCell, CalcMenuItem, ColumnCount } from "./Calculations";
import { NO_GROUP, groupMove, groupSeed, groupTableRows, isGroupable, type Calculation, type TableGroup } from "../../shared/dbgroup.ts";
import { useRowDrag, type DragItem, type DropSpot, type RowDrag } from "./useRowDrag";
import { movedOrder, positionFor, renumber } from "./reorder";
import { RulesBar, newFilter, type RuleMenu } from "./ViewRules";
import { AutofillSettings } from "./AutofillSettings";
import { FeedButton } from "./FeedButton";
import { AutomationsMenu } from "./AutomationsMenu";
import { RepeatMenu } from "./RepeatMenu";
import { TemplateEditor } from "./TemplateEditor";
import { everyText } from "../../shared/repeat.ts";
import { FormBuilder, FormTools } from "./FormBuilder";

/** The title column's icon: "Aa". */
const TitleIcon = ({ size = 14 }: { size?: number }) => (
  <span className="db-prop-icon db-title-icon" style={{ fontSize: size - 2 }} aria-hidden>
    Aa
  </span>
);

/** The title column as a property, for the filter and sort menus, under the name this database gives it. */
const titleProp = (name: string): Property => ({ ...TITLE, name, position: -1 });

const VIEW_LABEL = { table: "Table", board: "Board", calendar: "Calendar", timeline: "Timeline", gallery: "Gallery", list: "List", feed: "Feed", map: "Map", chart: "Chart", dashboard: "Dashboard", form: "Form" };
/** What a widget can show, and what a view can change into: rows, one way or another. */
const WIDGET_TYPES = VIEW_TYPES.filter((t) => t !== "dashboard" && t !== "form");

// ── Database view ────────────────────────────────────────────────────────────
// Used both as a full page (PageView swaps it in for the editor) and inline,
// inside the editor's "database" block. Views are tabs; each has its own
// filters and sorts, and a board groups its cards into columns by a property.
// With `linkId` it's a linked view of the database, in another page: the
// database's rows and properties, through the block's own views. With `widget`
// too, it's part of a dashboard: one view, with the dashboard's filters on top.

interface WidgetContext {
  editing: boolean;
  /** What its row gives it, in pixels. */
  height: number;
  /** The database it shows, when that's not the dashboard's own. */
  from?: string;
  /** The dashboard's filters, and the database they're written for. */
  rules: Partial<FilterRules>;
  source: FilterSource;
}

export function DatabaseView(props: {
  databaseId: string;
  /** A linked view of the database ("Linked view of database"): this block's own views. */
  linkId?: string;
  ws: Workspace;
  user: User;
  inline?: boolean;
  widget?: WidgetContext;
  onNavigate: (path: string) => void;
}) {
  const { ws, databaseId, linkId, widget } = props;
  const handle = useDatabase(databaseId, ws, linkId);
  const { data } = handle;
  const page = ws.tree.byId.get(databaseId);
  // Which tab is open and whether the filter bar shows are kept per block for a linked view.
  const prefKey = linkId ?? databaseId;
  const [activeId, setActiveId] = useLocalPref<string | null>(`kv-dbview-${prefKey}`, null);
  const [menu, setMenu] = useState<{
    kind: "group" | "subGroup" | "chart" | "colors" | "subItems" | "dependencies" | "addView" | "view" | "properties" | "templates" | "automations";
    anchor: Anchor;
    viewId?: string;
  } | null>(null);
  const [templateMenu, setTemplateMenu] = useState<{ id: string | null; anchor: Anchor } | null>(null);
  const [editingTemplate, setEditingTemplate] = useState<string | null>(null);
  const [repeatMenu, setRepeatMenu] = useState<{ id: string; anchor: Anchor } | null>(null);
  const [ruleMenu, setRuleMenu] = useState<RuleMenu>(null);
  // The bar of filter and sort chips under the toolbar; the Filter button folds it away.
  const [rulesShown, setRulesShown] = useLocalPref(`kv-dbrules-${prefKey}`, true);
  const [editRowId, setEditRowId] = useState<string | null>(null);
  // A drop in a sorted view asks first: moving a row by hand means dropping the sort.
  // A row's menu: from its grip (mouse), or a long press lifted without dragging (finger).
  const [rowMenu, setRowMenu] = useState<{ rowId: string; anchor: Anchor } | null>(null);
  const [sortedDrop, setSortedDrop] = useState<{ item: DragItem; spot: DropSpot } | null>(null);
  // The drop handlers need this render's view and rows; the drag itself lives across renders.
  const dropRef = useRef<{ drop: (item: DragItem, spot: DropSpot) => void; can: (item: DragItem, spot: DropSpot) => boolean; label: (item: DragItem) => string | undefined }>(null);

  const view = data?.views.find((v) => v.id === activeId) ?? data?.views[0];
  const drag = useRowDrag({
    scope: `${databaseId}:${view?.id ?? ""}`,
    onDrop: (item, spot) => dropRef.current?.drop(item, spot),
    canDrop: (item, spot) => dropRef.current?.can(item, spot) ?? false,
    onHold: (item, source) => setRowMenu({ rowId: item.rowId, anchor: anchorOf(source) }),
    toTree: true,
    ghostLabel: (item) => dropRef.current?.label(item),
  });
  // The rows picked with the boxes beside them, to edit together. Only in the view they were picked in.
  const [picked, setPicked] = useState<{ viewId: string; ids: ReadonlySet<string>; last: string | null } | null>(null);
  const [bulkMenu, setBulkMenu] = useState<Anchor | null>(null);
  const clearPicked = useCallback(() => setPicked(null), []);
  const bulkMenuShown = useCallback(() => setBulkMenu(null), []);
  // The rows whose sub-items are unfolded, on this device.
  const [unfolded, setUnfolded] = useLocalPref<string[]>(`kv-dbopen-${prefKey}`, []);
  // A page dragged in from the sidebar becomes a row.
  const [pageOver, setPageOver] = useState(false);
  const { onNavigate } = props;
  const links = useMemo(() => makeLinkContext(ws.pages, (id) => onNavigate(`/p/${id}`)), [ws.pages, onNavigate]);
  // The dashboard this one is a view of, being arranged.
  const [arranging, setArranging] = useState<string | null>(null);
  const source = useMemo<FilterSource | null>(
    () => data && { databaseId, title: titleProp(data.titleName), properties: data.properties },
    [data, databaseId],
  );
  // In a dashboard: its filters, as this database understands them.
  const [rules, rulesFor] = [widget?.rules, widget?.source];
  const inherited = useMemo(() => (rules && rulesFor && source ? widgetFilters(rules, rulesFor, source) : null), [rules, rulesFor, source]);
  const { rows: shown, kids } = useMemo((): ViewRows<Row> => {
    if (!data || !view) return { rows: [], kids: new Map() };
    // Sorting by a person or a relation compares the names of the members / linked pages.
    const names = (id: string) => ws.members.find((m) => m.id === id)?.name ?? links.row(id)?.title ?? "";
    const rows = inherited ? applyView(handle.rows, data.properties, { ...inherited, sorts: [] }, names) : handle.rows;
    return viewRows(rows, data.properties, view.config, data.subItems, view.type === "table" || view.type === "list", names);
  }, [handle.rows, data, view, inherited, ws.members, links]);

  if (!page)
    return (
      <div className="db-missing">
        {linkId ? "This linked database isn't available: it was moved to Trash, or you can't open it." : "This database was moved to Trash."}
      </div>
    );
  if (!data || !view)
    return (
      <div className="db-loading">
        {handle.error ? (
          <>
            <span>Couldn't load this database: {handle.error}</span>
            <button type="button" className="db-retry-btn" onClick={handle.retry}>
              Retry
            </button>
          </>
        ) : (
          ""
        )}
      </div>
    );

  const setConfig = (patch: Partial<ViewConfig>) => handle.updateView(view.id, { config: { ...view.config, ...patch } });

  // A row opens in the side peek, where there's one; else as a page.
  const openRow = (id: string) => openPeek(id) || props.onNavigate(`/p/${id}`);
  // In a table, a new row opens straight into editing its Name.
  const newTableRow = async (values?: Record<string, PropertyValue>, at?: "top" | "end") => {
    const page = await newRow(values, at);
    if (page) setEditRowId(page.id);
  };
  const sub = data.subItems ?? null;
  const parents = sub ? parentsOf(handle.rows, sub) : new Map<string, string>();
  const nested = !!sub && (view.type === "table" || view.type === "list") && (view.config.subItemShow ?? "nested") === "nested";
  const newSubItem = async (parentId: string) => {
    if (!sub) return;
    if (nested && !unfolded.includes(parentId)) setUnfolded([...unfolded, parentId]);
    const values = { [sub.parent]: [parentId] };
    // A list has no cells to type in: there, the new row opens.
    if (view.type === "table") await newTableRow(values, "end");
    else {
      const page = await newRow(values, "end");
      if (page) openRow(page.id);
    }
  };
  const tree: RowTree | null = nested
    ? {
        kids,
        open: unfolded,
        onToggle: (id) => setUnfolded(unfolded.includes(id) ? unfolded.filter((x) => x !== id) : [...unfolded, id]),
        onNew: (id) => void newSubItem(id),
      }
    : null;
  // The New button adds at the top; a "+ New" under the rows adds after them.
  // Either way a new row starts from the default template, if there is one.
  const newRow = async (values?: Record<string, PropertyValue>, at?: "top" | "end", template = data.defaultTemplate) => {
    // A new row should satisfy the view's simple "is"/"contains" filters, so it doesn't vanish.
    const seeded: Record<string, PropertyValue> = { ...values };
    // (With several values, "any of these", the first is enough.)
    const allOf = (g?: QFilterGroup | null) => (g?.mode === "and" ? g.items.flatMap((x) => (isFilterGroup(x) ? [] : [x])) : []);
    const must = [
      ...view.config.filters,
      ...allOf(view.config.advancedFilter),
      ...(inherited?.filterMode === "and" ? inherited.filters : []),
      ...allOf(inherited?.advancedFilter),
    ];
    for (const f of must) {
      const prop = data.properties.find((p) => p.id === f.propertyId);
      const first = Array.isArray(f.value) ? f.value[0] : f.value;
      if (!prop || first === undefined || first === null || first === "") continue;
      if (isSingleChoice(prop.type) && f.op === "is") seeded[prop.id] ??= String(first);
      if ((prop.type === "multi_select" || prop.type === "person" || prop.type === "relation") && f.op === "contains")
        seeded[prop.id] ??= [String(first)];
      if (prop.type === "checkbox" && f.op === "checked") seeded[prop.id] = true;
    }
    return handle.addRow(Object.keys(seeded).length ? seeded : undefined, at, template);
  };
  // The New button's menu: a row from a template opens, so its body shows.
  const newFromTemplate = async (template: string | null) => {
    setMenu(null);
    const row = await newRow(
      view.type === "calendar" && view.config.dateProperty ? { [view.config.dateProperty]: dayKey(new Date()) } : undefined,
      "top",
      template,
    );
    if (row) openRow(row.id);
  };
  const templates = data.templates ?? [];
  const editing = templates.find((t) => t.id === editingTemplate);
  const inMenu = templates.find((t) => t.id === templateMenu?.id);
  const repeating = templates.find((t) => t.id === repeatMenu?.id);

  const createOption = async (prop: Property, name: string): Promise<SelectOption | undefined> => {
    const updated = await handle.updateProperty(prop.id, { options: [...prop.options, { id: "", name }] });
    return updated?.options.find((o) => o.name.toLowerCase() === name.toLowerCase());
  };

  const cellProps = (row: Row, prop: Property) => ({
    prop,
    value: row.values[prop.id],
    members: ws.members,
    onChange: (v: PropertyValue | null) => handle.setValue(row.id, prop.id, v),
    remind: data.reminders?.[row.id]?.[prop.id],
    onRemind: (r: string | null) => handle.setReminder(row.id, prop.id, r),
    onCreateOption: (name: string) => createOption(prop, name),
    links,
    pageId: row.id,
    rowId: row.id,
  });

  const visible = data.properties.filter((p) => !view.config.hidden.includes(p.id));
  const title = titleProp(data.titleName);
  const tint = rowTint(view.config, data.properties);
  const filterCount = view.config.filters.length + groupRules(view.config.advancedFilter).length;
  // A table may group by most properties; one since retyped to something that can't group just ungroups it.
  // A board groups the same way, into columns, and keeps a "No <name>" column to drop cards into.
  const tableGroup =
    view.type === "table" || view.type === "board" || view.type === "chart"
      ? data.properties.find((p) => p.id === view.config.groupBy && isGroupable(p.type))
      : undefined;
  const groupNames = (id: string) => ws.members.find((m) => m.id === id)?.name ?? links.row(id)?.title ?? "";
  const tableGroups = tableGroup
    ? groupTableRows(shown, tableGroup, settingsOf(view.config), { names: groupNames, keepNone: view.type === "board" })
    : null;
  const groupSettings = settingsOf(view.config);
  // A board's sub-groups split it into rows of cards; each cell is a column and a sub-group (cellKey).
  const subGroup = view.type === "board" && tableGroup ? data.properties.find((p) => p.id === view.config.subGroupBy && p.id !== tableGroup.id && isGroupable(p.type)) : undefined;
  const subGroups = subGroup ? groupTableRows(shown, subGroup, subConfig(view.config).groupSettings, { names: groupNames, keepNone: true }) : null;
  // Dropping a row or card: into another group sets its value there (as a board
  // does), and within the shown order it takes a position between its new neighbours.
  const regroupValue = (item: DragItem, spot: DropSpot): Record<string, PropertyValue | null> | undefined => {
    const row = handle.rows.find((r) => r.id === item.rowId);
    if (!tableGroup || !row) return undefined;
    const [from, to] = [cellOf(item.group), cellOf(spot.group)];
    const next: Record<string, PropertyValue | null> = {};
    const move = (prop: Property, a: string, b: string, settings: typeof groupSettings) => {
      if (a === b) return true;
      const v = groupMove(prop, row.values[prop.id], a, b, settings);
      if (v !== undefined) next[prop.id] = v;
      return v !== undefined;
    };
    if (!move(tableGroup, from.column, to.column, groupSettings)) return undefined;
    if (subGroup && !move(subGroup, from.sub, to.sub, subConfig(view.config).groupSettings)) return undefined;
    return next;
  };
  /** Where rows nest, a row dropped beside another joins it under the same parent (undefined: on the first level). */
  const parentAt = (spot: DropSpot) => {
    const beside = spot.rowId ? parents.get(spot.rowId) : undefined;
    // A sub-item whose parent is filtered out stands on the first level here.
    return beside && kids.get(beside)?.some((r) => r.id === spot.rowId) ? beside : undefined;
  };
  const canDrop = (item: DragItem, spot: DropSpot) => {
    if (nested && spot.rowId && spot.rowId !== item.rowId && withSubItems(item.rowId, parents).has(spot.rowId)) return false;
    if (nested && parentAt(spot)) return true;
    return !tableGroup || spot.group === item.group || regroupValue(item, spot) !== undefined;
  };
  // Rows that left the view (a filter, a delete) aren't selected any more.
  const selected = picked && picked.viewId === view.id && view.type === "table" ? flattenRows(shown, kids).filter((r) => picked.ids.has(r.id)) : [];
  const selectedIds = new Set(selected.map((r) => r.id));
  const pick = (ids: ReadonlySet<string>, last: string | null) => setPicked(ids.size ? { viewId: view.id, ids, last } : null);
  const drop = (item: DragItem, spot: DropSpot) => {
    // A selected row takes the others along, in the order they show.
    if (movesMany(item.rowId)) return dropMany(item, spot);
    const row = handle.rows.find((r) => r.id === item.rowId);
    if (!row) return;
    const parent = nested ? parentAt(spot) : undefined;
    const moved = nested && !!sub && parents.get(row.id) !== parent && spot.rowId !== row.id;
    if (moved) handle.setValue(row.id, sub.parent, parent ? [parent] : null);
    // A sub-item shows in its parent's group, whatever its own value.
    const regroup = !!tableGroup && spot.group !== item.group && !parent;
    if (regroup && tableGroup) {
      const v = regroupValue(item, spot);
      if (v === undefined) return;
      for (const [pid, value] of Object.entries(v)) handle.setValue(row.id, pid, value);
    }
    if (view.config.sorts.length) {
      // Sorted, the order is the sort's: moving to another group is all a drop can do, unless the sort goes.
      if (!regroup && !moved) setSortedDrop({ item, spot });
      return;
    }
    const cell = cellOf(spot.group);
    const inSub = subGroup ? new Set(subGroups?.find((g) => g.key === cell.sub)?.rows) : null;
    const group = tableGroups?.find((g) => g.key === cell.column)?.rows ?? [];
    const list = parent ? (kids.get(parent) ?? []) : tableGroups ? (inSub ? group.filter((r) => inSub.has(r)) : group) : shown;
    void ws.updatePage(row.id, { position: positionFor(list, row.id, spot.rowId, spot.where) });
  };
  const dropMany = (item: DragItem, spot: DropSpot) => {
    if (spot.rowId && selectedIds.has(spot.rowId)) return;
    const v = tableGroup && spot.group !== item.group ? regroupValue(item, spot) : undefined;
    if (v) handle.setValues(selected.map((r) => ({ id: r.id, values: v })));
    let list = (tableGroups?.find((g) => g.key === cellOf(spot.group).column)?.rows ?? shown).map((r) => ({ id: r.id, position: r.position }));
    let [beside, where] = [spot.rowId, spot.where];
    for (const r of selected) {
      const position = positionFor(list, r.id, beside, where);
      list = [...list.filter((x) => x.id !== r.id), { id: r.id, position }].sort((a, b) => a.position - b.position);
      [beside, where] = [r.id, "after"];
      void ws.updatePage(r.id, { position });
    }
  };
  const movesMany = (id: string) => selected.length > 1 && selectedIds.has(id) && !nested && !view.config.sorts.length;
  dropRef.current = { drop, can: canDrop, label: (item) => (movesMany(item.rowId) ? `${selected.length} rows` : undefined) };
  /** Remove the view's sorts, keeping the order they gave (with the dropped row moved) as the manual order. */
  const dropSort = (item: DragItem, spot: DropSpot) => {
    const sorted = applyView(handle.rows, data.properties, { filters: [], sorts: view.config.sorts }, groupNames);
    const order = movedOrder(sorted.map((r) => r.id), item.rowId, spot.rowId, spot.where);
    const moves = renumber(order, new Map(handle.rows.map((r) => [r.id, r.position])));
    setConfig({ sorts: [] });
    void Promise.all(moves.map((m) => ws.updatePage(m.id, { position: m.position })));
  };

  const hideGroup = (key: string, hide: boolean) => {
    const s = settingsOf(view.config);
    setConfig({ groupSettings: { ...s, hidden: hide ? [...s.hidden, key] : s.hidden.filter((k) => k !== key) } });
  };

  const dashboard = view.type === "dashboard" ? (view.config.dashboard ?? { rows: [] }) : null;
  const form = view.type === "form";
  // An empty one opens ready to add to.
  const arrangingNow = !!dashboard && (arranging === view.id || !dashboard.rows.length);
  // Someone reading a dashboard sees each widget's name and rows, no controls.
  const tools = !widget || widget.editing;

  return (
    <div
      className={`db${props.inline ? " is-inline" : ""}${widget ? " is-widget" : ""}${pageOver ? " is-page-over" : ""}`}
      contentEditable={false}
      data-page-drop=""
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(PAGE_DRAG)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "move";
        setPageOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPageOver(false);
      }}
      onDrop={(e) => {
        const id = e.dataTransfer.getData(PAGE_DRAG);
        if (!id) return;
        e.preventDefault();
        e.stopPropagation();
        setPageOver(false);
        // Not the database itself, or a page it sits inside.
        for (let p = ws.tree.byId.get(databaseId); p; p = p.parentId ? ws.tree.byId.get(p.parentId) : undefined)
          if (p.id === id) return;
        const moving = ws.tree.byId.get(id);
        if (moving && moving.parentId !== databaseId) void ws.updatePage(id, { parentId: databaseId });
      }}
    >
      {props.inline && linkId && (
        // A linked view is titled with its database, a link to it (↗ Tasks).
        <div className="db-title-row">
          <button className="db-title db-title-link" title="Open the database" onClick={() => props.onNavigate(`/p/${page.id}`)}>
            <ArrowUpRight size={18} className="db-title-link-icon" />
            {page.icon && <PageIcon icon={page.icon} size={18} />}
            <span>{pageTitle(page) || "Untitled database"}</span>
          </button>
        </div>
      )}
      {props.inline && !linkId && (
        <div className="db-title-row">
          <input
            className="db-title"
            placeholder="Untitled database"
            defaultValue={page.title}
            key={page.title}
            onBlur={(e) => e.target.value !== page.title && void ws.updatePage(page.id, { title: e.target.value })}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") e.currentTarget.blur();
            }}
          />
          <button className="icon-btn" title="Open as full page" onClick={() => props.onNavigate(`/p/${page.id}`)}>
            <Maximize2 size={14} />
          </button>
        </div>
      )}

      <div className="db-bar">
        {widget && (
          <button
            className="db-tab is-active"
            title={widget.editing ? "Name, layout and settings" : `Open ${pageTitle(page) || "the database"}`}
            onClick={(e) => (widget.editing ? setMenu({ kind: "view", anchor: anchorOf(e.currentTarget), viewId: view.id }) : props.onNavigate(`/p/${databaseId}`))}
          >
            {view.name}
            {widget.from && <span className="db-widget-from">{widget.from}</span>}
          </button>
        )}
        <ViewTabs
          views={data.views}
          active={view.id}
          hidden={!!widget}
          onPick={setActiveId}
          onMenu={(id, anchor) => {
            setActiveId(id);
            setMenu({ kind: "view", anchor, viewId: id });
          }}
          onAdd={(anchor) => setMenu({ kind: "addView", anchor })}
          onMove={(id, beside, where) => handle.updateView(id, { position: positionFor(data.views, id, beside, where) })}
        />
        <div className="db-tools" hidden={!tools}>
          {view.type !== "calendar" && view.type !== "timeline" && view.type !== "chart" && !dashboard && !form && (
            <button
              className={`ghost-btn${view.config.hidden.length ? " is-on" : ""}`}
              title="Choose the properties this view shows"
              onClick={(e) => setMenu({ kind: "properties", anchor: anchorOf(e.currentTarget) })}
            >
              <Eye size={14} /> <span className="db-tool-label">Properties</span>
            </button>
          )}
          {form && <FormTools key={view.id} view={view} data={data} handle={handle} user={props.user} onOpen={openRow} />}
          {!form && (
            <button
              className={`ghost-btn${filterCount ? " is-on" : ""}`}
              title={filterCount ? (rulesShown ? "Hide the filter bar" : "Show the filter bar") : "Add a filter"}
              onClick={(e) =>
                filterCount ? setRulesShown(!rulesShown) : setRuleMenu({ kind: "add", anchor: anchorOf(e.currentTarget) })
              }
            >
              <ListFilter size={14} /> <span className="db-tool-label">Filter</span>
              {filterCount ? <span className="db-tool-count">{filterCount}</span> : null}
            </button>
          )}
          {/* A chart sorts its groups, in its own menu; its rows have no order to see. */}
          {view.type !== "chart" && !dashboard && !form && (
            <button
              className={`ghost-btn${view.config.sorts.length ? " is-on" : ""}`}
              title="Sort rows"
              onClick={(e) => setRuleMenu({ kind: "sort", anchor: anchorOf(e.currentTarget) })}
            >
              <ArrowUpDown size={14} /> <span className="db-tool-label">Sort</span>
              {view.config.sorts.length ? <span className="db-tool-count">{view.config.sorts.length}</span> : null}
            </button>
          )}
          {view.type === "chart" && (
            <button className="ghost-btn" title="Chart type, axes and style" onClick={(e) => setMenu({ kind: "chart", anchor: anchorOf(e.currentTarget) })}>
              <SlidersHorizontal size={14} /> <span className="db-tool-label">Chart</span>
            </button>
          )}
          {(view.type === "table" || view.type === "board") && (
            <button
              className={`ghost-btn${tableGroup && view.type === "table" ? " is-on" : ""}`}
              title={view.type === "board" ? "Choose the board's columns" : "Group rows by a property"}
              onClick={(e) => setMenu({ kind: "group", anchor: anchorOf(e.currentTarget) })}
            >
              <Group size={14} /> <span className="db-tool-label">Group</span>
            </button>
          )}
          {!widget && !dashboard && !form && (
            <button
              className={`ghost-btn db-automations-btn${data.automations ? " is-on" : ""}`}
              title={data.automations ? `Automations: ${data.automations} on` : "Automations"}
              onClick={(e) => setMenu({ kind: "automations", anchor: anchorOf(e.currentTarget) })}
            >
              <Zap size={14} /> <span className="db-tool-label">Automations</span>
            </button>
          )}
          {dashboard && dashboard.rows.length > 0 && (
            <button className="ghost-btn" onClick={() => setArranging(arrangingNow ? null : view.id)}>
              {arrangingNow ? <Check size={14} /> : <Pencil size={14} />} {arrangingNow ? "Done" : "Edit"}
            </button>
          )}
          <span className="db-new-split" hidden={!!widget || !!dashboard || form}>
            <button
              className="btn btn-primary db-new"
              onClick={() =>
                void (data.defaultTemplate
                  ? newFromTemplate(data.defaultTemplate)
                  : view.type === "table"
                    ? newTableRow(undefined, "top")
                    : newRow(
                        (view.type === "calendar" || view.type === "timeline") && view.config.dateProperty ? { [view.config.dateProperty]: dayKey(new Date()) } : undefined,
                        "top",
                      ))
              }
            >
              New
            </button>
            <button
              className="btn btn-primary db-new-more"
              title="New from a template"
              aria-label="Templates"
              onClick={(e) => setMenu({ kind: "templates", anchor: anchorOf(e.currentTarget) })}
            >
              <ChevronDown size={14} />
            </button>
          </span>
        </div>
      </div>

      {tools && !form && (
        <RulesBar
          config={view.config}
          all={[title, ...data.properties]}
          members={ws.members}
          links={links}
          shown={rulesShown}
          open={ruleMenu}
          setOpen={setRuleMenu}
          onChange={(patch) => {
            // A new filter shows its chip, even with the bar folded away.
            if ((patch.filters && patch.filters.length > view.config.filters.length) || patch.advancedFilter) setRulesShown(true);
            setConfig(patch);
          }}
        />
      )}

      {selected.length > 0 && (
        <BulkBar
          rows={selected}
          databaseId={databaseId}
          properties={visible}
          allProperties={data.properties}
          ws={ws}
          handle={handle}
          links={links}
          onCreateOption={createOption}
          menuAt={bulkMenu}
          onMenuShown={bulkMenuShown}
          onClear={clearPicked}
        />
      )}
      {dashboard && widget ? (
        <div className="db-missing">A dashboard can't show another dashboard.</div>
      ) : dashboard && source ? (
        <Dashboard
          key={view.id}
          viewId={view.id}
          databaseId={databaseId}
          ws={ws}
          dashboard={dashboard}
          editing={arrangingNow}
          onChange={(next) => {
            setArranging(view.id);
            setConfig({ dashboard: next });
          }}
          types={WIDGET_TYPES.map((type) => {
            const Icon = VIEW_ICON[type];
            return { type, label: VIEW_LABEL[type], icon: <Icon size={15} /> };
          })}
          renderWidget={(w, height) => {
            const other = w.databaseId === databaseId ? undefined : ws.tree.byId.get(w.databaseId);
            return (
              <DatabaseView
                databaseId={w.databaseId}
                linkId={w.linkId}
                ws={ws}
                user={props.user}
                onNavigate={props.onNavigate}
                widget={{ editing: arrangingNow, height, rules: view.config, source, ...(other ? { from: pageTitle(other) } : {}) }}
              />
            );
          }}
        />
      ) : form ? (
        <FormBuilder key={view.id} view={view} data={data} handle={handle} user={props.user} databaseId={databaseId} />
      ) : view.type === "calendar" ? (
        <CalendarView
          view={view}
          handle={handle}
          rows={shown}
          properties={data.properties}
          onOpen={openRow}
          onNew={newRow}
          onConfig={setConfig}
          tint={tint}
          height={widget?.height}
        />
      ) : view.type === "timeline" ? (
        <TimelineView tint={tint} view={view} handle={handle} rows={shown} properties={data.properties} onOpen={openRow} onNew={newRow} onConfig={setConfig} />
      ) : view.type === "board" ? (
        <BoardView
          tint={tint}
          drag={drag}
          view={view}
          handle={handle}
          rows={shown}
          properties={data.properties}
          members={ws.members}
          links={links}
          group={tableGroup}
          groups={tableGroups}
          subGroup={subGroup}
          subGroups={subGroups}
          onHideSubGroup={(key, hide) => {
            const s = subConfig(view.config).groupSettings;
            setConfig({ subGroupSettings: { ...s, hidden: hide ? [...s.hidden, key] : s.hidden.filter((k) => k !== key) } });
          }}
          onCollapsed={(collapsedSubGroups) => setConfig({ collapsedSubGroups })}
          onOpen={openRow}
          onNew={newRow}
          onGroupBy={(id) => setConfig({ groupBy: id, collapsedGroups: [], groupSettings: { ...settingsOf(view.config), hidden: [], order: [] } })}
          onHideGroup={hideGroup}
          title={title}
          onColumnCalculation={(columnCalculation) => setConfig({ columnCalculation })}
          ws={ws}
        />
      ) : view.type === "gallery" ? (
        <GalleryView
          tint={tint}
          drag={drag}
          view={view}
          rows={shown}
          properties={data.properties}
          members={ws.members}
          links={links}
          pages={ws.pages}
          onOpen={openRow}
          onNew={() => void newRow()}
        />
      ) : view.type === "feed" ? (
        <FeedView
          key={view.id}
          tint={tint}
          view={view}
          rows={shown}
          properties={data.properties}
          links={links}
          ws={ws}
          user={props.user}
          onOpen={openRow}
          onNavigate={props.onNavigate}
          onNew={() => void newRow().then((page) => page && openRow(page.id))}
          onRowMenu={(rowId, anchor) => setRowMenu({ rowId, anchor })}
        />
      ) : view.type === "map" ? (
        <MapView
          key={view.id}
          tint={tint}
          view={view}
          handle={handle}
          rows={shown}
          properties={data.properties}
          members={ws.members}
          links={links}
          inline={!!props.inline || !!widget}
          height={widget?.height}
          onOpen={openRow}
          onConfig={setConfig}
        />
      ) : view.type === "chart" ? (
        <ChartView
          key={view.id}
          view={view}
          // A widget's chart fills it: less its header, padding and legend.
          height={widget ? Math.max(120, widget.height - (view.config.chart?.legend && view.config.chart.splitBy ? 116 : 80)) : undefined}
          rows={shown}
          all={[title, ...data.properties]}
          members={ws.members}
          links={links}
          onOpen={openRow}
          onSetup={(anchor) => setMenu({ kind: "chart", anchor })}
        />
      ) : view.type === "list" ? (
        <ListView
          tint={tint}
          drag={drag}
          view={view}
          rows={shown}
          properties={data.properties}
          members={ws.members}
          links={links}
          onOpen={openRow}
          onNew={() => void newRow()}
          tree={tree}
        />
      ) : (
        <TableView
          tint={tint}
          tree={tree}
          drag={drag}
          onRowMenu={(rowId, anchor) => (selectedIds.has(rowId) ? setBulkMenu(anchor) : setRowMenu({ rowId, anchor }))}
          selected={selectedIds}
          onPick={(id, order, range) => pick(toggleRow(selectedIds, order, id, range ? picked?.last : null), id)}
          onPickAll={(ids, on) => pick(new Set(on ? [...selectedIds, ...ids] : [...selectedIds].filter((id) => !ids.includes(id))), null)}
          title={title}
          rows={shown}
          properties={visible}
          allProperties={data.properties}
          links={links}
          handle={handle}
          ws={ws}
          cellProps={cellProps}
          onOpen={openRow}
          onNew={(values) => void newTableRow(values)}
          group={tableGroup}
          groups={tableGroups}
          seedFor={(key) => {
            const v = tableGroup ? groupSeed(tableGroup, key, settingsOf(view.config)) : undefined;
            return v === undefined || !tableGroup ? undefined : { [tableGroup.id]: v };
          }}
          collapsed={view.config.collapsedGroups ?? []}
          onCollapsed={(collapsedGroups) => setConfig({ collapsedGroups })}
          onHideGroup={hideGroup}
          calculations={view.config.calculations ?? {}}
          onCalculation={(id, fn) => {
            const next = { ...view.config.calculations };
            if (fn) next[id] = fn;
            else delete next[id];
            setConfig({ calculations: next });
          }}
          wrap={view.config.wrap ?? {}}
          onWrap={(id, on) => setConfig({ wrap: { ...view.config.wrap, [id]: on } })}
          freeze={view.config.freeze ?? null}
          onFreeze={(freeze) => setConfig({ freeze })}
          onSort={(propertyId, direction) => setConfig({ sorts: [{ propertyId, direction }] })}
          onFilter={(p, anchor) => {
            setRulesShown(true);
            setConfig({ filters: [...view.config.filters, newFilter(p)] });
            setRuleMenu({ kind: "filter", index: view.config.filters.length, anchor });
          }}
          onGroup={(id) => setConfig({ groupBy: id, collapsedGroups: [], groupSettings: { ...settingsOf(view.config), hidden: [], order: [] } })}
          editRowId={editRowId}
          onEdited={() => setEditRowId(null)}
          onHide={(id) => setConfig({ hidden: [...view.config.hidden, id] })}
          hiddenCount={view.config.hidden.length}
          onShowAll={() => setConfig({ hidden: [] })}
          widths={view.config.widths ?? {}}
          onWidth={(id, w) => setConfig({ widths: { ...view.config.widths, [id]: w } })}
        />
      )}

      {rowMenu && handle.rows.some((r) => r.id === rowMenu.rowId) && (
        <Popover anchor={rowMenu.anchor} onClose={() => setRowMenu(null)} width={220} sheet>
          <RowMenu
            row={handle.rows.find((r) => r.id === rowMenu.rowId)!}
            ws={ws}
            onOpen={() => openRow(rowMenu.rowId)}
            onSelect={view.type === "table" ? () => pick(new Set([...selectedIds, rowMenu.rowId]), rowMenu.rowId) : undefined}
            onNewSub={sub ? () => void newSubItem(rowMenu.rowId) : undefined}
            onClose={() => setRowMenu(null)}
          />
        </Popover>
      )}
      {sortedDrop && (
        <div className="db-sort-prompt" role="alertdialog" aria-label="Remove sort to reorder">
          <span>This view is sorted. Remove the sort to put rows in your own order?</span>
          <span className="db-sort-prompt-actions">
            <button className="ghost-btn" onClick={() => setSortedDrop(null)}>
              Keep sort
            </button>
            <button
              className="btn btn-primary"
              onClick={() => {
                dropSort(sortedDrop.item, sortedDrop.spot);
                setSortedDrop(null);
              }}
            >
              Remove sort
            </button>
          </span>
        </div>
      )}

      {menu?.kind === "group" && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={300} sheet>
          {view.type === "board" && (
            <>
              <button className="menu-item" onClick={() => setMenu({ kind: "subGroup", anchor: menu.anchor })}>
                <Rows3 size={15} /> Sub-group
                <span className="db-calc-current">
                  {subGroup?.name ?? "None"} <ChevronRight size={14} />
                </span>
              </button>
              <div className="menu-sep" />
            </>
          )}
          <GroupMenu
            properties={data.properties}
            config={view.config}
            groups={tableGroups}
            required={view.type === "board"}
            members={ws.members}
            links={links}
            // Columns by the sub-groups' property leave nothing to sub-group by.
            onChange={(p) => setConfig(p.groupBy && p.groupBy === view.config.subGroupBy ? { ...p, subGroupBy: null } : p)}
          />
        </Popover>
      )}
      {menu?.kind === "subGroup" && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={300} sheet>
          <button className="menu-item" onClick={() => setMenu({ kind: "group", anchor: menu.anchor })}>
            <ArrowLeft size={15} /> Sub-group
          </button>
          <GroupMenu
            label="Sub-group by"
            properties={data.properties.filter((p) => p.id !== view.config.groupBy)}
            config={subConfig(view.config)}
            groups={subGroups}
            members={ws.members}
            links={links}
            onChange={(p) => setConfig(subPatch(p))}
          />
        </Popover>
      )}
      {menu?.kind === "chart" && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={300} className="db-chart-pop" sheet>
          <ChartMenu
            view={view}
            rows={shown}
            all={[title, ...data.properties]}
            groups={tableGroups}
            members={ws.members}
            links={links}
            onChange={setConfig}
          />
        </Popover>
      )}
      {menu?.kind === "subItems" && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={260} sheet>
          <SubItemsMenu
            config={view.config}
            nests={view.type === "table" || view.type === "list"}
            onChange={setConfig}
            onOff={() => {
              setMenu(null);
              void handle.setSubItems(false);
            }}
          />
        </Popover>
      )}
      {menu?.kind === "colors" && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={300} sheet>
          <ColorRulesMenu rules={view.config.colorRules ?? []} all={[title, ...data.properties]} members={ws.members} links={links} cells={view.type === "table"} onChange={setConfig} />
        </Popover>
      )}
      {menu?.kind === "dependencies" && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={280} sheet>
          <DependenciesMenu
            dependencies={data.dependencies ?? null}
            onChange={(settings) => {
              if (!data.dependencies) setMenu(null);
              void handle.setDependencies(settings);
            }}
            onOff={() => {
              setMenu(null);
              void handle.setDependencies(false);
            }}
          />
        </Popover>
      )}
      {menu?.kind === "addView" && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} sheet>
          {VIEW_TYPES.map((type) => {
            const Icon = VIEW_ICON[type];
            return (
              <button
                key={type}
                className="menu-item"
                onClick={async () => {
                  setMenu(null);
                  const v = await handle.addView(type);
                  if (v) setActiveId(v.id);
                }}
              >
                <Icon size={15} />
                {VIEW_LABEL[type]}
              </button>
            );
          })}
        </Popover>
      )}
      {menu?.kind === "templates" && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={280} sheet>
          <TemplatesMenu
            title={page.title}
            templates={templates}
            defaultId={data.defaultTemplate ?? null}
            onUse={(id) => void newFromTemplate(id)}
            onMore={(id, anchor) => setTemplateMenu({ id, anchor })}
            onMove={(from, to) => {
              const [moved, beside] = [templates[from]!, templates[to]!];
              handle.updateTemplate(moved.id, { position: positionFor(templates, moved.id, beside.id, to > from ? "after" : "before") });
            }}
            onNew={async () => {
              setMenu(null);
              const t = await handle.addTemplate();
              if (t) setEditingTemplate(t.id);
            }}
          />
        </Popover>
      )}
      {templateMenu && (
        <Popover anchor={templateMenu.anchor} onClose={() => setTemplateMenu(null)} width={240} sheet>
          {inMenu && (
            <>
              <button
                className="menu-item"
                onClick={() => {
                  setRepeatMenu({ id: inMenu.id, anchor: templateMenu.anchor });
                  setTemplateMenu(null);
                  setMenu(null);
                }}
              >
                <Repeat2 size={15} /> Duplicate every…
                <span className="grow" />
                <span className="dim">{everyText(inMenu.repeat)}</span>
              </button>
              <div className="menu-sep" />
            </>
          )}
          {templateMenu.id !== (data.defaultTemplate ?? null) && (
            <button
              className="menu-item"
              onClick={() => {
                handle.setDefaultTemplate(templateMenu.id);
                setTemplateMenu(null);
              }}
            >
              <Check size={15} /> Set as default
            </button>
          )}
          {templateMenu.id && (
            <>
              <button
                className="menu-item"
                onClick={() => {
                  setEditingTemplate(templateMenu.id);
                  setTemplateMenu(null);
                  setMenu(null);
                }}
              >
                <FileText size={15} /> Edit
              </button>
              <button
                className="menu-item"
                onClick={() => {
                  handle.duplicateTemplate(templateMenu.id!);
                  setTemplateMenu(null);
                }}
              >
                <Copy size={15} /> Duplicate
              </button>
              <button
                className="menu-item danger"
                onClick={() => {
                  handle.deleteTemplate(templateMenu.id!);
                  setTemplateMenu(null);
                }}
              >
                <Trash2 size={15} /> Delete
              </button>
            </>
          )}
        </Popover>
      )}
      {menu?.kind === "automations" && <AutomationsMenu databaseId={databaseId} data={data} members={ws.members} links={links} anchor={menu.anchor} onClose={() => setMenu(null)} />}
      {repeatMenu && repeating && (
        <RepeatMenu saved={repeating.repeat ?? null} next={repeating.repeatNext} anchor={repeatMenu.anchor} onChange={(repeat) => handle.updateTemplate(repeating.id, { repeat })} onClose={() => setRepeatMenu(null)} />
      )}
      {editing && (
        <TemplateEditor
          template={editing}
          databaseId={databaseId}
          databaseTitle={page.title}
          handle={handle}
          ws={ws}
          user={props.user}
          onNavigate={props.onNavigate}
          onClose={() => setEditingTemplate(null)}
        />
      )}
      {menu?.kind === "properties" && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={280} sheet>
          <PropertiesMenu view={view} title={title} properties={data.properties} onChange={setConfig} />
        </Popover>
      )}
      {menu?.kind === "view" && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} sheet>
          <ViewMenu
            databaseId={databaseId}
            linked={!!linkId}
            view={view}
            link={linkId || widget ? undefined : `${location.origin}/p/${databaseId}?v=${view.id}`}
            tab={!widget}
            onDuplicate={
              widget
                ? undefined
                : async () => {
                    setMenu(null);
                    const copy = await handle.duplicateView(view.id);
                    if (copy) setActiveId(copy.id);
                  }
            }
            onClose={() => setMenu(null)}
            canDelete={data.views.length > 1}
            onRename={(name) => handle.updateView(view.id, { name })}
            wrapAll={[title, ...visible].every((p) => wraps(view.config.wrap, p.id))}
            onWrapAll={(on) => setConfig({ wrap: Object.fromEntries([title, ...data.properties].map((p) => [p.id, on])) })}
            onLayout={(type) => void handle.setViewLayout(view.id, type)}
            subItems={!!sub}
            onSubItems={() => {
              if (sub) return setMenu({ kind: "subItems", anchor: menu.anchor });
              setMenu(null);
              void handle.setSubItems(true);
            }}
            dates={data.properties.filter((p) => p.type === (view.type === "map" ? "place" : "date"))}
            onConfig={setConfig}
            onColors={() => setMenu({ kind: "colors", anchor: menu.anchor })}
            dependencies={!!data.dependencies}
            onDependencies={() => setMenu({ kind: "dependencies", anchor: menu.anchor })}
            onDelete={() => {
              setMenu(null);
              handle.deleteView(view.id);
              setActiveId(null);
            }}
          />
        </Popover>
      )}
    </div>
  );
}

// ── Table ────────────────────────────────────────────────────────────────────

/** Whether a table column wraps: as set, else values do and the name keeps to one line. */
const wraps = (wrap: Record<string, boolean> | undefined, id: string) => wrap?.[id] ?? id !== TITLE.id;

function TableView(props: {
  tint: RowTint;
  /** Sub-items nested under their parents, when the view shows them so. */
  tree: RowTree | null;
  drag: RowDrag;
  onRowMenu: (rowId: string, anchor: Anchor) => void;
  /** The rows picked to edit together. */
  selected: ReadonlySet<string>;
  /** Pick a row or let it go; with `range`, all from the last one picked, in this `order`. */
  onPick: (id: string, order: string[], range: boolean) => void;
  onPickAll: (ids: string[], on: boolean) => void;
  title: Property;
  rows: Row[];
  properties: Property[];
  /** Including hidden ones: a rollup can read any relation. */
  allProperties: Property[];
  links: LinkContext;
  handle: DatabaseHandle;
  ws: Workspace;
  cellProps: (row: Row, prop: Property) => Parameters<typeof PropertyCell>[0];
  onOpen: (id: string) => void;
  /** A new row, seeded with these values (a group's) if given. */
  onNew: (values?: Record<string, PropertyValue>) => void;
  /** Group rows under a header per value of this property; a row with several values shows in each group. */
  group?: Property;
  groups: TableGroup<Row>[] | null;
  /** The values a row added in this group starts with, so it lands there. */
  seedFor: (key: string) => Record<string, PropertyValue> | undefined;
  collapsed: string[];
  onCollapsed: (keys: string[]) => void;
  onHideGroup: (key: string, hide: boolean) => void;
  /** A calculation under each column, by property id ("title" for the name). */
  calculations: Record<string, Calculation>;
  onCalculation: (id: string, fn: Calculation | null) => void;
  /** Columns that wrap their content, or don't, where that's been set. */
  wrap: Record<string, boolean>;
  onWrap: (id: string, on: boolean) => void;
  /** Columns up to this one stay in place while the rest scroll sideways. */
  freeze: string | null;
  onFreeze: (id: string | null) => void;
  onSort: (id: string, direction: "asc" | "desc") => void;
  onFilter: (prop: Property, anchor: Anchor) => void;
  /** Group by this property, or by nothing. */
  onGroup: (id: string | null) => void;
  editRowId: string | null;
  onEdited: () => void;
  onHide: (id: string) => void;
  hiddenCount: number;
  onShowAll: () => void;
  /** Column widths this view keeps, by property id ("title" for the name). */
  widths: Record<string, number>;
  onWidth: (id: string, width: number) => void;
}) {
  const [header, setHeader] = useState<{ prop: Property; anchor: Anchor } | null>(null);
  // A column being resized: its width follows the pointer, and is saved when it lets go.
  const [resizing, setResizing] = useState<{ id: string; width: number } | null>(null);
  const [titleMenu, setTitleMenu] = useState<Anchor | null>(null);
  // `beside`: a column to put the new one next to (Insert left / right).
  const [adding, setAdding] = useState<{ anchor: Anchor; beside?: { id: string; where: "before" | "after" } } | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const { group, groups } = props;
  // A fixed table layout only holds when the table has a width; without one a
  // long title stretched its column past the screen. So the width is the
  // columns' sum (the Name column's is --db-title-w, narrower on a phone), and
  // grouped tables, one per group, line their columns up too.
  const widths = resizing ? { ...props.widths, [resizing.id]: resizing.width } : props.widths;
  const colWidth = (id: string) => widths[id] ?? 180;
  const width = `calc(var(--db-title-w) + ${props.properties.reduce((sum, p) => sum + colWidth(p.id), 0) + 64}px)`;
  const tableStyle = { width, ...(widths.title ? { "--db-title-custom": `${widths.title}px` } : {}) } as CSSProperties;
  // The frozen columns: visible ones up to the property the view names, even when that one is hidden.
  const freezeAt = props.freeze === TITLE.id ? -1 : props.allProperties.findIndex((p) => p.id === props.freeze);
  const frozen = props.freeze && (freezeAt >= 0 || props.freeze === TITLE.id)
    ? [TITLE.id, ...props.properties.filter((p) => props.allProperties.indexOf(p) <= freezeAt).map((p) => p.id)]
    : [];
  /** A frozen cell's class and where it sticks: after the frozen columns before it. */
  const pin = (id: string): { className: string; style?: CSSProperties } => {
    const i = frozen.indexOf(id);
    if (i < 0) return { className: "" };
    const before = frozen.slice(1, i).reduce((sum, x) => sum + colWidth(x), 0);
    return {
      className: ` is-frozen${i === frozen.length - 1 ? " is-frozen-last" : ""}`,
      style: { "--db-frozen-x": i ? `calc(var(--db-title-w) + ${before}px)` : "0px" } as CSSProperties,
    };
  };
  const { drag } = props;
  // Columns drag into a new order like rows do (sideways); the order is the database's, as each property's position.
  const colScope = useId();
  const colDrag = useRowDrag({
    scope: colScope,
    onDrop: (item, spot) =>
      void props.handle.updateProperty(item.rowId, { position: positionFor(props.properties, item.rowId, spot.rowId, spot.where) }),
  });
  const resize = (id: string, e: ReactPointerEvent<HTMLElement>) => {
    e.stopPropagation(); // not a column drag
    e.preventDefault();
    const th = e.currentTarget.closest("th")!;
    const start = e.clientX;
    const from = th.getBoundingClientRect().width;
    let w = from;
    const move = (ev: PointerEvent) => {
      w = Math.round(Math.min(1200, Math.max(id === "title" ? 120 : 80, from + ev.clientX - start)));
      setResizing({ id, width: w });
    };
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", up);
      document.documentElement.classList.remove("kv-col-resizing");
      setResizing(null);
      if (Math.abs(w - from) > 1) props.onWidth(id, w);
    };
    document.documentElement.classList.add("kv-col-resizing");
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
  };
  const resizer = (id: string) => (
    <span
      className={`db-col-resize${resizing?.id === id ? " is-active" : ""}`}
      title="Drag to resize"
      onPointerDown={(e) => resize(id, e)}
      onClick={(e) => e.stopPropagation()}
    />
  );
  // With nothing calculated the footer is blank, and a phone (no hover) leaves it out.
  const calculating = ["title", ...props.properties.map((p) => p.id)].some((id) => props.calculations[id]);
  /** Counts and calculations take in the sub-items nested under these rows, folded or not. */
  const withKids = (rows: Row[]) => (props.tree ? flattenRows(rows, props.tree.kids) : rows);
  /** The rows as they stand on the page, for picking a range: every open group's, sub-items under their parents. */
  const rowsIn = (rows: Row[]) => treeLines(rows, props.tree).flatMap((l) => (l.kind === "new" ? [] : [l.row.id]));
  const order = () => (groups ? groups.filter((g) => !g.hidden && !props.collapsed.includes(g.key)).flatMap((g) => rowsIn(g.rows)) : rowsIn(props.rows));
  const table = (rows: Row[], groupKey: string | null) => {
    const lines = rowsIn(rows);
    const count = lines.filter((id) => props.selected.has(id)).length;
    return (
    <table className={`db-table${props.selected.size ? " is-picking" : ""}`} style={tableStyle}>
      <thead>
        <tr>
          <th className={`db-th is-title${pin(TITLE.id).className}`} style={pin(TITLE.id).style} onClick={(e) => setTitleMenu(anchorOf(e.currentTarget))}>
            {lines.length > 0 && <PickBox label="Select all" on={count === lines.length} some={count > 0 && count < lines.length} onClick={() => props.onPickAll(lines, count < lines.length)} />}
            <span className="db-th-inner">
              <TitleIcon /> {props.title.name}
            </span>
            {resizer("title")}
          </th>
          {props.properties.map((p) => {
            const item = { rowId: p.id, group: null };
            return (
              <th
                key={p.id}
                className={`db-th ${colDrag.dropClass(p.id)}${pin(p.id).className}`}
                style={{ width: colWidth(p.id), ...pin(p.id).style }}
                {...colDrag.rowAttrs(item, "x")}
                {...colDrag.gripProps(item)}
                {...colDrag.touchProps(item)}
                onClick={(e) => setHeader({ prop: p, anchor: anchorOf(e.currentTarget) })}
              >
                <span className="db-th-inner">
                  <PropertyIcon type={p.type} /> <span className="db-th-name">{p.name}</span>
                  {p.description && <InfoTip text={p.description} />}
                </span>
                {resizer(p.id)}
              </th>
            );
          })}
          <th className="db-th is-add">
            {/* With no columns but the name, spells it out. */}
            <button
              className={props.properties.length ? "icon-btn" : "ghost-btn db-add-prop"}
              title="Add a property"
              onClick={(e) => setAdding({ anchor: anchorOf(e.currentTarget) })}
            >
              <Plus size={14} />
              {!props.properties.length && <span>Add property</span>}
            </button>
            {props.hiddenCount > 0 && (
              <button className="ghost-btn" title="Show hidden properties" onClick={props.onShowAll}>
                <EyeOff size={13} /> {props.hiddenCount}
              </button>
            )}
          </th>
        </tr>
      </thead>
      <tbody>
        {treeLines(rows, props.tree).map((line) => {
          if (line.kind === "new")
            return (
              <tr key={`new:${line.parentId}`} className="db-new-tr">
                <td colSpan={props.properties.length + 2}>
                  <NewSubItem parentId={line.parentId} depth={line.depth} tree={props.tree!} />
                </td>
              </tr>
            );
          const { row, depth } = line;
          const item = { rowId: row.id, group: groupKey };
          return (
            <tr key={row.id} className={`db-tr${props.tint(row)}${props.selected.has(row.id) ? " is-picked" : ""} ${drag.dropClass(row.id, groupKey)}`} {...drag.rowAttrs(item)} {...drag.touchProps(item)}>
              <td className={`db-td is-title${props.tint(row, TITLE.id)}${wraps(props.wrap, TITLE.id) ? " is-wrap" : ""}${pin(TITLE.id).className}`} style={pin(TITLE.id).style}>
                <PickBox label={`Select ${row.title || "Untitled"}`} on={props.selected.has(row.id)} onClick={(e) => props.onPick(row.id, order(), e.shiftKey)} />
                <button
                  className="db-grip"
                  title="Drag to move, click for more"
                  aria-label="Drag to move, or open the row's menu"
                  {...drag.gripProps(item)}
                  onClick={(e) => props.onRowMenu(row.id, anchorOf(e.currentTarget))}
                >
                  <GripVertical size={14} />
                </button>
                <TitleCell
                  row={row}
                  ws={props.ws}
                  tree={props.tree}
                  depth={depth}
                  onOpen={() => props.onOpen(row.id)}
                  autoEdit={row.id === props.editRowId}
                  onAutoEdited={props.onEdited}
                />
              </td>
              {props.properties.map((p) => (
                <td key={p.id} className={`db-td${props.tint(row, p.id)}${wraps(props.wrap, p.id) ? "" : " is-nowrap"}${pin(p.id).className}`} style={pin(p.id).style}>
                  <PropertyCell {...props.cellProps(row, p)} />
                </td>
              ))}
              <td className="db-td is-add" />
            </tr>
          );
        })}
      </tbody>
      <tfoot>
        <tr className="db-new-tr">
          <td colSpan={props.properties.length + 2}>
            <button className="db-new-row" onClick={() => props.onNew(groupKey === null ? undefined : props.seedFor(groupKey))}>
              <Plus size={14} /> New
            </button>
          </td>
        </tr>
        <tr className={`db-calc-row${calculating ? "" : " is-blank"}`}>
          <td className={`db-td is-title${pin(TITLE.id).className}`} style={pin(TITLE.id).style}>
            <CalcCell prop={null} fn={props.calculations.title} rows={withKids(rows)} onChange={(fn) => props.onCalculation("title", fn)} />
          </td>
          {props.properties.map((p) => (
            <td key={p.id} className={`db-td${pin(p.id).className}`} style={pin(p.id).style}>
              <CalcCell prop={p} fn={props.calculations[p.id]} rows={withKids(rows)} onChange={(fn) => props.onCalculation(p.id, fn)} />
            </td>
          ))}
          <td className="db-td is-add" />
        </tr>
      </tfoot>
    </table>
    );
  };
  const toggle = (key: string) =>
    props.onCollapsed(props.collapsed.includes(key) ? props.collapsed.filter((k) => k !== key) : [...props.collapsed, key]);
  const section = (g: TableGroup<Row>) => {
    const open = !props.collapsed.includes(g.key);
    return (
      <section
        key={g.key}
        className={`db-group${g.hidden ? " is-hidden" : ""}${drag.isGroupTarget(g.key) ? " is-drop-target" : ""}`}
        {...drag.groupAttrs(g.key)}
      >
        <div className="db-group-head">
          <button
            className="icon-btn db-group-caret"
            aria-expanded={open}
            title={open ? "Collapse group" : "Expand group"}
            onClick={() => toggle(g.key)}
          >
            <ChevronRight size={15} className={open ? "is-open" : ""} />
          </button>
          <GroupLabel group={g} prop={group!} members={props.ws.members} links={props.links} />
          <span className="db-count">{withKids(g.rows).length}</span>
          <span className="db-group-actions">
            <button
              className="icon-btn"
              title={g.hidden ? "Show group" : "Hide group"}
              onClick={() => props.onHideGroup(g.key, !g.hidden)}
            >
              {g.hidden ? <Eye size={14} /> : <EyeOff size={14} />}
            </button>
            <button className="icon-btn" title="New row in this group" onClick={() => props.onNew(props.seedFor(g.key))}>
              <Plus size={14} />
            </button>
          </span>
        </div>
        {open && table(g.rows, g.key)}
      </section>
    );
  };
  const shownGroups = groups?.filter((g) => !g.hidden) ?? [];
  const hiddenGroups = groups?.filter((g) => g.hidden) ?? [];
  return (
    <div className={`db-table-wrap${drag.isGroupTarget(null) ? " is-drop-target" : ""}`} {...(groups ? {} : drag.groupAttrs(null))}>
      {groups ? (
        <>
          {shownGroups.map(section)}
          {!shownGroups.length && (
            <button className="db-new-row" onClick={() => props.onNew()}>
              <Plus size={14} /> New
            </button>
          )}
          {hiddenGroups.length > 0 && (
            <div className="db-hidden-groups">
              <button className="ghost-btn" onClick={() => setShowHidden(!showHidden)}>
                <ChevronRight size={14} className={`db-hidden-caret${showHidden ? " is-open" : ""}`} />
                {hiddenGroups.length} hidden {hiddenGroups.length === 1 ? "group" : "groups"}
              </button>
              {showHidden && hiddenGroups.map(section)}
            </div>
          )}
        </>
      ) : (
        table(props.rows, null)
      )}

      {header && (
        <Popover anchor={header.anchor} onClose={() => setHeader(null)} width={280} sheet>
          <PropertyMenu
            // The live property, so a setting changed in the open menu shows there at once.
            prop={props.allProperties.find((p) => p.id === header.prop.id) ?? header.prop}
            properties={props.allProperties}
            links={props.links}
            handle={props.handle}
            onRename={(name) => void props.handle.updateProperty(header.prop.id, { name })}
            onDescribe={(description) => void props.handle.updateProperty(header.prop.id, { description })}
            onOptions={(options) => void props.handle.updateProperty(header.prop.id, { options })}
            onConfig={(config) => void props.handle.updateProperty(header.prop.id, { config })}
            onType={(type) => {
              setHeader(null);
              void props.handle.updateProperty(header.prop.id, { type });
            }}
            grouped={group?.id === header.prop.id}
            wrapped={wraps(props.wrap, header.prop.id)}
            onWrap={(on) => props.onWrap(header.prop.id, on)}
            onSort={(direction) => {
              setHeader(null);
              props.onSort(header.prop.id, direction);
            }}
            onFilter={() => {
              setHeader(null);
              props.onFilter(header.prop, header.anchor);
            }}
            onGroup={() => {
              setHeader(null);
              props.onGroup(group?.id === header.prop.id ? null : header.prop.id);
            }}
            onInsert={(where) => {
              setHeader(null);
              setAdding({ anchor: header.anchor, beside: { id: header.prop.id, where } });
            }}
            calculation={props.calculations[header.prop.id]}
            onCalculation={(fn) => {
              setHeader(null);
              props.onCalculation(header.prop.id, fn);
            }}
            onHide={() => {
              setHeader(null);
              props.onHide(header.prop.id);
            }}
            frozen={props.freeze === header.prop.id}
            onFreeze={(on) => {
              setHeader(null);
              props.onFreeze(on ? header.prop.id : null);
            }}
            onAutomation={() => {
              setHeader(null);
              const { data } = props.handle;
              if (data) openButtonSetup({ databaseId: data.id, prop: data.properties.find((p) => p.id === header.prop.id) ?? header.prop });
            }}
            onDuplicate={() => {
              setHeader(null);
              void props.handle.duplicateProperty(header.prop.id);
            }}
            onDelete={() => {
              setHeader(null);
              props.handle.deleteProperty(header.prop.id);
            }}
          />
        </Popover>
      )}
      {titleMenu && (
        <Popover anchor={titleMenu} onClose={() => setTitleMenu(null)} width={280} sheet>
          <input
            className="db-menu-input"
            autoFocus
            aria-label="Title column name"
            placeholder="Name"
            defaultValue={props.title.name}
            onBlur={(e) => e.target.value.trim() !== props.title.name && props.handle.renameTitle(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
          <div className="db-picker-hint">Each row's name. It opens the row as a page.</div>
          <TableColumnActions
            wrapped={wraps(props.wrap, TITLE.id)}
            onWrap={(on) => props.onWrap(TITLE.id, on)}
            onSort={(direction) => {
              setTitleMenu(null);
              props.onSort(TITLE.id, direction);
            }}
            onFilter={() => {
              setTitleMenu(null);
              props.onFilter(props.title, titleMenu);
            }}
          />
          <CalcMenuItem
            prop={null}
            fn={props.calculations.title}
            onChange={(fn) => {
              setTitleMenu(null);
              props.onCalculation("title", fn);
            }}
          />
          <FreezeItem
            frozen={props.freeze === TITLE.id}
            onFreeze={(on) => {
              setTitleMenu(null);
              props.onFreeze(on ? TITLE.id : null);
            }}
          />
        </Popover>
      )}
      {adding && (
        <Popover anchor={adding.anchor} onClose={() => setAdding(null)} width={340} sheet>
          <AddPropertyMenu
            handle={
              adding.beside
                ? {
                    ...props.handle,
                    addProperty: async (type, name, config) => {
                      const added = await props.handle.addProperty(type, name, config);
                      const { id, where } = adding.beside!;
                      if (added) await props.handle.updateProperty(added.id, { position: positionFor(props.allProperties, added.id, id, where) });
                      return added;
                    },
                  }
                : props.handle
            }
            links={props.links} properties={props.allProperties} onClose={() => setAdding(null)} />
        </Popover>
      )}
    </div>
  );
}

/** A row's menu, from its grip: open it, duplicate it, copy its link, or move it to Trash (the app's Undo toast brings it back). */
function RowMenu(props: { row: Row; ws: Workspace; onOpen: () => void; /** Start picking rows, with this one. */ onSelect?: () => void; /** With sub-items on: add one under this row. */ onNewSub?: () => void; onClose: () => void }) {
  const { row, ws, onClose } = props;
  return (
    <div>
      <div className="db-picker-hint db-row-menu-title">{row.title || "Untitled"}</div>
      <button
        className="menu-item"
        onClick={() => {
          onClose();
          props.onOpen();
        }}
      >
        <ArrowUpRight size={15} /> Open
      </button>
      {props.onSelect && (
        <button
          className="menu-item"
          onClick={() => {
            onClose();
            props.onSelect!();
          }}
        >
          <SquareCheck size={15} /> Select
        </button>
      )}
      {props.onNewSub && (
        <button
          className="menu-item"
          onClick={() => {
            onClose();
            props.onNewSub!();
          }}
        >
          <ListTree size={15} /> Add sub-item
        </button>
      )}
      <button
        className="menu-item"
        onClick={() => {
          onClose();
          void ws.duplicatePage(row.id);
        }}
      >
        <Copy size={15} /> Duplicate
      </button>
      <button
        className="menu-item"
        onClick={() => {
          onClose();
          void navigator.clipboard?.writeText(`${location.origin}/p/${row.id}`);
        }}
      >
        <LinkIcon size={15} /> Copy link
      </button>
      <div className="menu-sep" />
      <button
        className="menu-item danger"
        onClick={() => {
          onClose();
          void ws.trashPage(row.id);
        }}
      >
        <Trash2 size={15} /> Move to Trash
      </button>
    </div>
  );
}

function TitleCell(props: {
  row: Row;
  ws: Workspace;
  tree: RowTree | null;
  depth: number;
  onOpen: () => void;
  autoEdit: boolean;
  onAutoEdited: () => void;
}) {
  const { row, ws, onOpen, autoEdit, onAutoEdited } = props;
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!autoEdit) return;
    setEditing(true);
    onAutoEdited();
  }, [autoEdit, onAutoEdited]);
  return (
    <div className="db-cell db-title-cell" style={indent(props.depth)} onClick={() => setEditing(true)}>
      {props.tree && <TreeToggle row={row} tree={props.tree} />}
      {editing ? (
        <CellTextEditor
          value={row.title}
          placeholder="Untitled"
          singleLine
          onDone={(title) => {
            setEditing(false);
            if (title !== null && title !== row.title) void ws.updatePage(row.id, { title });
          }}
        />
      ) : (
        <>
          {row.icon && (
            <span className="db-row-icon">
              <PageIcon icon={row.icon} size={15} />
            </span>
          )}
          <span className={row.title ? "" : "db-untitled"}>{row.title || "Untitled"}</span>
        </>
      )}
      <button
        className="db-open"
        onClick={(e) => {
          e.stopPropagation();
          onOpen();
        }}
      >
        Open
      </button>
    </div>
  );
}

/** The parts of a column's menu that act on the view: filter, sort and wrap. */
function TableColumnActions(props: {
  wrapped: boolean;
  onWrap: (on: boolean) => void;
  onSort: (direction: "asc" | "desc") => void;
  onFilter: () => void;
}) {
  return (
    <>
      <button className="menu-item" onClick={props.onFilter}>
        <ListFilter size={15} /> Filter
      </button>
      <button className="menu-item" onClick={() => props.onSort("asc")}>
        <ArrowUp size={15} /> Sort ascending
      </button>
      <button className="menu-item" onClick={() => props.onSort("desc")}>
        <ArrowDown size={15} /> Sort descending
      </button>
      <button className="menu-item" role="menuitemcheckbox" aria-checked={props.wrapped} onClick={() => props.onWrap(!props.wrapped)}>
        <WrapText size={15} /> Wrap content {props.wrapped && <Check size={14} className="menu-check" />}
      </button>
    </>
  );
}

/** Freeze: this column and the ones before it stay in place as the table scrolls sideways. */
function FreezeItem(props: { frozen: boolean; onFreeze: (on: boolean) => void }) {
  return (
    <button className="menu-item db-freeze-item" title="Keep this column and the ones before it in place" onClick={() => props.onFreeze(!props.frozen)}>
      {props.frozen ? <PinOff size={15} /> : <Pin size={15} />} {props.frozen ? "Unfreeze" : "Freeze"}
    </button>
  );
}

/** A column header's menu, in order: its name, Edit property (type, options, settings), then what it does in this view. */
function PropertyMenu(props: {
  prop: Property;
  properties: Property[];
  links: LinkContext;
  handle: DatabaseHandle;
  onRename: (name: string) => void;
  onDescribe: (description: string) => void;
  onOptions: (options: SelectOption[]) => void;
  onConfig: (config: unknown) => void;
  onType: (type: PropertyType) => void;
  grouped: boolean;
  wrapped: boolean;
  onWrap: (on: boolean) => void;
  onSort: (direction: "asc" | "desc") => void;
  onFilter: () => void;
  onGroup: () => void;
  onInsert: (where: "before" | "after") => void;
  calculation: Calculation | undefined;
  onCalculation: (fn: Calculation | null) => void;
  frozen: boolean;
  onFreeze: (on: boolean) => void;
  onHide: () => void;
  /** A button: what it does. */
  onAutomation: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const name = <PropertyNameField prop={props.prop} onRename={props.onRename} onDescribe={props.onDescribe} />;
  if (!editing)
    return (
      <div>
        {name}
        {props.prop.type === "button" && (
          <button className="menu-item" onClick={props.onAutomation}>
            <MousePointerClick size={15} /> Edit automation
          </button>
        )}
        <button className="menu-item" onClick={() => setEditing(true)}>
          <SlidersHorizontal size={15} /> Edit property
          <span className="db-calc-current">
            {PROPERTY_TYPES.find((t) => t.type === props.prop.type)?.label} <ChevronRight size={14} />
          </span>
        </button>
        <div className="menu-sep" />
        {props.prop.type !== "button" && <TableColumnActions {...props} />}
        {isGroupable(props.prop.type) && (
          <button className="menu-item" onClick={props.onGroup}>
            <Group size={15} /> {props.grouped ? "Remove grouping" : "Group"}
          </button>
        )}
        {props.prop.type !== "button" && <CalcMenuItem prop={props.prop} fn={props.calculation} onChange={props.onCalculation} />}
        <FreezeItem frozen={props.frozen} onFreeze={props.onFreeze} />
        <button className="menu-item" onClick={props.onHide}>
          <EyeOff size={15} /> Hide
        </button>
        <div className="menu-sep" />
        <button className="menu-item" onClick={() => props.onInsert("before")}>
          <ArrowLeftToLine size={15} /> Insert left
        </button>
        <button className="menu-item" onClick={() => props.onInsert("after")}>
          <ArrowRightToLine size={15} /> Insert right
        </button>
        {/* A database has one ID. */}
        {props.prop.type !== "unique_id" && (
          <button className="menu-item" onClick={props.onDuplicate}>
            <Copy size={15} /> Duplicate property
          </button>
        )}
        <button className="menu-item danger" onClick={props.onDelete}>
          <Trash2 size={15} /> Delete property
        </button>
      </div>
    );
  return (
    <div>
      <button className="menu-item" onClick={() => setEditing(false)}>
        <ArrowLeft size={15} /> Edit property
      </button>
      {name}
      {isChoice(props.prop.type) && (
        <>
          <div className="db-picker-hint">Options</div>
          <OptionsEditor prop={props.prop} onChange={props.onOptions} />
        </>
      )}
      {props.prop.type === "number" && <NumberFormatPicker prop={props.prop} onChange={(format) => props.onConfig({ format })} />}
      {props.prop.type === "relation" && (
        <RelationSettings prop={props.prop} links={props.links} onTwoWay={(twoWay) => props.onConfig({ twoWay })} />
      )}
      {props.prop.type === "rollup" && (
        <RollupSettings prop={props.prop} properties={props.properties} links={props.links} onChange={props.onConfig} />
      )}
      {givesNumber(props.prop) && <NumberFormatPicker prop={props.prop} onChange={(format) => props.onConfig({ format })} />}
      {props.prop.type === "formula" && (
        <FormulaSettings prop={props.prop} properties={props.properties} handle={props.handle} onChange={props.onConfig} />
      )}
      {["text", "select", "multi_select"].includes(props.prop.type) && props.handle.data && <AutofillSettings databaseId={props.handle.data.id} prop={props.prop} />}
      {props.prop.type === "unique_id" && props.handle.data && <IdSettings databaseId={props.handle.data.id} prop={props.prop} />}
      {/* Relations, rollups and IDs can't be converted, and nothing converts into them. */}
      {!isFixedType(props.prop.type) && (
        <>
          <div className="db-picker-hint">Type</div>
          {PROPERTY_TYPES.filter((t) => !isFixedType(t.type)).map((t) => (
            <button
              key={t.type}
              className={`menu-item${t.type === props.prop.type ? " is-current" : ""}`}
              onClick={() => t.type !== props.prop.type && props.onType(t.type)}
            >
              <PropertyIcon type={t.type} size={15} /> {t.label}
            </button>
          ))}
        </>
      )}
    </div>
  );
}

/** Whether a formula or rollup works out a plain number, so a number format can dress it. */
function givesNumber(prop: Property): boolean {
  const rollup = rollupConfig(prop);
  return rollup ? rollupFormats(rollup.function) : formulaConfig(prop)?.resultType === "number";
}

/** The ⓘ after a property's name, with its description on hover (or, on a phone, in its menu). */
export function InfoTip({ text }: { text: string }) {
  return (
    <span className="db-info" title={text} aria-label={text} role="img">
      <Info size={13} />
    </span>
  );
}

/** A property's name, and behind the ⓘ beside it a few words on what it's for. */
function PropertyNameField(props: { prop: Property; onRename: (name: string) => void; onDescribe: (description: string) => void }) {
  const { prop } = props;
  const [open, setOpen] = useState(!!prop.description);
  const [asked, setAsked] = useState(false);
  return (
    <div className="db-name-field">
      <div className="db-name-line">
        <input
          className="db-menu-input"
          autoFocus
          aria-label="Property name"
          defaultValue={prop.name}
          onBlur={(e) => e.target.value.trim() && e.target.value !== prop.name && props.onRename(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
        <button
          className={`icon-btn${open ? " is-on" : ""}`}
          title="Description"
          aria-label="Description"
          aria-expanded={open}
          onClick={() => {
            setAsked(!open);
            setOpen(!open);
          }}
        >
          <Info size={14} />
        </button>
      </div>
      {open && (
        <textarea
          className="db-menu-input db-describe"
          autoFocus={asked}
          rows={2}
          maxLength={1000}
          aria-label="Property description"
          placeholder="Add a description…"
          defaultValue={prop.description ?? ""}
          onBlur={(e) => e.target.value.trim() !== (prop.description ?? "") && props.onDescribe(e.target.value.trim())}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey) return;
            e.preventDefault();
            e.currentTarget.blur();
          }}
        />
      )}
    </div>
  );
}

/** number formats, each shown with a sample so the choice reads at a glance. */
function NumberFormatPicker(props: { prop: Property; onChange: (format: string) => void }) {
  // A formula's or rollup's numbers have commas until a format is picked.
  const current = numberFormatOf(props.prop) ?? (props.prop.type === "number" ? "number" : "number_with_commas");
  return (
    <>
      <div className="db-picker-hint">Number format</div>
      <select
        className="db-select db-number-format"
        aria-label="Number format"
        value={current}
        onChange={(e) => props.onChange(e.target.value)}
      >
        {NUMBER_FORMATS.map((f) => (
          <option key={f} value={f}>
            {NUMBER_FORMAT_LABELS[f]} ({formatNumber(f === "percent" ? 0.25 : 1000, f)})
          </option>
        ))}
      </select>
    </>
  );
}

/**
 * Which properties a view shows (table columns, card and list lines), and for a
 * gallery what its cards look like: view "Properties" and "Layout" settings.
 */
function PropertiesMenu(props: { view: DbView; title: Property; properties: Property[]; onChange: (patch: Partial<ViewConfig>) => void }) {
  const { view } = props;
  const { hidden } = view.config;
  // A board's grouping property is its columns, not a card line.
  const listed = props.properties.filter((p) => !(view.type === "board" && p.id === view.config.groupBy));
  const files = props.properties.filter((p) => p.type === "files");
  const toggle = (id: string) => props.onChange({ hidden: hidden.includes(id) ? hidden.filter((h) => h !== id) : [...hidden, id] });
  return (
    <div className="db-props-menu">
      {view.type === "gallery" && (
        <>
          <div className="db-picker-hint">Card preview</div>
          <select
            className="db-select"
            aria-label="Card preview"
            value={view.config.cardPreview === "property" ? `property:${view.config.previewProperty}` : view.config.cardPreview}
            onChange={(e) => {
              const [kind, id] = e.target.value.split(":") as [ViewConfig["cardPreview"], string | undefined];
              props.onChange({ cardPreview: kind, previewProperty: id ?? null });
            }}
          >
            <option value="cover">Page cover</option>
            <option value="content">Page content</option>
            {files.map((p) => (
              <option key={p.id} value={`property:${p.id}`}>
                {p.name}
              </option>
            ))}
            <option value="none">None</option>
          </select>
          {view.config.cardPreview !== "none" && (
            <button className="menu-item" role="menuitemcheckbox" aria-checked={!!view.config.fitMedia} title="Show whole pictures rather than cropping them to the card" onClick={() => props.onChange({ fitMedia: !view.config.fitMedia })}>
              <Scaling size={15} /> Fit media {view.config.fitMedia && <Check size={14} className="menu-check" />}
            </button>
          )}
          <div className="db-picker-hint">Card size</div>
          <select
            className="db-select"
            aria-label="Card size"
            value={view.config.cardSize}
            onChange={(e) => props.onChange({ cardSize: e.target.value as ViewConfig["cardSize"] })}
          >
            {CARD_SIZES.map((s) => (
              <option key={s} value={s}>
                {CARD_SIZE_LABEL[s]}
              </option>
            ))}
          </select>
          <div className="menu-sep" />
        </>
      )}
      {view.type === "feed" && (
        <button className="menu-item" role="menuitemcheckbox" aria-checked={view.config.showAuthor !== false} onClick={() => props.onChange({ showAuthor: view.config.showAuthor === false })}>
          <UserRound size={15} /> Show author {view.config.showAuthor !== false && <Check size={14} className="menu-check" />}
        </button>
      )}
      <div className="db-picker-hint">Shown in this view</div>
      {/* Always shown: its eye is greyed out. */}
      <div className="menu-item is-static" title="The title column is always shown">
        <TitleIcon size={15} /> <span className="db-props-name">{props.title.name}</span>
        <Eye size={14} className="db-props-eye is-locked" />
      </div>
      {listed.map((p) => {
        const on = !hidden.includes(p.id);
        return (
          <button key={p.id} className="menu-item" role="menuitemcheckbox" aria-checked={on} onClick={() => toggle(p.id)}>
            <PropertyIcon type={p.type} size={15} /> <span className="db-props-name">{p.name}</span>
            {on ? <Eye size={14} className="db-props-eye" /> : <EyeOff size={14} className="db-props-eye is-off" />}
          </button>
        );
      })}
      {listed.length > 0 && (
        <>
          <div className="menu-sep" />
          <button
            className="menu-item"
            onClick={() =>
              props.onChange({
                hidden: listed.every((p) => hidden.includes(p.id)) ? [] : [...new Set([...hidden, ...listed.map((p) => p.id)])],
              })
            }
          >
            {listed.every((p) => hidden.includes(p.id)) ? <Eye size={15} /> : <EyeOff size={15} />}
            {listed.every((p) => hidden.includes(p.id)) ? "Show all" : "Hide all"}
          </button>
        </>
      )}
    </div>
  );
}

/** The New button's ▾: the database's templates ("Templates for <database>"), an empty page, and + New template. */
function TemplatesMenu(props: {
  title: string;
  templates: DbTemplate[];
  defaultId: string | null;
  onUse: (id: string | null) => void;
  onMore: (id: string | null, anchor: Anchor) => void;
  onMove: (from: number, to: number) => void;
  onNew: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const grab = (e: React.PointerEvent, from: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    let to = from;
    const move = (ev: PointerEvent) => {
      to = [...(list.current?.children ?? [])].reduce((n, row, i) => {
        const r = row.getBoundingClientRect();
        return i !== from && ev.clientY > r.top + r.height / 2 ? n + 1 : n;
      }, 0);
      setDrag({ from, to });
    };
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", up);
      setDrag(null);
      if (to !== from) props.onMove(from, to);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
  };
  const order = props.templates.map((_, i) => i);
  if (drag) order.splice(drag.to, 0, ...order.splice(drag.from, 1));
  const item = (id: string | null, icon: React.ReactNode, label: string, at?: number, repeats?: string) => (
    <div key={id ?? "empty"} className={`db-template-item${drag && drag.from === at ? " is-dragged" : ""}`}>
      {at !== undefined && props.templates.length > 1 ? (
        <button type="button" className="db-template-grip" title="Drag to move" aria-label={`Move ${label}`} onPointerDown={(e) => grab(e, at)}>
          <GripVertical size={14} />
        </button>
      ) : (
        <span className="db-template-grip" />
      )}
      <button className="menu-item" onClick={() => props.onUse(id)}>
        {icon}
        <span className="db-template-name">{label}</span>
        {repeats && (
          <span className="db-template-repeats" title={repeats}>
            <Repeat2 size={14} aria-label={repeats} />
          </span>
        )}
        {props.defaultId === id && <span className="db-template-default">Default</span>}
      </button>
      <button
        className="icon-btn db-template-more"
        title="Template options"
        aria-label="Template options"
        onClick={(e) => props.onMore(id, anchorOf(e.currentTarget))}
      >
        <MoreHorizontal size={14} />
      </button>
    </div>
  );
  return (
    <div>
      <div className="menu-label">Templates for {props.title || "Untitled"}</div>
      <div ref={list}>
        {order.map((i) => {
          const t = props.templates[i]!;
          return item(t.id, t.icon ? <PageIcon icon={t.icon} size={15} /> : <FileText size={15} />, t.title || "Untitled", i, t.repeat ? `Every ${everyText(t.repeat).toLowerCase()}` : undefined);
        })}
      </div>
      {item(null, <FileText size={15} />, "Empty page")}
      <div className="menu-sep" />
      <button className="menu-item" onClick={props.onNew}>
        <Plus size={15} /> New template
      </button>
    </div>
  );
}

function ViewMenu(props: {
  view: DbView;
  /** Its address, when it's one of the database's own. */
  link?: string;
  /** It's shown as a tab, which can be icon or text only. */
  tab: boolean;
  onDuplicate?: () => void;
  onClose: () => void;
  canDelete: boolean;
  onRename: (n: string) => void;
  wrapAll: boolean;
  onWrapAll: (on: boolean) => void;
  onLayout: (type: DbView["type"]) => void;
  subItems: boolean;
  /** Turn sub-items on, or with them on, open their settings. */
  onSubItems: () => void;
  databaseId: string;
  linked: boolean;
  /** The date properties a calendar or timeline can go by. */
  dates: Property[];
  onConfig: (patch: Partial<ViewConfig>) => void;
  /** Open the conditional colors. */
  onColors: () => void;
  dependencies: boolean;
  /** Open their settings, which is where they're turned on too. */
  onDependencies: () => void;
  onDelete: () => void;
}) {
  // A dashboard holds other views and a form asks questions: neither shows rows another way.
  const fixed = props.view.type === "dashboard" || props.view.type === "form";
  const [display, setDisplay] = useTabDisplay(props.view.id);
  const [page, setPage] = useState<"main" | "display" | "date">("main");
  const { type, config } = props.view;
  const [placedBy, by] = type === "map" ? (["placeProperty", "Map by"] as const) : (["dateProperty", `Show ${type} by`] as const);
  if (page === "date")
    return (
      <div>
        <button className="menu-item" onClick={() => setPage("main")}>
          <ArrowLeft size={15} /> {by}
        </button>
        {props.dates.map((p) => (
          <button key={p.id} className="menu-item" role="menuitemradio" aria-checked={p.id === config[placedBy]} onClick={() => props.onConfig({ [placedBy]: p.id })}>
            <PropertyIcon type={p.type} size={15} /> {p.name} {p.id === config[placedBy] && <Check size={14} className="menu-check" />}
          </button>
        ))}
      </div>
    );
  if (page === "display")
    return (
      <div>
        <button className="menu-item" onClick={() => setPage("main")}>
          <ArrowLeft size={15} /> Display as
        </button>
        {(Object.keys(TAB_DISPLAY) as TabDisplay[]).map((d) => (
          <button key={d} className="menu-item" role="menuitemradio" aria-checked={d === display} onClick={() => setDisplay(d)}>
            {TAB_DISPLAY[d]} {d === display && <Check size={14} className="menu-check" />}
          </button>
        ))}
        <div className="db-picker-hint">Only on this device</div>
      </div>
    );
  return (
    <div>
      <input
        className="db-menu-input"
        autoFocus
        defaultValue={props.view.name}
        onBlur={(e) => e.target.value.trim() && e.target.value !== props.view.name && props.onRename(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
      {!fixed && <div className="menu-label">Layout</div>}
      {!fixed && WIDGET_TYPES.map((type) => {
        const Icon = VIEW_ICON[type];
        return (
          <button key={type} className="menu-item" onClick={() => type !== props.view.type && props.onLayout(type)}>
            <Icon size={15} />
            {VIEW_LABEL[type]}
            {type === props.view.type && <Check size={14} className="menu-check" />}
          </button>
        );
      })}
      {!fixed && <div className="menu-sep" />}
      {props.view.type === "table" && (
        <button className="menu-item" role="menuitemcheckbox" aria-checked={props.wrapAll} onClick={() => props.onWrapAll(!props.wrapAll)}>
          <WrapText size={15} /> Wrap all content {props.wrapAll && <Check size={14} className="menu-check" />}
        </button>
      )}
      {(type === "calendar" || type === "timeline" || type === "map") && props.dates.length > 0 && (
        <button className="menu-item" onClick={() => setPage("date")}>
          {type === "map" ? <PropertyIcon type="place" size={15} /> : <CalendarDays size={15} />} {by}
          <span className="db-calc-current">
            {props.dates.find((p) => p.id === config[placedBy])?.name ?? "None"} <ChevronRight size={14} />
          </span>
        </button>
      )}
      {(type === "calendar" || type === "timeline") && !props.linked && config.dateProperty && <FeedButton databaseId={props.databaseId} viewId={props.view.id} />}
      {type === "calendar" && (
        <button className="menu-item" role="menuitemcheckbox" aria-checked={config.showWeekends !== false} onClick={() => props.onConfig({ showWeekends: config.showWeekends === false })}>
          <CalendarRange size={15} /> Show weekends {config.showWeekends !== false && <Check size={14} className="menu-check" />}
        </button>
      )}
      {!fixed && type !== "chart" && (
        <button className="menu-item" onClick={props.onColors}>
          <PaintBucket size={15} /> Conditional color
          <span className="db-calc-current">
            {config.colorRules?.length || ""} <ChevronRight size={14} />
          </span>
        </button>
      )}
      <button className="menu-item" onClick={props.onSubItems}>
        <ListTree size={15} /> {props.subItems ? "Sub-items" : "Turn on sub-items"}
        {props.subItems && <ChevronRight size={14} className="menu-check" />}
      </button>
      <button className="menu-item" onClick={props.onDependencies}>
        <Workflow size={15} /> {props.dependencies ? "Dependencies" : "Turn on dependencies"}
        <ChevronRight size={14} className="menu-check" />
      </button>
      <div className="menu-sep" />
      {props.tab && (
        <button className="menu-item" onClick={() => setPage("display")}>
          <PanelTop size={15} /> Display as
          <span className="db-calc-current">
            {TAB_DISPLAY[display]} <ChevronRight size={14} />
          </span>
        </button>
      )}
      {props.link && (
        <button
          className="menu-item"
          onClick={() => {
            props.onClose();
            copyText(props.link!);
          }}
        >
          <LinkIcon size={15} /> Copy link to view
        </button>
      )}
      {props.onDuplicate && (
        <button className="menu-item" onClick={props.onDuplicate}>
          <Copy size={15} /> Duplicate view
        </button>
      )}
      {props.canDelete && (
        <button className="menu-item danger" onClick={props.onDelete}>
          <Trash2 size={15} /> Delete view
        </button>
      )}
    </div>
  );
}

// ── Board ────────────────────────────────────────────────────────────────────

/** A drop zone on a board with sub-groups: its column, and which sub-group's part of it. */
const cellKey = (column: string, sub: string) => `${sub}\u0000${column}`;
const cellOf = (group: string | null) => {
  const [a, b] = (group ?? NO_GROUP).split("\u0000") as [string, string | undefined];
  return b === undefined ? { column: a, sub: NO_GROUP } : { column: b, sub: a };
};

function BoardView(props: {
  tint: RowTint;
  drag: RowDrag;
  view: DbView;
  handle: DatabaseHandle;
  rows: Row[];
  properties: Property[];
  members: User[];
  links: LinkContext;
  ws: Workspace;
  /** The grouping property, when the board's groupBy is one that can group. */
  group?: Property;
  /** Every column, hidden ones flagged. */
  groups: TableGroup<Row>[] | null;
  /** The second property the board splits by, and its groups. */
  subGroup?: Property;
  subGroups: TableGroup<Row>[] | null;
  onHideSubGroup: (key: string, hide: boolean) => void;
  onCollapsed: (keys: string[]) => void;
  onOpen: (id: string) => void;
  onNew: (values?: Record<string, PropertyValue>) => Promise<Page | undefined>;
  onGroupBy: (id: string) => void;
  onHideGroup: (key: string, hide: boolean) => void;
  title: Property;
  onColumnCalculation: (value: ViewConfig["columnCalculation"]) => void;
}) {
  const { drag } = props;
  const [showHidden, setShowHidden] = useState(false);
  const [showHiddenSubs, setShowHiddenSubs] = useState(false);
  const { group, groups } = props;
  const settings = settingsOf(props.view.config);
  const groupable = props.properties.filter((p) => isGroupable(p.type));

  if (!group || !groups)
    return (
      <div className="db-board-empty">
        <p className="dim">Group this board by a property: a status, select, person, date, checkbox…</p>
        {groupable.map((p) => (
          <button key={p.id} className="ghost-btn" onClick={() => props.onGroupBy(p.id)}>
            <PropertyIcon type={p.type} /> {p.name}
          </button>
        ))}
        {!groupable.some((p) => isSingleChoice(p.type)) && (
          <button
            className="ghost-btn"
            onClick={async () => {
              const p = await props.handle.addProperty("status", "Status");
              if (p) props.onGroupBy(p.id);
            }}
          >
            <Plus size={14} /> Add a Status property
          </button>
        )}
      </div>
    );

  const { subGroup, subGroups } = props;
  const shownProps = cardProperties(props.properties, props.view.config.hidden, group.id).filter((p) => p.id !== subGroup?.id);
  const hidden = groups.filter((g) => g.hidden);
  const shown = groups.filter((g) => !g.hidden);

  // "Color columns": the column takes its option's (or status group's) color.
  const tint = (col: TableGroup<Row>) => {
    const color = settings.colorColumns ? (col.option?.color ?? STATUS_GROUPS.find((g) => g.id === col.statusGroup)?.color) : undefined;
    return color && color !== "default" ? ` is-tinted c-${color}` : "";
  };
  const isOver = (key: string) => (drag.dragging && drag.spot?.group === key && drag.spot.group !== drag.dragging.group ? " is-over" : "");
  const head = (col: TableGroup<Row>) => (
    <div className="db-col-head">
      <GroupLabel group={col} prop={group} members={props.members} links={props.links} />
      <ColumnCount
        rows={col.rows}
        all={[props.title, ...props.properties]}
        value={props.view.config.columnCalculation}
        onChange={props.onColumnCalculation}
      />
      <span className="db-group-actions">
        <button className="icon-btn" title="Hide group" onClick={() => props.onHideGroup(col.key, true)}>
          <EyeOff size={14} />
        </button>
      </span>
    </div>
  );
  /** A column's cards (or one sub-group's of them), and its "+ New page". */
  const cards = (rows: Row[], col: TableGroup<Row>, sub?: TableGroup<Row>) => {
    const key = sub ? cellKey(col.key, sub.key) : col.key;
    const values: Record<string, PropertyValue> = {};
    const seed = groupSeed(group, col.key, settings);
    if (seed !== undefined) values[group.id] = seed;
    const subSeed = sub && subGroup ? groupSeed(subGroup, sub.key, subConfig(props.view.config).groupSettings) : undefined;
    if (subSeed !== undefined && subGroup) values[subGroup.id] = subSeed;
    return (
      <>
        {rows.map((row) => {
          const item = { rowId: row.id, group: key };
          return (
            <div
              key={row.id}
              className={`db-card${props.tint(row)} ${drag.dropClass(row.id, key)}`}
              {...drag.rowAttrs(item)}
              {...drag.gripProps(item)}
              {...drag.touchProps(item)}
              onClick={() => props.onOpen(row.id)}
            >
              <div className="db-card-title">
                {row.icon && (
                  <span className="db-row-icon">
                    <PageIcon icon={row.icon} size={15} />
                  </span>
                )}
                {pageTitle(row)}
              </div>
              {shownProps.map((p) =>
                !showsOnCard(p, row.values[p.id]) ? null : (
                  <div key={p.id} className="db-card-prop">
                    <ValueView prop={p} value={row.values[p.id]} members={props.members} links={props.links} rowId={row.id} />
                  </div>
                ),
              )}
            </div>
          );
        })}
        <button className="db-new-row" onClick={() => void props.onNew(Object.keys(values).length ? values : undefined)}>
          <Plus size={14} /> New page
        </button>
      </>
    );
  };
  const hiddenColumns = hidden.length > 0 && (
    <div className="db-col db-col-hidden">
      <button className="ghost-btn" onClick={() => setShowHidden(!showHidden)}>
        <ChevronRight size={14} className={`db-hidden-caret${showHidden ? " is-open" : ""}`} />
        Hidden groups · {hidden.length}
      </button>
      {showHidden &&
        hidden.map((g) => (
          <button key={g.key} className="menu-item" title="Show group" onClick={() => props.onHideGroup(g.key, false)}>
            <GroupLabel group={g} prop={group} members={props.members} links={props.links} />
            <span className="db-count">{g.rows.length}</span>
          </button>
        ))}
    </div>
  );

  if (!subGroup || !subGroups)
    return (
      <div className="db-board">
        {shown.map((col) => (
          <div key={col.key} className={`db-col${tint(col)}${isOver(col.key)}`} {...drag.groupAttrs(col.key)}>
            {head(col)}
            {cards(col.rows, col)}
          </div>
        ))}
        {hiddenColumns}
      </div>
    );

  // Sub-groups: the columns' names once on top, then a row of cards per sub-group under a header that folds it.
  const collapsed = props.view.config.collapsedSubGroups ?? [];
  const section = (sub: TableGroup<Row>) => {
    const open = !collapsed.includes(sub.key);
    const inSub = new Set(sub.rows);
    return (
      <section key={sub.key} className={`db-subgroup${sub.hidden ? " is-hidden" : ""}`}>
        <div className="db-group-head">
          <button
            className="icon-btn db-group-caret"
            aria-expanded={open}
            title={open ? "Collapse group" : "Expand group"}
            onClick={() => props.onCollapsed(open ? [...collapsed, sub.key] : collapsed.filter((k) => k !== sub.key))}
          >
            <ChevronRight size={15} className={open ? "is-open" : ""} />
          </button>
          <GroupLabel group={sub} prop={subGroup} members={props.members} links={props.links} />
          <span className="db-count">{sub.rows.length}</span>
          <span className="db-group-actions">
            <button className="icon-btn" title={sub.hidden ? "Show group" : "Hide group"} onClick={() => props.onHideSubGroup(sub.key, !sub.hidden)}>
              {sub.hidden ? <Eye size={14} /> : <EyeOff size={14} />}
            </button>
          </span>
        </div>
        {open && (
          <div className="db-board-row">
            {shown.map((col) => {
              const key = cellKey(col.key, sub.key);
              return (
                <div key={col.key} className={`db-col${tint(col)}${isOver(key)}`} {...drag.groupAttrs(key)}>
                  {cards(col.rows.filter((r) => inSub.has(r)), col, sub)}
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  };
  const hiddenSubs = subGroups.filter((g) => g.hidden);
  return (
    <div className="db-board has-subgroups">
      <div className="db-board-row">
        {shown.map((col) => (
          <div key={col.key} className={`db-col${tint(col)}`}>
            {head(col)}
          </div>
        ))}
        {hiddenColumns}
      </div>
      {subGroups.filter((g) => !g.hidden).map(section)}
      {hiddenSubs.length > 0 && (
        <div className="db-hidden-groups">
          <button className="ghost-btn" onClick={() => setShowHiddenSubs(!showHiddenSubs)}>
            <ChevronRight size={14} className={`db-hidden-caret${showHiddenSubs ? " is-open" : ""}`} />
            {hiddenSubs.length} hidden {hiddenSubs.length === 1 ? "sub-group" : "sub-groups"}
          </button>
          {showHiddenSubs && hiddenSubs.map(section)}
        </div>
      )}
    </div>
  );
}

// ── Row page properties ──────────────────────────────────────────────────────
// A row opened as a page shows its database's properties under the title.

export function RowProperties(props: { row: Page; ws: Workspace; onNavigate: (path: string) => void }) {
  const { row, ws, onNavigate } = props;
  const handle = useDatabase(row.parentId!, ws);
  const { data } = handle;
  const [adding, setAdding] = useState<Anchor | null>(null);
  const links = useMemo(() => makeLinkContext(ws.pages, (id) => onNavigate(`/p/${id}`)), [ws.pages, onNavigate]);
  if (!data) return null;
  const values = data.values[row.id] ?? {};
  return (
    <div className="db-row-props">
      {data.properties.map((p) => (
        <div key={p.id} className="db-row-prop">
          <span className="db-row-prop-name">
            <PropertyIcon type={p.type} /> {p.name}
            {p.description && <InfoTip text={p.description} />}
          </span>
          <PropertyCell
            className="db-row-prop-value"
            prop={p}
            value={values[p.id]}
            members={ws.members}
            links={links}
            pageId={row.id}
            rowId={row.id}
            onChange={(v) => handle.setValue(row.id, p.id, v)}
            remind={handle.data?.reminders?.[row.id]?.[p.id]}
            onRemind={(r) => handle.setReminder(row.id, p.id, r)}
            onCreateOption={async (name) => {
              const updated = await handle.updateProperty(p.id, { options: [...p.options, { id: "", name }] });
              return updated?.options.find((o) => o.name.toLowerCase() === name.toLowerCase());
            }}
          />
        </div>
      ))}
      <button className="ghost-btn" onClick={(e) => setAdding(anchorOf(e.currentTarget))}>
        <Plus size={14} /> Add a property
      </button>
      {adding && (
        <Popover anchor={adding} onClose={() => setAdding(null)} width={340} sheet>
          <AddPropertyMenu handle={handle} links={links} properties={data.properties} onClose={() => setAdding(null)} />
        </Popover>
      )}
    </div>
  );
}
