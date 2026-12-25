import { AlarmClock, ArrowUpRight, CalendarDays, Clock, FilePlus, FileText, MousePointerClick, Plus, Table, UserPen, UserRound, Variable } from "lucide-react";
import { getDirectory } from "../directory";
import { PageIcon } from "../components/PageIcon";
import { pageTitle } from "../store";
import { AiAvatar } from "../components/AiAvatar";
import { AI_USER_ID, dateLabel, dateSuggestions, dateText, reminderDate, type MentionAttrs } from "../../shared/mention.ts";
import { defaultRemind } from "../../shared/reminder.ts";
import { askToNotify } from "../reminders";
import type { Transaction } from "prosemirror-state";
import type { SlashItem } from "./SlashMenu";
import type { Editor } from "./schema";

// The `@` menu: People, Link to page and Date, searched as you
// type. Picking one puts a mention (Mention.tsx) where the `@` was, followed by
// a space. A query that reads as a date ("tomorrow", "dec 1", "fri 3pm") puts
// the Date section first, so Enter picks it. "remind friday 9am" offers "Remind
// me": that date with a reminder on it. `[[` and `+` list pages only. All three
// can make a page that isn't there yet, inside this one or somewhere else, and
// mention it without leaving the line.

const PEOPLE = "People";
const PAGES = "Link to page";
const DATE = "Date";

/** Ranks a name against what's typed: a word starting with it first, then anywhere in it; -1 when it doesn't match. */
function rank(name: string, q: string): number {
  const n = name.toLowerCase();
  if (!q) return 0;
  if (n.startsWith(q)) return 3;
  if (n.split(/[\s\-_/]+/).some((w) => w.startsWith(q))) return 2;
  return n.includes(q) ? 1 : -1;
}

/** One row of the @ menu: what it shows and the mention it makes. */
export type MentionChoice = Omit<SlashItem, "onItemClick"> & { attrs: MentionAttrs };

