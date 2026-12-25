// ── Places ───────────────────────────────────────────────────────────────────
// A Place property's value: somewhere with a name, an address and a point on
// the map. It's kept as one line of text, "18.4655,-66.1057 Name<tab>Address",
// so it travels like any other value; without a point it's the words alone
// (typed by hand, or from a file). Both server and client load this file.

export interface Place {
  name: string;
  address: string;
  /** Null for a place that was only written down: it has no pin. */
  lat: number | null;
  lon: number | null;
}

export const MAX_PLACE_TEXT = 500;

const POINT = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/;
const tidy = (s: unknown): string => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, MAX_PLACE_TEXT) : "");
/** Six decimals are about 10 cm. */
const round = (n: number): number => Math.round(n * 1e6) / 1e6;

export const isPoint = (lat: unknown, lon: unknown): boolean =>
  typeof lat === "number" && typeof lon === "number" && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

/** A place as it's stored, or null when there's nothing to it. */
export function placeText(p: Partial<Place>): string | null {
  const at = isPoint(p.lat, p.lon) ? `${round(p.lat!)},${round(p.lon!)}` : "";
  const name = tidy(p.name);
  const address = tidy(p.address);
  // One of the two is the name; "Paris, Paris, France" says it once.
  const rest = address.startsWith(`${name}, `) ? address.slice(name.length + 2) : address;
  const words = [name || address, name && rest !== name ? rest : ""];
  const text = words[0] ? (words[1] ? `${words[0]}\t${words[1]}` : words[0]) : "";
  if (!at) return text || null;
  return text ? `${at} ${text}` : at;
}

/** "Paris, Île-de-France, France" as a name and the rest. */
function split(words: string): { name: string; address: string } {
  const tab = words.indexOf("\t");
  const cut = tab >= 0 ? tab : words.indexOf(",");
  return cut < 0 ? { name: tidy(words), address: "" } : { name: tidy(words.slice(0, cut)), address: tidy(words.slice(cut + 1)) };
}

/**
 * A place from its stored text, or from how people write one: "18.46, -66.1",
 * "Eiffel Tower, Paris (48.85826, 2.2945)", or only words.
 */
export function readPlace(value: unknown): Place | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const first = POINT.exec(value);
  if (first && isPoint(Number(first[1]), Number(first[2])) && /^($|\s)/.test(value.slice(first[0].length))) {
    return { lat: Number(first[1]), lon: Number(first[2]), ...split(value.slice(first[0].length)) };
  }
  const last = /\(([^()]*)\)\s*$/.exec(value);
  const point = last && POINT.exec(last[1]!);
  if (point && point[0].trim() === last![1]!.trim() && isPoint(Number(point[1]), Number(point[2])))
    return { lat: Number(point[1]), lon: Number(point[2]), ...split(value.slice(0, last!.index)) };
  return { lat: null, lon: null, ...split(value) };
}

/** Whether a place has a point on the map. */
export const hasPoint = (p: Place | null): p is Place & { lat: number; lon: number } => !!p && p.lat !== null && p.lon !== null;

/** A point as people read it. */
export const pointText = (lat: number, lon: number): string => `${round(lat).toFixed(5)}, ${round(lon).toFixed(5)}`;

/** A stored place in words: "Eiffel Tower, 5 Avenue Anatole France, Paris"; its point when it has no name. */
export function placeLabel(value: unknown): string {
  const p = readPlace(value);
  if (!p) return "";
  return [p.name, p.address].filter(Boolean).join(", ") || (hasPoint(p) ? pointText(p.lat, p.lon) : "");
}

/** A stored place for a file, with its point, so it comes back in as it left. */
export function placeWithPoint(value: unknown): string {
  const p = readPlace(value);
  if (!p) return "";
  const words = [p.name, p.address].filter(Boolean).join(", ");
  if (!hasPoint(p)) return words;
  return words ? `${words} (${p.lat}, ${p.lon})` : `${p.lat}, ${p.lon}`;
}

/** Where a place opens outside: Apple's maps on its devices, OpenStreetMap elsewhere. */
export function mapsLink(p: Place, apple: boolean): string {
  const words = encodeURIComponent([p.name, p.address].filter(Boolean).join(", "));
  if (apple) return `https://maps.apple.com/?${hasPoint(p) ? `ll=${p.lat},${p.lon}&` : ""}q=${words || encodeURIComponent(`${p.lat},${p.lon}`)}`;
  return hasPoint(p) ? `https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lon}#map=16/${p.lat}/${p.lon}` : `https://www.openstreetmap.org/search?query=${words}`;
}
