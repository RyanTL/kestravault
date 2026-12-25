// ── Inline @-mentions ────────────────────────────────────────────────────────
// `@`: a page, a person or a date in the middle of a line. In a page
// body a mention is an inline node (`mention`, src/editor/Mention.tsx) with
// three attributes: `kind`, `id` (a page or user id) and `date` (a date value
// as a date property stores it: "2026-12-01", "2026-12-01T15:00", or a range
// "start/end", shared/dbdate.ts). Only ids are stored: a page mention shows the
// page's title as it is now.
//
// In Markdown (what agents read and write, server/markdown.ts) a mention is a
// link with an `@` in front, so it reads naturally and round-trips:
//
//   @[Roadmap](/p/<page id>)   @[Ryan](user:<user id>)   @[December 1, 2026](date:2026-12-01)
//
// The label is only for reading; the target is what's stored.
//
// A date with a reminder ends in `?remind=1h` (shared/reminder.ts).
// Both server and client load this file.

import { isDateText, parseDay, splitDate, ymd } from "./dbdate.ts";
import { fitRemind } from "./reminder.ts";

/** `var` is a button's own variable, by name (shared/actions.ts). */
export type MentionKind = "page" | "user" | "date" | "var";

export interface MentionAttrs {
  kind: MentionKind;
  /** A page or user id; empty for a date. */
  id: string;
  /** A date value; empty for a page or person. */
  date: string;
  /** A date's reminder (shared/reminder.ts), when it has one. */
  remind?: string;
}

/** Kestra AI, mentioned in a comment like a person: it answers there (server/comments.ts). */
export const AI_USER_ID = "kestra-ai";

// ── What's only known when a button is clicked ──
// In a button's actions a mention can stand for something that isn't there yet:
// `/p/this` and `/p/new` (the page a step before added), `user:me` and
// `user:creator`, `date:today`, `date:now` and `var:<name>`.

const LATER: Record<string, string> = {
  "page:this": "This page",
  "page:new": "Page added",
  "user:me": "Me",
  "user:creator": "Page creator",
  "date:today": "Today",
  "date:now": "Now",
};

/** What a mention that waits for the click is called; undefined for any other mention. */
export const laterWords = (m: MentionAttrs): string | undefined => (m.kind === "var" ? m.id : LATER[`${m.kind}:${m.kind === "date" ? m.date : m.id}`]);

/** The Markdown target for a mention: /p/<id>, user:<id> or date:<value>. */
export function mentionTarget(m: MentionAttrs): string {
  if (m.kind === "var") return `var:${encodeURIComponent(m.id).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29"))}`;
  if (m.kind === "page") return `/p/${m.id}`;
  if (m.kind === "user") return `user:${m.id}`;
  return `date:${m.date}${m.remind ? `?remind=${m.remind}` : ""}`;
}

/** A mention from a Markdown target, or null if the target isn't one. */
export function parseMentionTarget(target: string): MentionAttrs | null {
  const page = /^\/p\/([\w-]+)$/.exec(target);
  if (page) return { kind: "page", id: page[1]!, date: "" };
  const user = /^user:(.+)$/.exec(target);
  if (user) return { kind: "user", id: decodeURIComponent(user[1]!), date: "" };
  const variable = /^var:(.+)$/.exec(target);
  if (variable) return { kind: "var", id: safeDecode(variable[1]!), date: "" };
  if (target === "date:today" || target === "date:now") return { kind: "date", id: "", date: target.slice(5) };
  const date = /^date:([^?]+)(?:\?remind=(\w+))?$/.exec(target);
  if (date && isDateValue(date[1]!)) {
    const remind = fitRemind(date[2], date[1]!);
    return { kind: "date", id: "", date: date[1]!, ...(remind ? { remind } : {}) };
  }
  return null;
}

const safeDecode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** A date value a mention can hold: a day, a day and time, or a range of them. */
export function isDateValue(v: string): boolean {
  const { start, end } = splitDate(v);
  return isDateText(start) && (!v.includes("/") || end !== null);
}

// ── Showing dates ──

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** A stored time of day ("…T15:00") as "3:00 PM"; "" for a date without one. */
export function timeOf(v: string): string {
  const t = /T(\d{2}):(\d{2})/.exec(v);
  if (!t) return "";
  const h = Number(t[1]);
  return `${h % 12 || 12}:${t[2]} ${h < 12 ? "AM" : "PM"}`;
}

