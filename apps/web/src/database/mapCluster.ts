// ── Pins that would cover each other ─────────────────────────────────────────
// Rows close together at the map's zoom share one pin with their number on it,
// which comes apart as the map gets closer.

export interface MapPoint {
  id: string;
  lat: number;
  lon: number;
}

export interface PinGroup {
  ids: string[];
  lat: number;
  lon: number;
  /** All at one spot, so getting closer won't take them apart. */
  same: boolean;
}

/** A point on the web's square world map, 0 to 1 each way. */
function project({ lat, lon }: { lat: number; lon: number }): { x: number; y: number } {
  const sin = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180);
  return { x: (lon + 180) / 360, y: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI) };
}

const SAME = 1e-5;

/** The pins to draw at a zoom: points within `radius` pixels of a pin's first one join it. */
export function groupPins(points: MapPoint[], zoom: number, radius = 34): PinGroup[] {
  const world = 512 * 2 ** zoom;
  const groups: { x: number; y: number; points: MapPoint[] }[] = [];
  const cells = new Map<string, number[]>();
  for (const point of points) {
    const at = project(point);
    const x = at.x * world;
    const y = at.y * world;
    const cx = Math.floor(x / radius);
    const cy = Math.floor(y / radius);
    let near = -1;
    let best = radius;
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const g of cells.get(`${cx + i},${cy + j}`) ?? []) {
          const d = Math.hypot(groups[g]!.x - x, groups[g]!.y - y);
          if (d < best) {
            best = d;
            near = g;
          }
        }
    if (near >= 0) groups[near]!.points.push(point);
    else {
      const key = `${cx},${cy}`;
      cells.set(key, [...(cells.get(key) ?? []), groups.length]);
      groups.push({ x, y, points: [point] });
    }
  }
  return groups.map(({ points: list }) => ({
    ids: list.map((p) => p.id),
    lat: list.reduce((n, p) => n + p.lat, 0) / list.length,
    lon: list.reduce((n, p) => n + p.lon, 0) / list.length,
    same: list.every((p) => Math.abs(p.lat - list[0]!.lat) < SAME && Math.abs(p.lon - list[0]!.lon) < SAME),
  }));
}

/** The box around some points: west, south, east, north. */
export function boundsOf(points: { lat: number; lon: number }[]): [number, number, number, number] | null {
  if (!points.length) return null;
  const lats = points.map((p) => p.lat);
  const lons = points.map((p) => p.lon);
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}
