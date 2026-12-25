import { api } from "../api";
import type { Place } from "../../shared/place.ts";

// ── The server's side of places ──────────────────────────────────────────────

export interface MapSettings {
  /** MapLibre styles to draw maps with; null when maps are turned off on the server. */
  styles: { light: string; dark: string } | null;
  /** Whether places can be looked up. */
  search: boolean;
}

let settings: Promise<MapSettings> | null = null;
/** How this server does maps, asked once. */
export function mapSettings(): Promise<MapSettings> {
  settings ??= api.get<MapSettings>("/api/map").catch((err: unknown) => {
    settings = null;
    throw err;
  });
  return settings;
}

const lang = () => encodeURIComponent(navigator.language || "en");

export async function searchPlaces(query: string, near?: Place | null): Promise<Place[]> {
  const around = near && near.lat !== null ? `&lat=${near.lat}&lon=${near.lon}` : "";
  return (await api.get<{ places: Place[] }>(`/api/places?q=${encodeURIComponent(query)}&lang=${lang()}${around}`)).places;
}

/** Where this device is, with the address there when the server can tell. */
export async function currentPlace(): Promise<Place> {
  const at = await new Promise<GeolocationPosition>((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 }));
  const { latitude: lat, longitude: lon } = at.coords;
  return api.get<{ place: Place }>(`/api/places/at?lat=${lat}&lon=${lon}&lang=${lang()}`).then(
    (r) => r.place,
    () => ({ name: "", address: "", lat, lon }),
  );
}

/** Browsers tell where they are only over https (or on this computer). */
export const canLocate = (): boolean => "geolocation" in navigator && isSecureContext;

export const onApple = (): boolean => /Mac|iPhone|iPad/.test(navigator.userAgent);