/** One date or time as default "Full date" format writes it: "December 1, 2026", "December 1, 2026 3:00 PM". */
export function fullDate(v: string): string {
  const d = parseDay(v);
  const time = timeOf(v);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}${time ? ` ${time}` : ""}`;
}

/** A date value written out in full, for text that lives on (Markdown, search, AI): it never says "Today". */
export function dateText(value: string): string {
  if (LATER[`date:${value}`]) return LATER[`date:${value}`]!;
  const { start, end } = splitDate(value);
  return end ? `${fullDate(start)} → ${fullDate(end)}` : fullDate(start);
}

/** "Today", "Tomorrow" or "Yesterday" for those days (with the time if there is one), else the full date. As shows a date mention. */
function relativeDate(v: string, now: Date): string {
  const today = ymd(now);
  const day = v.slice(0, 10);
  const offset = Math.round((parseDay(day).getTime() - parseDay(today).getTime()) / 86_400_000);
  const word = offset === 0 ? "Today" : offset === 1 ? "Tomorrow" : offset === -1 ? "Yesterday" : null;
  if (!word) return fullDate(v);
  const time = timeOf(v);
  return time ? `${word} ${time}` : word;
}

/** How a date mention reads in a page: relative words near today ("Today", "Tomorrow 3:00 PM"). */
export function dateLabel(value: string, now = new Date()): string {
  if (LATER[`date:${value}`]) return LATER[`date:${value}`]!;
  const { start, end } = splitDate(value);
  return end ? `${relativeDate(start, now)} → ${relativeDate(end, now)}` : relativeDate(start, now);
}

// ── Reading a date from what's typed after @ ──

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTH_KEYS = MONTHS.map((m) => m.toLowerCase());

const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** "3pm", "3:30 pm", "15:00" → "15:00"; null if it isn't a time. */
export function parseTime(s: string): string | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/i.exec(s.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const ap = m[3]?.toLowerCase();
  if (!ap && !m[2]) return null; // a bare "3" is too vague to be a time
  if (min > 59 || h > 23 || (ap && (h < 1 || h > 12))) return null;
  if (ap?.startsWith("p") && h < 12) h += 12;
  if (ap?.startsWith("a") && h === 12) h = 0;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** A month name or its start ("dec", "december"); the month's index, or -1. */
function monthIndex(word: string): number {
  const w = word.toLowerCase().replace(/\.$/, "");
  if (w.length < 3) return -1;
  return MONTH_KEYS.findIndex((m) => m.startsWith(w));
}

/** A day typed on its own: words, a weekday, a month and day, numbers or ISO. Null if it isn't one. */
function parseDayWords(s: string, now: Date): Date | null {
  const q = s.trim().toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ");
  if (!q) return null;
  if (q === "today" || q === "now") return addDays(now, 0);
  if (q === "tomorrow") return addDays(now, 1);
  if (q === "yesterday") return addDays(now, -1);
  const wd = /^(next |last |this )?([a-z]+)$/.exec(q);
  if (wd) {
    const i = WEEKDAYS.findIndex((w) => w === wd[2] || (wd[2]!.length >= 3 && w.startsWith(wd[2]!)));
    if (i >= 0) {
      const diff = (i - now.getDay() + 7) % 7;
      if (wd[1] === "last ") return addDays(now, diff === 0 ? -7 : diff - 7);
      // "friday" and "this friday" are the coming one; "next friday" is a week on from it.
      return addDays(now, (diff === 0 ? 7 : diff) + (wd[1] === "next " ? 7 : 0));
    }
  }
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(q);
  if (iso) return valid(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  // 12/1 and 12/1/2026 (month first, as reads "@1/12" as January 12).
  const num = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(q);
  if (num) return valid(year(num[3], now), Number(num[1]) - 1, Number(num[2]));
  // "dec 1", "december 1 2026", "1 dec".
  const md = /^([a-z.]+) (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/.exec(q) ?? /^(\d{1,2})(?:st|nd|rd|th)? ([a-z.]+)(?: (\d{4}))?$/.exec(q);
  if (md) {
    const [word, day] = /^\d/.test(md[1]!) ? [md[2]!, md[1]!] : [md[1]!, md[2]!];
    const m = monthIndex(word);
    if (m >= 0) return valid(year(md[3], now), m, Number(day));
  }
  return null;
}

function year(raw: string | undefined, now: Date): number {
  if (!raw) return now.getFullYear();
  const n = Number(raw);
  return raw.length === 2 ? 2000 + n : n;
}

function valid(y: number, m: number, d: number): Date | null {
  const date = new Date(y, m, d);
  return date.getFullYear() === y && date.getMonth() === m && date.getDate() === d ? date : null;
}

/**
 * The dates the @ menu offers for what's been typed: "today", "tomorrow",
 * weekdays, "dec 1", "12/1", "2026-12-01", each with an optional time
 * ("tomorrow 3pm"). The words today / tomorrow / yesterday also match as they
 * are being typed ("tom"). Empty when nothing typed reads as a date.
 */
export function dateSuggestions(query: string, now = new Date()): string[] {
  const q = query.trim().toLowerCase();
  const out: string[] = [];
  const add = (v: string | null) => {
    if (v && !out.includes(v)) out.push(v);
  };
  if (!q) return [ymd(now)];
  for (const word of ["today", "tomorrow", "yesterday"]) if (word.startsWith(q) && q.length >= 2) add(dayValue(parseDayWords(word, now)));
  const whole = parseDayWords(q, now);
  if (whole) add(dayValue(whole));
  // A time at the end: "tomorrow 3pm", "dec 1 at 9:30am".
  const timed = /^(.*?)\s+(?:at\s+)?(\d{1,2}(?::\d{2})?\s*(?:am|pm|a|p)?)$/i.exec(q);
  if (timed) {
    const day = parseDayWords(timed[1]!, now);
    const time = parseTime(timed[2]!);
    if (day && time) add(`${ymd(day)}T${time}`);
  }
  // A time still being typed ("tomorrow 3", "dec 1 at"): keep offering the day, so the menu doesn't close under you.
  if (!out.length && /\s/.test(q)) {
    const partial = /^(.*?)\s+(?:at\s*)?(\d{1,2}(?::\d{0,2})?\s*[ap]?)?$/.exec(q);
    const day = partial ? parseDayWords(partial[1]!, now) : null;
    if (day) add(ymd(day));
  }
  return out;
}

/**
 * What "remind friday 9am", typed after an @, is about: a date, tomorrow until
 * one is typed. A time on its own ("remind 7pm") is the next time it's that.
 * Null when it isn't asking for a reminder.
 */
export function reminderDate(query: string, now = new Date()): string | null {
  const q = query.trimStart().toLowerCase();
  if (q.length >= 3 && "remind me".startsWith(q)) return ymd(addDays(now, 1));
  const m = /^remind(?:er)?(?: me)?\s+(?:(?:on|at)\s+)?(.*)$/.exec(q);
  if (!m) return null;
  const said = m[1]!.trim();
  const time = parseTime(said);
  if (time) {
    const later = time > `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    return `${ymd(later ? now : addDays(now, 1))}T${time}`;
  }
  return (said && dateSuggestions(said, now)[0]) || ymd(addDays(now, 1));
}

