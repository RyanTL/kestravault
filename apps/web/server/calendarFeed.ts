import { randomBytes } from "node:crypto";
import { listUsers } from "./auth.ts";
import { isDatabase, listProperties, listViews, rowValues } from "./databases.ts";
import { db } from "./db.ts";
import { canAccess, getPage } from "./pages.ts";
import { timeZoneOf } from "./routines.ts";
import { addDays, dateEnd, dateStart, isDateText } from "../shared/dbdate.ts";
import { applyView, type QProperty, type QRow } from "../shared/dbquery.ts";

// ── Calendar feed ────────────────────────────────────────────────────────────
// A calendar or timeline view as a calendar other apps subscribe to (Apple
// Calendar, say): an address with a secret in it, one for each person and view,
// that gives the view's pages as events. It reads as that person, so it stops
// when they lose the database, and it isn't on the public paths: a calendar
// app needs to reach the server the way the app does.

const TOKEN = /^[\w-]{32}$/;

export function feedToken(databaseId: string, viewId: string, userId: string): string {
  if (!isDatabase(databaseId) || !canAccess(getPage(databaseId), userId)) throw new Error("database not found");
  if (!listViews(databaseId).some((v) => v.id === viewId && (v.type === "calendar" || v.type === "timeline"))) throw new Error("view not found");
  const had = db.prepare("SELECT token FROM calendar_feeds WHERE view_id = ? AND user_id = ?").get(viewId, userId) as { token: string } | undefined;
  if (had) return had.token;
  const token = randomBytes(24).toString("base64url");
  db.prepare("INSERT INTO calendar_feeds (token, database_id, view_id, user_id, created_at) VALUES (?, ?, ?, ?, ?)").run(token, databaseId, viewId, userId, Date.now());
  return token;
}
/** The address stops working; asking again makes another. */
export const stopFeed = (viewId: string, userId: string): void => void db.prepare("DELETE FROM calendar_feeds WHERE view_id = ? AND user_id = ?").run(viewId, userId);

const words = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
/** Lines are at most 75 bytes; the rest goes on the next, after a space. */
function fold(line: string): string {
  const out: string[] = [];
  let now = "";
  for (const ch of line) {
    if (Buffer.byteLength(now + ch) > 74) {
      out.push(now);
      now = " ";
    }
    now += ch;
  }
  return [...out, now].join("\r\n");
}
const utc = (at: number) => new Date(at).toISOString().replace(/[-:]|\.\d+/g, "");
const day = (d: string) => d.slice(0, 10).replace(/-/g, "");

/** The instant a clock in a time zone shows this ("2026-12-24T09:00"). */
export function instantIn(zone: string, local: string): number {
  const guess = Date.parse(`${local.slice(0, 16)}:00Z`);
  const shown = (at: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(at).map((x) => [x.type, x.value]));
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
  };
  const first = guess - (shown(guess) - guess);
  return first - (shown(first) - guess); // again, for the hours around a clock change
}

/** The calendar itself, or null for an address that's not (or no longer) one. */
export function calendarFeed(token: string, origin: string): string | null {
  const feed = TOKEN.test(token) ? (db.prepare("SELECT * FROM calendar_feeds WHERE token = ?").get(token) as { database_id: string; view_id: string; user_id: string } | undefined) : undefined;
  const user = feed && listUsers().find((u) => u.id === feed.user_id);
  const database = feed && getPage(feed.database_id);
  if (!feed || !user || !database || !canAccess(database, user.id) || database.deleted_at !== null || database.archived_at !== null) return null;
  const view = listViews(database.id).find((v) => v.id === feed.view_id);
  const props = listProperties(database.id);
  const date = props.find((p) => p.id === view?.config.dateProperty);
  if (!view || !date) return null;
  const zone = timeZoneOf(user.id);
  const pages = db.prepare("SELECT id, title, position, created_at, updated_at FROM pages WHERE parent_id = ? AND deleted_at IS NULL AND archived_at IS NULL").all(database.id) as { id: string; title: string; position: number; created_at: number; updated_at: number }[];
  const rows = pages.map((p) => ({ id: p.id, title: p.title, position: p.position, createdAt: p.created_at, updatedAt: p.updated_at, values: rowValues(p.id, user.id) }) as unknown as QRow & { updatedAt: number });
  const { filters, filterMode, advancedFilter } = view.config;
  const events = applyView(rows, props as unknown as QProperty[], { filters, filterMode, advancedFilter, sorts: [] }).flatMap((row) => {
    const raw = date.type === "created_time" || date.type === "last_edited_time" ? null : row.values[date.id];
    if (typeof raw !== "string" || !isDateText(dateStart(raw))) return [];
    const [start, end] = [dateStart(raw), dateEnd(raw)];
    const at = start.includes("T")
      ? // One with no end is an hour long, as the week view draws it.
        [`DTSTART:${utc(instantIn(zone, start))}`, `DTEND:${utc(end.includes("T") && end !== start ? instantIn(zone, end) : instantIn(zone, start) + 3_600_000)}`]
      : [`DTSTART;VALUE=DATE:${day(start)}`, `DTEND;VALUE=DATE:${day(addDays(end.slice(0, 10), 1))}`]; // the day after the last
    return ["BEGIN:VEVENT", `UID:${row.id}@kestravault`, `DTSTAMP:${utc(row.updatedAt)}`, ...at, `SUMMARY:${words(row.title || "Untitled")}`, `URL:${origin}/p/${row.id}`, "END:VEVENT"];
  });
  const name = words(`${database.title || "Untitled"}: ${view.name}`);
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//KestraVault//Calendar feed//EN", "CALSCALE:GREGORIAN", `X-WR-CALNAME:${name}`, "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H", ...events, "END:VCALENDAR", ""].map(fold).join("\r\n");
}
