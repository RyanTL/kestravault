import { Suspense, lazy, useMemo, useRef, useState } from "react";
import { LocateFixed, MapPinOff, Minus, Plus } from "lucide-react";
import type { DbView, Property, User, ViewConfig } from "../api";
import { hasPoint, readPlace } from "../../shared/place.ts";
import { PageIcon } from "../components/PageIcon";
import { cardProperties, showsOnCard } from "./cards";
import { Popover, PropertyIcon, ValueView, anchorOf, type Anchor } from "./cells";
import type { MapHandle } from "./MapCanvas";
import type { MapPoint } from "./mapCluster";
import type { Row } from "./query";
import type { LinkContext } from "./relation";
import type { RowTint } from "./rowTint";
import type { DatabaseHandle } from "./useDatabase";

const MapCanvas = lazy(() => import("./MapCanvas"));

// ── Map ──────────────────────────────────────────────────────────────────────
// map view: a pin for each row where its Place property says. Point at
// a pin for the row's properties, click it to open the row. Rows without a
// place wait in "No place".

/** Rows named on a card, when several share a spot. */
const NAMED = 6;

export function MapView(props: {
  view: DbView;
  handle: DatabaseHandle;
  rows: Row[];
  properties: Property[];
  members: User[];
  links: LinkContext;
  tint: RowTint;
  /** In a page, scrolling over the map scrolls the page. */
  inline: boolean;
  /** The most it may take, in pixels (a dashboard's widget). */
  height?: number;
  onOpen: (id: string) => void;
  onConfig: (patch: Partial<ViewConfig>) => void;
}) {
  const { rows, properties, view } = props;
  const map = useRef<MapHandle>(null);
  const [placeless, setPlaceless] = useState<Anchor | null>(null);
  const [query, setQuery] = useState("");
  const prop = properties.find((p) => p.id === view.config.placeProperty && p.type === "place");
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const points = useMemo(
    () =>
      rows.flatMap((r): MapPoint[] => {
        const place = prop && readPlace(r.values[prop.id]);
        return place && hasPoint(place) ? [{ id: r.id, lat: place.lat, lon: place.lon }] : [];
      }),
    [rows, prop],
  );

  if (!prop) {
    const places = properties.filter((p) => p.type === "place");
    return (
      <div className="db-board-empty">
        <p className="dim">Put this map's rows where a place property says.</p>
        {places.map((p) => (
          <button key={p.id} className="ghost-btn" onClick={() => props.onConfig({ placeProperty: p.id })}>
            <PropertyIcon type="place" /> {p.name}
          </button>
        ))}
        {!places.length && (
          <button
            className="ghost-btn"
            onClick={async () => {
              const p = await props.handle.addProperty("place", "Place");
              if (p) props.onConfig({ placeProperty: p.id });
            }}
          >
            <Plus size={14} /> Add a Place property
          </button>
        )}
      </div>
    );
  }

  const on = new Set(points.map((p) => p.id));
  const without = rows.filter((r) => !on.has(r.id));
  const found = without.filter((r) => (r.title || "Untitled").toLowerCase().includes(query.trim().toLowerCase()));
  const shown = cardProperties(properties, view.config.hidden);
  const name = (r: Row) => <span className={r.title ? "" : "db-untitled"}>{r.title || "Untitled"}</span>;
  const card = (ids: string[]) => {
    const list = ids.flatMap((id) => byId.get(id) ?? []);
    if (list.length > 1)
      return (
        <div className="db-map-card">
          {list.slice(0, NAMED).map((r) => (
            <button key={r.id} className="menu-item" onClick={() => props.onOpen(r.id)}>
              {r.icon && <PageIcon icon={r.icon} size={15} />} {name(r)}
            </button>
          ))}
          {list.length > NAMED && <div className="db-picker-hint">{list.length - NAMED} more here</div>}
        </div>
      );
    const row = list[0];
    if (!row) return null;
    const values = shown.filter((p) => showsOnCard(p, row.values[p.id]));
    return (
      <div className="db-map-card is-row" onClick={() => props.onOpen(row.id)}>
        <div className="db-map-card-title">
          {row.icon && <PageIcon icon={row.icon} size={16} />} {name(row)}
        </div>
        {values.map((p) => (
          <div key={p.id} className="db-map-card-prop" title={p.name}>
            <ValueView prop={p} value={row.values[p.id]} members={props.members} links={props.links} rowId={row.id} />
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="db-map" style={props.height ? { height: props.height } : undefined}>
      <Suspense fallback={null}>
        <MapCanvas
          ref={map}
          points={points}
          cooperative={props.inline}
          onOpen={props.onOpen}
          label={(ids) => (ids.length > 1 ? `${ids.length} pages here` : byId.get(ids[0]!)?.title || "Untitled")}
          card={card}
          pin={(ids) => {
            const row = byId.get(ids[0]!);
            if (ids.length > 1) return <span className="db-pin is-many">{ids.length}</span>;
            return (
              <span className={`db-pin${row?.icon ? " has-icon" : ""}${row ? props.tint(row) : ""}`}>
                <span className="db-pin-in">{row?.icon ? <PageIcon icon={row.icon} size={14} /> : <span className="db-pin-dot" />}</span>
              </span>
            );
          }}
        />
      </Suspense>
      {without.length > 0 && (
        <button className="db-map-none" onClick={(e) => setPlaceless(anchorOf(e.currentTarget))}>
          <MapPinOff size={14} /> No {prop.name.toLowerCase()} ({without.length})
        </button>
      )}
      <div className="db-map-tools" role="group" aria-label="Map">
        <button title="Show every pin" aria-label="Show every pin" disabled={!points.length} onClick={() => map.current?.fit()}>
          <LocateFixed size={16} />
        </button>
        <button title="Closer" aria-label="Closer" onClick={() => map.current?.zoom(1)}>
          <Plus size={16} />
        </button>
        <button title="Farther" aria-label="Farther" onClick={() => map.current?.zoom(-1)}>
          <Minus size={16} />
        </button>
      </div>
      {placeless && (
        <Popover
          anchor={{ ...placeless, width: undefined }}
          onClose={() => {
            setPlaceless(null);
            setQuery("");
          }}
          width={280}
        >
          <input className="db-menu-input" autoFocus placeholder="Search…" aria-label="Search pages without a place" value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="db-picker-list">
            {found.map((r) => (
              <button
                key={r.id}
                className="menu-item"
                onClick={() => {
                  setPlaceless(null);
                  setQuery("");
                  props.onOpen(r.id);
                }}
              >
                {r.icon && <PageIcon icon={r.icon} size={15} />} {name(r)}
              </button>
            ))}
            {!found.length && <div className="db-picker-hint">Nothing found</div>}
          </div>
        </Popover>
      )}
    </div>
  );
}