/** The @ menu's rows for what's been typed after the @, in the order shown; in a comment, Kestra AI is one of the people. */
export function mentionChoices(query: string, currentPageId: string, ai = false): MentionChoice[] {
  const { ws, user } = getDirectory();
  const q = query.trim().toLowerCase();

  const people: MentionChoice[] = (ws?.members ?? [])
    .map((m) => ({ m, r: Math.max(rank(m.name, q), rank(m.email, q)) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => b.r - a.r || a.m.name.localeCompare(b.m.name))
    .slice(0, 5)
    .map(({ m }) => ({
      id: `user-${m.id}`,
      title: m.id === user?.id ? `${m.name} (you)` : m.name,
      group: PEOPLE,
      icon: (
        <span className="kv-mention-avatar" style={{ background: m.color }}>
          {m.name.slice(0, 1).toUpperCase()}
        </span>
      ),
      attrs: { kind: "user", id: m.id, date: "" },
    }));

  if (ai && rank("Kestra AI", q) >= 0)
    people.unshift({ id: AI_USER_ID, title: "Kestra AI", group: PEOPLE, hint: "Ask it to answer or edit", icon: <AiAvatar size={20} />, attrs: { kind: "user", id: AI_USER_ID, date: "" } });

  const linked = pageChoices(q, currentPageId);

  const dates: MentionChoice[] = dateSuggestions(query).map((v) => {
    const label = dateLabel(v);
    const full = dateText(v);
    return {
      id: `date-${v}`,
      title: label,
      group: DATE,
      hint: label === full ? undefined : full,
      icon: <CalendarDays size={18} strokeWidth={1.6} />,
      attrs: { kind: "date", id: "", date: v },
    };
  });

  return q && dates.length ? [...dates, ...people, ...linked] : [...people, ...linked, ...dates];
}

/** What a mention in a button can also stand for: what's only known when it's clicked. */
export interface LaterScope {
  /** The button's variables, and the properties of the page it's on. */
  vars: string[];
  props: string[];
  /** A step before adds a page. */
  added: boolean;
  /** Who "me" is: whoever clicked, or for an automation whoever made the change; "none" on a schedule, where nobody did and there's no page either. */
  who?: "click" | "change" | "none";
  /** For blocks a button inserts: they're duplicated then. */
  blocks?: boolean;
}

/** What "Me" stands for in a button's fields, or an automation's. */
export const WHO = { click: "Whoever clicked", change: "Whoever made the change", none: "" };

/** The @ menu in a button's fields: today, me and this page first, then what a page's own menu has. */
export function laterChoices(query: string, currentPageId: string, scope: LaterScope): MentionChoice[] {
  const q = query.trim().toLowerCase();
  const when = scope.blocks ? "when duplicated" : "triggered";
  const variable = (id: string, group: string): MentionChoice => ({ id: `var-${id}`, title: id, group, icon: <Variable size={18} strokeWidth={1.6} />, attrs: { kind: "var", id, date: "" } });
  const later: MentionChoice[] = [
    ...scope.vars.map((v) => variable(v, "Variables")),
    { id: "now", title: "Now", group: DATE, hint: `Time ${when}`, icon: <Clock size={18} strokeWidth={1.6} />, attrs: { kind: "date", id: "", date: "now" } },
    { id: "today", title: "Today", group: DATE, hint: `Date ${when}`, icon: <CalendarDays size={18} strokeWidth={1.6} />, attrs: { kind: "date", id: "", date: "today" } },
    ...(scope.who === "none" ? [] : ([{ id: "me", title: "Me", group: PEOPLE, hint: WHO[scope.who ?? "click"], icon: <MousePointerClick size={18} strokeWidth={1.6} />, attrs: { kind: "user", id: "me", date: "" } },
    { id: "creator", title: "Page creator", group: PEOPLE, icon: <UserPen size={18} strokeWidth={1.6} />, attrs: { kind: "user", id: "creator", date: "" } },
    { id: "this", title: "This page", group: PAGES, icon: <FileText size={18} strokeWidth={1.6} />, attrs: { kind: "page", id: "this", date: "" } }] satisfies MentionChoice[])),
    ...(scope.added ? [{ id: "new", title: "Page added", group: PAGES, hint: "By the step before", icon: <FilePlus size={18} strokeWidth={1.6} />, attrs: { kind: "page" as const, id: "new", date: "" } }] : []),
    ...scope.props.filter((p) => !scope.vars.includes(p)).slice(0, q ? 10 : 6).map((p) => variable(p, "This page's properties")),
  ];
  const all = [...later.filter((c) => rank(c.title, q) >= 0), ...mentionChoices(query, currentPageId).filter((c) => c.attrs.kind !== "date" || (q && c.title !== "Today"))];
  // One group after the other, in the order they first come.
  const groups = [...new Set(all.map((c) => c.group))];
  return groups.flatMap((g) => all.filter((c) => c.group === g));
}

/** The @ menu in a template: today, now and me as they'll be for the row made from it, then what a page's own menu has. */
export function templateChoices(query: string, databaseId: string): MentionChoice[] {
  const q = query.trim().toLowerCase();
  const later: MentionChoice[] = [
    { id: "now", title: "Now", group: DATE, hint: "Time when duplicated", icon: <Clock size={18} strokeWidth={1.6} />, attrs: { kind: "date", id: "", date: "now" } },
    { id: "today", title: "Today", group: DATE, hint: "Date when duplicated", icon: <CalendarDays size={18} strokeWidth={1.6} />, attrs: { kind: "date", id: "", date: "today" } },
    { id: "me", title: "Me", group: PEOPLE, hint: "Person who duplicated page", icon: <UserRound size={18} strokeWidth={1.6} />, attrs: { kind: "user", id: "me", date: "" } },
  ];
  const all = [...later.filter((c) => rank(c.title, q) >= 0), ...mentionChoices(query, databaseId).filter((c) => c.attrs.kind !== "date" || q)];
  const groups = [...new Set(all.map((c) => c.group))];
  return groups.flatMap((g) => all.filter((c) => c.group === g));
}

/** The pages that match, for a query in lower case. */
function pageChoices(q: string, currentPageId: string): MentionChoice[] {
  const { pages } = getDirectory();
  const all = [...pages.values()].filter((p) => !p.deletedAt);
  return all
    .map((p) => ({ p, r: rank(pageTitle(p), q) }))
    .filter((x) => x.r >= 0)
    // Nothing typed: the pages edited most recently, as lists recent pages.
    .sort((a, b) => b.r - a.r || b.p.updatedAt - a.p.updatedAt)
    .slice(0, q ? 10 : 6)
    .map(({ p }) => {
      const parent = p.parentId ? pages.get(p.parentId) : undefined;
      return {
        id: `page-${p.id}`,
        title: pageTitle(p) + (p.id === currentPageId ? " (this page)" : ""),
        group: PAGES,
        hint: parent ? pageTitle(parent) : undefined,
        icon: (
          <PageIcon
            icon={p.icon}
            size={18}
            fallback={p.isDatabase ? <Table size={18} strokeWidth={1.6} /> : <FileText size={18} strokeWidth={1.6} />}
          />
        ),
        attrs: { kind: "page", id: p.id, date: "" },
      };
    });
}

/** "Remind me — Friday 9:00 AM", for "remind friday 9am". */
function remindChoice(query: string): MentionChoice[] {
  const date = reminderDate(query);
  if (!date) return [];
  return [
    {
      id: "remind",
      title: "Remind me",
      group: DATE,
      hint: dateLabel(date),
      icon: <AlarmClock size={18} strokeWidth={1.6} />,
      attrs: { kind: "date", id: "", date, remind: defaultRemind(date) },
    },
  ];
}

/** What the editor does for the menus' "New page" rows. */
export interface NewPages {
  /** Make a page in this one and mention it here. */
  inside: (title: string) => void;
  /** Ask where the page goes, then the same. */
  elsewhere: (title: string) => void;
}

const quoted = (before: string, title: string, after: string) => (
  <>
    {before} “<b>{title}</b>” {after}
  </>
);

/** "New “Packing list” sub-page" and "New “Packing list” page in…", or without a name yet. */
function newPageRows(query: string, group: string, make: NewPages): SlashItem[] {
  const title = query.trim();
  return [
    {
      id: "new-subpage",
      title: title ? `New “${title}” sub-page` : "Add new sub-page",
      label: title ? quoted("New", title, "sub-page") : undefined,
      group,
      icon: <Plus size={18} strokeWidth={1.6} />,
      onItemClick: () => make.inside(title),
    },
    {
      id: "new-page-in",
      title: title ? `New “${title}” page in…` : "Add new page in…",
      label: title ? quoted("New", title, "page in…") : undefined,
      group,
      icon: <ArrowUpRight size={18} strokeWidth={1.6} />,
      onItemClick: () => make.elsewhere(title),
    },
  ];
}

/** Could be a page's name. A sentence that goes on after an "@" isn't one: Enter must not make a page of it. */
const nameLike = (query: string) => /^[^\s]/.test(query) && !/\s{2}|[.!?,;:]\s/.test(query) && query.trim().split(/\s+/).length <= 5;

const insert = (editor: Editor, attrs: MentionAttrs) => editor.insertInlineContent([{ type: "mention", props: attrs }, " "] as never);

export const itemsOf = (editor: Editor, choices: MentionChoice[]): SlashItem[] =>
  choices.map(({ attrs, ...item }) => ({
    ...item,
    onItemClick: () => {
      if (attrs.remind) askToNotify();
      insert(editor, attrs);
    },
  }));

/** The @ menu in the page body: picking a row puts the mention where the @ was, then a space. */
export function mentionItems(editor: Editor, query: string, currentPageId: string, make: NewPages): SlashItem[] {
  const remind = remindChoice(query);
  const rows = itemsOf(editor, [...remind, ...mentionChoices(query, currentPageId)]);
  return !remind.length && nameLike(query) ? [...rows, ...newPageRows(query, "New page", make)] : rows;
}

/** The menu `[[` and `+` open: pages, then making one. */
export function linkItems(editor: Editor, query: string, currentPageId: string, make: NewPages, trigger: "[[" | "+"): SlashItem[] {
  // "+ " starts a list and "+1" is just that. Typing "[[Trip]]" to the end means Trip.
  if (trigger === "+" && query && !(/^\p{L}/u.test(query) && nameLike(query))) return [];
  const name = trigger === "[[" ? query.replace(/\]+$/, "") : query;
  if (trigger === "[[" && /^\s/.test(name)) return [];
  return [...itemsOf(editor, pageChoices(name.trim().toLowerCase(), currentPageId)), ...newPageRows(name, "", make)];
}

/** `@` and `+` open their menu where a word can start: not inside an address, a sum or "C++". */
export const atWordStart = (tr: Transaction): boolean => {
  const { $from } = tr.selection;
  const before = $from.parent.textBetween(Math.max(0, $from.parentOffset - 1), $from.parentOffset, undefined, "\ufffc");
  return !before || /[\s([{"'“‘/\ufffc-]/.test(before);
};

/** The mention a new page gets where its menu was. */
export const mentionPage = (editor: Editor, id: string): void => {
  editor.focus(); // "page in…" asked where in a field of its own
  insert(editor, { kind: "page", id, date: "" });
};
