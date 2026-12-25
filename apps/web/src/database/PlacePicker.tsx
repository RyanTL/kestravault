import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { ArrowUpRight, LocateFixed, MapPin, PenLine, X } from "lucide-react";
import type { PropertyValue } from "../api";
import { hasPoint, mapsLink, placeText, pointText, readPlace, type Place } from "../../shared/place.ts";
import { canLocate, currentPlace, mapSettings, onApple, searchPlaces } from "./places";

const MapCanvas = lazy(() => import("./MapCanvas"));

// ── Picking a place ──────────────────────────────────────────────────────────
// Place editor: search for a location or take the current one; the
// place picked shows with its address and a small map. The server does the
// search (server/places.ts). Without it, a place can still be given as
// coordinates or kept as the words typed.

/** Typing rests this long before it's searched. */
const REST = 350;

export function PlacePicker(props: { value: PropertyValue | undefined; onChange: (value: PropertyValue | null) => void }) {
  const [stored, setStored] = useState(typeof props.value === "string" ? props.value : "");
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ query: string; places: Place[]; problem?: string } | null>(null);
  const [locating, setLocating] = useState<"no" | "yes" | "failed">("no");
  const [at, setAt] = useState(0);
  const [canSearch, setCanSearch] = useState(true);
  const place = useMemo(() => readPlace(stored), [stored]);
  const q = query.trim();
  const typed = useMemo(() => readPlace(q), [q]);
  const isPoint = hasPoint(typed);

  useEffect(() => void mapSettings().then((s) => setCanSearch(s.search), () => {}), []);
  useEffect(() => {
    if (q.length < 3 || isPoint || !canSearch) return;
    let gone = false;
    const timer = setTimeout(() => {
      searchPlaces(q, place).then(
        (places) => !gone && setFound({ query: q, places }),
        (err: unknown) => !gone && setFound({ query: q, places: [], problem: err instanceof Error ? err.message : "Places can't be looked up right now." }),
      );
    }, REST);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [q, isPoint, canSearch, place]);

  const save = (p: Partial<Place> | null) => {
    const text = p ? placeText(p) : null;
    setStored(text ?? "");
    setQuery("");
    setFound(null);
    setAt(0);
    props.onChange(text);
  };
  const locate = async () => {
    setLocating("yes");
    try {
      save(await currentPlace());
      setLocating("no");
    } catch {
      setLocating("failed");
    }
  };

  const results = q.length >= 3 && !isPoint ? (found?.places ?? []) : [];
  const waiting = canSearch && q.length >= 3 && !isPoint && found?.query !== q;
  const rows: { key: string; icon: React.ReactNode; name: string; hint?: string; pick: () => void }[] = [
    ...(!q && canLocate() ? [{ key: "here", icon: <LocateFixed size={16} />, name: locating === "yes" ? "Finding where you are…" : "Current location", pick: () => void locate() }] : []),
    ...(isPoint ? [{ key: "point", icon: <MapPin size={16} />, name: typed.name || pointText(typed.lat, typed.lon), hint: typed.name ? pointText(typed.lat, typed.lon) : "Coordinates", pick: () => save(typed) }] : []),
    ...results.map((p, i) => ({ key: `${i}`, icon: <MapPin size={16} />, name: p.name, hint: p.address, pick: () => save(p) })),
    ...(q && !isPoint && !waiting ? [{ key: "words", icon: <PenLine size={16} />, name: `Use “${q}”`, hint: "Without a pin on the map", pick: () => save({ name: "", address: "", ...typed, lat: null, lon: null }) }] : []),
  ];
  const now = Math.min(at, rows.length - 1);

  return (
    <div className="db-place">
      {place && (
        <div className="db-place-now">
          <MapPin size={16} />
          <div className="db-place-words">
            <div>{place.name || (hasPoint(place) ? pointText(place.lat, place.lon) : "")}</div>
            {place.address && <div className="dim">{place.address}</div>}
          </div>
          <a className="icon-btn" href={mapsLink(place, onApple())} target="_blank" rel="noopener noreferrer" title="Open in maps" aria-label="Open in maps">
            <ArrowUpRight size={15} />
          </a>
          <button className="icon-btn" title="Clear" aria-label="Clear" onClick={() => save(null)}>
            <X size={15} />
          </button>
        </div>
      )}
      <input
        className="db-menu-input"
        autoFocus
        aria-label="Search for a location"
        placeholder={place ? "Change it…" : "Search for a location…"}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setAt(0);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setAt((now + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % Math.max(1, rows.length));
          } else if (e.key === "Enter" && q) {
            e.preventDefault();
            rows[now]?.pick();
          }
        }}
      />
      <div className="db-picker-list">
        {rows.map((r, i) => (
          <button key={r.key} className={`menu-item db-place-row${i === now && q ? " is-active" : ""}`} onPointerMove={() => setAt(i)} onClick={r.pick}>
            {r.icon}
            <span className="db-place-words">
              <span>{r.name}</span>
              {r.hint && <span className="dim">{r.hint}</span>}
            </span>
          </button>
        ))}
      </div>
      {waiting && !results.length && <div className="db-picker-hint">Searching…</div>}
      {q && !waiting && found?.problem && <div className="db-picker-hint">{found.problem}</div>}
      {q && !waiting && !found?.problem && canSearch && q.length >= 3 && !isPoint && !results.length && <div className="db-picker-hint">No places found</div>}
      {locating === "failed" && <div className="db-picker-hint">This device didn't say where it is. Check that it may use your location.</div>}
      {!q && hasPoint(place) && (
        <div className="db-place-map">
          <Suspense fallback={null}>
            <MapCanvas still points={[{ id: "here", lat: place.lat, lon: place.lon }]} label={() => place.name} pin={() => <span className="db-pin"><span className="db-pin-in"><span className="db-pin-dot" /></span></span>} />
          </Suspense>
        </div>
      )}
    </div>
  );
}
