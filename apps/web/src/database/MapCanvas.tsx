import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { Map as LibreMap, Marker, setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { boundsOf, groupPins, type MapPoint, type PinGroup } from "./mapCluster";
import { mapSettings } from "./places";

// ── The map itself ───────────────────────────────────────────────────────────
// MapLibre and everything that touches it, loaded only once a map is shown
// (MapView, and the small one in a place's editor). The map's drawings come
// from the server's KV_MAP_STYLE, or OpenFreeMap; pins are ours.

setWorkerUrl(workerUrl);

/** One pin alone is shown this close. */
const CLOSE = 13;
const theme = (): "light" | "dark" => (document.documentElement.dataset.theme === "light" ? "light" : "dark");

export interface MapHandle {
  zoom: (by: 1 | -1) => void;
  /** Show every pin. */
  fit: () => void;
}

export default function MapCanvas(props: {
  ref?: Ref<MapHandle>;
  points: MapPoint[];
  /** What a pin looks like, for the rows it stands for. */
  pin: (ids: string[]) => ReactNode;
  /** What opens over a pin that's pointed at, or tapped. */
  card?: (ids: string[]) => ReactNode;
  label: (ids: string[]) => string;
  /** One row's pin was clicked. */
  onOpen?: (id: string) => void;
  /** Only a picture: it can't be moved. */
  still?: boolean;
  /** Scrolling over it scrolls the page, and moves the map with ⌘ or two fingers. */
  cooperative?: boolean;
}) {
  const { points, still, cooperative } = props;
  const box = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<LibreMap | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [active, setActive] = useState<{ key: string; below: boolean; shift: number; pinned: boolean } | null>(null);
  const latest = useRef(points);
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const show = useCallback((m: LibreMap, list: { lat: number; lon: number }[], animate: boolean) => {
    const bounds = boundsOf(list);
    if (!bounds) return;
    const small = Math.min(m.getContainer().clientWidth, m.getContainer().clientHeight) < 260;
    m.fitBounds(bounds, { padding: small ? 24 : { top: 76, bottom: 44, left: 48, right: 56 }, maxZoom: CLOSE, animate });
  }, []);

  useEffect(() => {
    let gone = false;
    let made: LibreMap | null = null;
    const look = new MutationObserver(() => void mapSettings().then((s) => !gone && s.styles && made?.setStyle(s.styles[theme()])));
    void mapSettings()
      .then(({ styles }) => {
        if (gone || !box.current) return;
        if (!styles) return setFailed("Maps are turned off on this server.");
        const m = new LibreMap({
          container: box.current,
          style: styles[theme()],
          center: [0, 20],
          zoom: 1,
          maxPitch: 0,
          dragRotate: false,
          touchPitch: false,
          interactive: !still,
          cooperativeGestures: !still && !!cooperative,
          attributionControl: { compact: true },
        });
        made = m;
        m.touchZoomRotate.disableRotation();
        m.keyboard.disableRotation();
        show(m, latest.current, false);
        let drawn = false;
        m.once("style.load", () => {
          drawn = true;
        });
        // On a small picture the credits fold to their ⓘ. (On a map they do when it's moved.)
        if (still) m.once("idle", () => box.current?.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show"));
        m.on("error", () => void (!drawn && !gone && setFailed("The map didn't load. It needs a connection.")));
        m.on("moveend", () => setZoom(m.getZoom()));
        m.on("movestart", (e) => void (e.originalEvent && setActive(null)));
        m.on("click", (e) => void (!(e.originalEvent.target as Element).closest(".db-map-pin") && setActive(null)));
        setZoom(m.getZoom());
        setMap(m);
        look.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      })
      .catch(() => void (!gone && setFailed("The map didn't load. It needs a connection.")));
    return () => {
      gone = true;
      look.disconnect();
      clearTimeout(leaving.current);
      setMap(null);
      made?.remove();
    };
  }, [still, cooperative, tries, show]);

  // The first pins, and one added out of sight, bring the map to them.
  useEffect(() => {
    const before = new Set(latest.current.map((p) => p.id));
    const first = !latest.current.length;
    latest.current = points;
    if (!map) return;
    const fresh = points.filter((p) => !before.has(p.id));
    if (first || (still && points.length)) show(map, points, !first);
    else if (fresh.some((p) => !map.getBounds().contains([p.lon, p.lat]))) show(map, points, true);
  }, [map, points, still, show]);

  useImperativeHandle(
    props.ref,
    () => ({
      zoom: (by) => void (by > 0 ? map?.zoomIn() : map?.zoomOut()),
      fit: () => void (map && show(map, latest.current, true)),
    }),
    [map, show],
  );

  const groups = useMemo(() => groupPins(points, zoom), [points, zoom]);
  const point = (g: PinGroup, key: string, pinned: boolean) => {
    clearTimeout(leaving.current);
    if (!map || !props.card) return;
    const at = map.project([g.lon, g.lat]);
    const width = map.getContainer().clientWidth;
    const half = 130;
    // Kept inside the map: under the pin near its top, and over to the side near an edge.
    const shift = width < half * 2 ? width / 2 - at.x : Math.max(half + 6, Math.min(width - half - 6, at.x)) - at.x;
    setActive({ key, below: at.y < 210, shift, pinned });
  };
  const closer = (g: PinGroup) => {
    if (!map) return;
    setActive(null);
    const mine = points.filter((p) => g.ids.includes(p.id));
    const bounds = boundsOf(mine);
    if (bounds) map.fitBounds(bounds, { padding: 80, maxZoom: Math.min(18, map.getZoom() + 4) });
  };

  if (failed)
    return (
      <div key="failed" className="db-map-failed">
        <p>{failed}</p>
        {!failed.includes("off") && (
          <button
            className="btn btn-outline"
            onClick={() => {
              setFailed(null);
              setTries((n) => n + 1);
            }}
          >
            Try again
          </button>
        )}
      </div>
    );
  return (
    <>
      {/* Its own element: MapLibre fills it, so it can't be reused for the message above. */}
      <div key="canvas" ref={box} className="db-map-canvas" />
      {map &&
        groups.map((g) => {
          const key = g.ids[0]!;
          const on = active?.key === key;
          const several = g.ids.length > 1;
          return (
            <Pin key={key} map={map} lat={g.lat} lon={g.lon} raised={on}>
              <div
                className="db-map-pin-in"
                onPointerEnter={(e) => e.pointerType === "mouse" && !(active?.pinned && on) && point(g, key, false)}
                onPointerLeave={(e) => {
                  if (e.pointerType !== "mouse" || active?.pinned) return;
                  leaving.current = setTimeout(() => setActive((a) => (a?.key === key && !a.pinned ? null : a)), 120);
                }}
              >
                {still ? (
                  props.pin(g.ids)
                ) : (
                  <button
                    className="db-map-pin-btn"
                    aria-label={props.label(g.ids)}
                    onClick={() => {
                      const touch = matchMedia("(hover: none)").matches;
                      if (several && !g.same) return closer(g);
                      if (several || (touch && !on)) return point(g, key, true);
                      props.onOpen?.(key);
                    }}
                  >
                    {props.pin(g.ids)}
                  </button>
                )}
                {on && props.card && (
                  <div className={`db-map-card-at${active.below ? " is-below" : ""}`} style={{ marginLeft: active.shift }}>
                    {props.card(g.ids)}
                  </div>
                )}
              </div>
            </Pin>
          );
        })}
    </>
  );
}

/** A React element held at a point of the map. */
function Pin(props: { map: LibreMap; lat: number; lon: number; raised: boolean; children: ReactNode }) {
  const { map, lat, lon, raised } = props;
  const [el] = useState(() => Object.assign(document.createElement("div"), { className: "db-map-pin" }));
  useEffect(() => {
    const marker = new Marker({ element: el, anchor: "bottom" }).setLngLat([lon, lat]).addTo(map);
    // The button inside says what it is.
    el.removeAttribute("aria-label");
    el.removeAttribute("role");
    el.removeAttribute("tabindex");
    return () => void marker.remove();
  }, [map, el, lat, lon]);
  useEffect(() => void el.classList.toggle("is-raised", raised), [el, raised]);
  return createPortal(props.children, el);
}