const dayValue = (d: Date | null): string | null => (d ? ymd(d) : null);

// ── Mentions in a page title ──
// A title can hold mentions too ("1:1 with @Max @Today"). The
// page keeps two forms: `title`, the words everything else reads (sidebar,
// search, AI: "1:1 with @Max @November 28, 2026"), and `title_md`, the same
// with each mention as `@[label](target)` so the title editor can show chips.
// In `title_md` a literal `\` or `@` in the text is escaped with a backslash.

export type TitlePart = string | MentionAttrs;

/** A title's text and mentions, in order. A token that isn't a mention stays text. */
export function parseRichTitle(rich: string): TitlePart[] {
  const parts: TitlePart[] = [];
  let text = "";
  const re = /^@\[((?:\\.|[^\]])*)\]\(([^)\s]+)\)/;
  for (let i = 0; i < rich.length; ) {
    const c = rich[i]!;
    if (c === "\\" && i + 1 < rich.length) {
      text += rich[i + 1];
      i += 2;
      continue;
    }
    const m = c === "@" ? re.exec(rich.slice(i)) : null;
    const mention = m ? parseMentionTarget(m[2]!) : null;
    if (m && mention) {
      if (text) parts.push(text);
      text = "";
      parts.push(mention);
      i += m[0].length;
      continue;
    }
    text += c;
    i++;
  }
  if (text) parts.push(text);
  return parts;
}

/** A title's parts written as `title_md`, each mention with the words it shows now as its label. */
export function richTitle(parts: TitlePart[], label: (m: MentionAttrs) => string): string {
  return parts
    .map((p) =>
      typeof p === "string"
        ? p.replace(/[\\@]/g, (c) => `\\${c}`)
        : `@[${label(p).replace(/[\\\]]/g, (c) => `\\${c}`)}](${mentionTarget(p)})`,
    )
    .join("");
}

/** The words a title with mentions reads as: "@" before a person or a date, as the editor shows them. */
export function plainTitle(parts: TitlePart[], label: (m: MentionAttrs) => string): string {
  return parts.map((p) => (typeof p === "string" ? p : `${p.kind === "page" || p.kind === "var" ? "" : "@"}${label(p)}`)).join("");
}

export const hasMention = (parts: TitlePart[]): boolean => parts.some((p) => typeof p !== "string");
