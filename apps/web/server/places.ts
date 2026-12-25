import { isPoint, type Place } from "../shared/place.ts";
import { fetchPublic, type FetchDeps } from "./publicFetch.ts";

// ── Finding places ───────────────────────────────────────────────────────────
// A Place property's search. The words go from this server (not from the
// person's device) to Photon, a search engine over OpenStreetMap that needs no
// account; answers are kept a while, so typing the same thing twice asks once.
// Its public server is for light use: a busy workspace runs its own and names
// it in KV_GEOCODER. "off" there turns the search off, and places can still be
// typed or given as coordinates.

const PUBLIC = "https://photon.komoot.io";
const MAX_QUERY = 200;
const RESULTS = 6;
const KEEP_MS = 24 * 60 * 60 * 1000;
const KEEP = 500;
/** What Photon has names in; other languages get the local ones. */
const LANGUAGES = new Set(["en", "de", "fr"]);
/** At most this many questions a second go out, whoever asks. */
const PER_SECOND = 5;

export class PlaceError extends Error {
  status: 400 | 429 | 502 | 503;
  constructor(message: string, status: 400 | 429 | 502 | 503) {
    super(message);
    this.status = status;
  }
}

export const geocoder = (): string | null => {
  const set = (process.env.KV_GEOCODER ?? "").trim();
  return /^(off|none|false|0)$/i.test(set) ? null : (set || PUBLIC).replace(/\/+$/, "");
};

/** The maps a browser draws: MapLibre styles for light and dark. OpenFreeMap's need no account; KV_MAP_STYLE can name others ("light address, dark address"). */
export function mapStyles(): { light: string; dark: string } | null {
  const set = (process.env.KV_MAP_STYLE ?? "").trim();
  if (/^(off|none|false|0)$/i.test(set)) return null;
  const [light, dark] = set.split(/[\s,]+/).filter(Boolean);
  return light ? { light, dark: dark ?? light } : { light: "https://tiles.openfreemap.org/styles/positron", dark: "https://tiles.openfreemap.org/styles/dark" };
}

type Found = Place & { lat: number; lon: number };

const known = new Map<string, { at: number; places: Found[] }>();
let sent: number[] = [];

/** One answer from Photon as a place: its name, then the rest of the address. */
export function placeFrom(feature: unknown): Found | null {
  const f = feature as { geometry?: { coordinates?: unknown }; properties?: Record<string, unknown> } | null;
  const [lon, lat] = (Array.isArray(f?.geometry?.coordinates) ? f.geometry.coordinates : []) as unknown[];
  if (!isPoint(lat, lon)) return null;
  const p = f!.properties ?? {};
  const s = (key: string): string => (typeof p[key] === "string" ? (p[key] as string).replace(/\s+/g, " ").trim().slice(0, 120) : "");
  // Numbers go before the street where English is read, after it in most of the rest.
  const before = ["US", "GB", "CA", "AU", "NZ", "IE", "FR", "PR"].includes(s("countrycode").toUpperCase());
  const street = [before ? s("housenumber") : "", s("street"), before ? "" : s("housenumber")].filter(Boolean).join(" ");
  const name = s("name") || street || s("city") || s("country");
  const town = s("city") || s("county");
  const parts = [s("name") ? street : "", town, s("state"), s("postcode"), s("country")].filter(Boolean);
  const address = parts.filter((x, i) => x !== name && parts.indexOf(x) === i).join(", ");
  return name ? { name, address, lat: lat as number, lon: lon as number } : null;
}

async function ask(path: string, params: Record<string, string>, deps: FetchDeps): Promise<Found[]> {
  const base = geocoder();
  if (!base) throw new PlaceError("Looking places up is turned off on this server.", 503);
  const url = `${base}${path}?${new URLSearchParams(params)}`;
  const had = known.get(url);
  if (had && Date.now() - had.at < KEEP_MS) return had.places;
  const now = Date.now();
  sent = sent.filter((t) => now - t < 1000);
  if (sent.length >= PER_SECOND) throw new PlaceError("Too many searches at once. Try again in a moment.", 429);
  sent.push(now);
  let body: { features?: unknown };
  try {
    const want = { accept: "application/json", maxBytes: 512 * 1024 };
    if (base === PUBLIC || deps.fetch) body = JSON.parse(new TextDecoder().decode((await fetchPublic(url, want, deps)).body)) as typeof body;
    else {
      // The owner's own, which may well be on this network.
      const res = await fetch(url, { headers: { accept: want.accept }, signal: AbortSignal.timeout(10_000), redirect: "error" });
      if (!res.ok) throw new Error(`status ${res.status}`);
      body = (await res.json()) as typeof body;
    }
  } catch {
    throw new PlaceError("The place search didn't answer. Try again in a moment.", 502);
  }
  const places = (Array.isArray(body.features) ? body.features : []).map(placeFrom).filter((p): p is Found => !!p);
  const once = places.filter((p, i) => places.findIndex((q) => q.name === p.name && q.address === p.address) === i).slice(0, RESULTS);
  known.delete(url);
  known.set(url, { at: now, places: once });
  while (known.size > KEEP) known.delete(known.keys().next().value!);
  return once;
}

const language = (lang: string | undefined): string => {
  const two = (lang ?? "").slice(0, 2).toLowerCase();
  return LANGUAGES.has(two) ? two : lang ? "default" : "en";
};

/** Places by name or address. `near` prefers the ones around a point. */
export async function searchPlaces(query: string, opts: { lang?: string; near?: { lat: number; lon: number } } = {}, deps: FetchDeps = {}): Promise<Found[]> {
  const q = query.replace(/\s+/g, " ").trim().slice(0, MAX_QUERY);
  if (q.length < 2) throw new PlaceError("Type a place to look for.", 400);
  return ask("/api", { q, limit: String(RESULTS + 4), lang: language(opts.lang), ...(opts.near ? { lat: opts.near.lat.toFixed(2), lon: opts.near.lon.toFixed(2) } : {}) }, deps);
}

/** What's at a point: the address there, or the point alone when nothing is. */
export async function placeAt(lat: number, lon: number, opts: { lang?: string } = {}, deps: FetchDeps = {}): Promise<Found> {
  if (!isPoint(lat, lon)) throw new PlaceError("That isn't a point on the map.", 400);
  const [found] = await ask("/reverse", { lat: lat.toFixed(5), lon: lon.toFixed(5), lang: language(opts.lang) }, deps);
  // The point asked about, not the middle of the street it's on.
  return { name: found?.name ?? "", address: found?.address ?? "", lat, lon };
}
