// Thin client for the KestraVault web server. Same-origin, cookie session.
// Requests go through the offline layer (offline/net.ts), which answers from
// this device's copy when the server can't be reached.

import { ApiError } from "./apiError";
import { offlineRequest, uploadOrQueue } from "./offline/net";
export { ApiError };
import type { Schedule } from "../shared/routine.ts";
import type { Step } from "../shared/actions.ts";
import type { When } from "../shared/automation.ts";
import type { Done } from "./actions/run";

export interface User {
  id: string;
  email: string;
  name: string;
  color: string;
  role: "owner" | "member";
}

export interface Page {
  id: string;
  parentId: string | null;
  title: string;
  icon: string | null;
  position: number;
  private: boolean;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
  updatedBy: string | null;
  deletedAt: number | null;
  /** Archived: out of the sidebar and hidden from AI, but still openable (server/pages.ts archivePage). */
  archivedAt: number | null;
  /** A database page: its child pages are rows (server/databases.ts). */
  isDatabase: boolean;
  /** Locked from AI by this page itself; sub-pages inherit it (see aiLockSource). */
  aiLocked: boolean;
  /** "Lock page": nothing on it can be edited until someone unlocks it. */
  locked?: boolean;
  /** Cover image URL across the top of the page (an outside image or /api/files/…), or null. */
  cover: string | null;
  /** A line under the title (a database's description), or null. */
  description: string | null;
  /** The title with its @-mentions as `@[label](target)` (shared/mention.ts), or null when it has none; `title` is its words. */
  titleMd?: string | null;
  /** Instructions for AI (skills.ts); on a database, every row is. */
  skill?: boolean;
  /** How it looks to everyone (Appearance & layout); null when nobody chose. */
  font?: PageFont | null;
  smallText?: boolean | null;
  fullWidth?: boolean | null;
}
export type PageFont = "default" | "serif" | "mono";

/** How one person has a skill set up (mirrors server/skills.ts). */
export interface SkillSettings {
  enabled: boolean;
  /** The AI may pick it by itself when a request fits its description. */
  auto: boolean;
  /** Agents connected over MCP see it. */
  connected: boolean;
  inPage: boolean;
  inChat: boolean;
}

export interface Skill extends SkillSettings {
  /** Its page. */
  id: string;
  title: string;
  /** What to type after "/". */
  slug: string;
  icon: string | null;
  description: string | null;
  private: boolean;
  createdBy: string | null;
  updatedAt: number;
  /** The skills database it's a row of, when that is what makes it one. */
  databaseId: string | null;
  /** Why the AI can't use it now. */
  hidden: "locked" | null;
  /** How often you used it in the last 28 days. */
  uses: number;
}

/**
 * Store a file on the server, attached to a page (readable by whoever can open it). Returns its URL.
 * Offline, the file waits on this device and uploads once the server is back.
 */
export function uploadFile(pageId: string, file: Blob, name: string): Promise<string> {
  return uploadOrQueue(uuid(), pageId, file, name);
}

// ── Databases (mirror server/databases.ts) ──

export type { CardPreview, CardSize, PropertyConfig, PropertyType, SelectOption, ViewType } from "../shared/dbschema.ts";
import type { Repeat } from "../shared/repeat.ts";
import type { ColorRule } from "../shared/dbcolor.ts";
import type { CalendarShow, CardPreview, CardSize, PropertyConfig, PropertyType, SelectOption, TimelineZoom, ViewType } from "../shared/dbschema.ts";
import type { Calculation, ColumnCalculation, GroupSettings } from "../shared/dbgroup.ts";
import type { DashboardLayout } from "../shared/dbdashboard.ts";
import type { FormSettings } from "../shared/dbform.ts";
import type { ChartSettings } from "../shared/dbchart.ts";
import type { Dependencies } from "../shared/dbdeps.ts";
import type { SubItemFilter, SubItemShow, SubItems } from "../shared/dbtree.ts";
import type { QFilterGroup } from "../shared/dbquery.ts";
import type { SuggestedChange } from "../shared/suggestions.ts";

export interface Property {
  id: string;
  name: string;
  type: PropertyType;
  options: SelectOption[];
  position: number;
  /** A relation's target database and mirror, a rollup's relation, property and calculation, or a number's format. */
  config?: PropertyConfig | null;
  /** What it's for, in its people's words: the ⓘ beside its name. */
  description?: string;
}

export type PropertyValue = string | number | boolean | string[];

/** `propertyId` is a property id, or "title" for the row's Name. */
export interface ViewSort {
  propertyId: string;
  direction: "asc" | "desc";
}
export interface ViewFilter {
  propertyId: string;
  op: string;
  value?: PropertyValue | null;
}
export interface ViewConfig {
  sorts: ViewSort[];
  filters: ViewFilter[];
  /** Rows match every filter ("and") or any one ("or"). Older views have none: "and". */
  filterMode?: "and" | "or";
  /** advanced filter: rules in nested and / or groups. Rows must match it as well as `filters`. */
  advancedFilter?: QFilterGroup | null;
  /** Table: column widths in pixels by property id ("title" for the name). */
  widths?: Record<string, number>;
  /** Board: the property its columns come from (always set). Table: what rows group by, or none. Any property but a rollup. */
  groupBy: string | null;
  /** Table: the groups folded shut (group keys, see shared/dbgroup.ts). */
  collapsedGroups: string[];
  /** Table and board: how rows group (date width, text by letter, sort, hidden groups…). */
  groupSettings: GroupSettings;
  /** Table: a calculation under each column, by property id ("title" for the name). */
  calculations: Record<string, Calculation>;
  /** Table views: whether each column wraps its content, by property id ("title" for the name). Unset, values wrap and the name doesn't. */
  wrap?: Record<string, boolean>;
  /** Board views: what the number by each column's name shows. Null counts its cards. */
  columnCalculation?: ColumnCalculation | null;
  /** Calendar and timeline views place rows by this date property. */
  dateProperty: string | null;
  /** Map views: the place property that says where each row goes (older cached views have none). */
  placeProperty?: string | null;
  /** Calendar views: a month, or a week with its hours (older cached views have none: month). */
  calendarShow?: CalendarShow;
  /** Feed views: whether each post says who made it and when (default true). */
  showAuthor?: boolean;
  /** Calendar views: whether Saturday and Sunday show (default true). */
  showWeekends?: boolean;
  /** conditional color (shared/dbcolor.ts). */
  colorRules?: ColorRule[];
  /** Timeline views: a column per day, days in weeks, or months (older views have none: week). */
  timelineZoom?: TimelineZoom;
  /** Timeline views: whether the row titles show as a table beside the bars (default true). */
  timelineTable?: boolean;
  hidden: string[];
  /** Gallery views: what's above each card: the row's cover, how its page starts, the first picture in a files property, or nothing. */
  cardPreview: CardPreview;
  /** With "property": the Files & media property. */
  previewProperty?: string | null;
  /** Gallery views: show pictures whole rather than cropped to the card. */
  fitMedia?: boolean;
  /** Gallery views: card width. */
  cardSize: CardSize;
  /** Board views: a second property that splits the board into rows of cards. Older cached views have none. */
  subGroupBy?: string | null;
  subGroupSettings?: GroupSettings;
  collapsedSubGroups?: string[];
  /** Table views: columns up to this one stay in place as the rest scroll. */
  freeze?: string | null;
  /** Chart views (X axis: `groupBy` and `groupSettings`). Older cached views have none. */
  chart?: ChartSettings;
  /** Dashboard views: rows of widgets, each a linked view. */
  dashboard?: DashboardLayout;
  /** Form views: the questions and how it's shared (shared/dbform.ts). */
  form?: FormSettings | null;
  /** With sub-items on: how they show, and which rows the filters go by (shared/dbtree.ts). */
  subItemShow?: SubItemShow;
  subItemFilter?: SubItemFilter;
}
export interface DbView {
  id: string;
  name: string;
  type: ViewType;
  config: ViewConfig;
  position: number;
  /** Set on the views of a linked view of the database (a block in another page). */
  linkId?: string;
}
/** A template for new rows (server/templates.ts). Its body is the live document "template:<id>". */
export interface DbTemplate {
  id: string;
  title: string;
  /** The title with @-mentions, when it has any. */
  titleMd?: string | null;
  icon: string | null;
  /** Property values by property id, as rows store them; a date can be "today" or "now", and a person "me". */
  values: Record<string, PropertyValue>;
  position: number;
  /** When it adds a row by itself (shared/repeat.ts), and when the next one comes. */
  repeat?: Repeat | null;
  repeatNext?: number | null;
}
export interface Database {
  id: string;
  /** What the title column is called ("Name" unless renamed). */
  titleName: string;
  properties: Property[];
  views: DbView[];
  values: Record<string, Record<string, PropertyValue>>;
  /** The reminders on dates (shared/reminder.ts), by row and property. */
  reminders?: Record<string, Record<string, string>>;
  /** Set on a task database: which properties are its Status / Assignee / Due. */
  tasks: { status: string; assignee: string; due: string } | null;
  /** The properties sub-items run on, or null when they're off. */
  subItems?: SubItems | null;
  /** The properties dependencies run on and how they shift dates, or null when they're off. */
  dependencies?: Dependencies | null;
  /** How many automations it has turned on. */
  automations?: number;
  /** The New button's templates, and the one it uses (null: an empty page). Older servers send neither. */
  templates?: DbTemplate[];
  defaultTemplate?: string | null;
}

// ── Tasks (mirror server/tasks.ts) ──

export interface Task {
  id: string;
  title: string;
  icon: string | null;
  databaseId: string;
  databaseTitle: string;
  databaseIcon: string | null;
  status: string | null;
  done: boolean;
  /** YYYY-MM-DD, or with a time. */
  due: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface TaskDatabase {
  id: string;
  title: string;
  icon: string | null;
}

export interface Comment {
  id: string;
  /** The first comment of the thread it answers in; null for a first comment. */
  parentId: string | null;
  blockId: string | null;
  quote: string | null;
  /** Where the quoted text is now (editor/commentMarks.ts). */
  anchor: string | null;
  userId: string | null;
  /** The agent it was written through; "Kestra AI" for its answers. */
  via: string | null;
  body: string;
  /** The same with its mentions, when it has any (Kestra AI's: as Markdown). */
  bodyMd: string | null;
  createdAt: number;
  editedAt: number | null;
  resolvedAt: number | null;
  reactions: { emoji: string; userIds: string[] }[];
  /** A suggested edit, and what it changes. */
  suggestion?: { changes: SuggestedChange[]; outcome: "accepted" | "rejected" | null };
  /** Kestra AI's answer: how it's going, and for whoever asked, its chat and what it changed. */
  ai?: {
    status: "streaming" | "done" | "stopped" | "error" | "interrupted";
    current: string | null;
    error: string | null;
    threadId?: string;
    messageId?: string;
    changes?: ReplyChanges | null;
  };
}

/** A comment by someone else, or a time someone @-mentioned you (`quote` is the line), as listed in the sidebar Inbox. */
/** A page that mentions or links to the one that's open. */
export interface Backlink {
  id: string;
  title: string;
  icon: string | null;
  isDatabase: boolean;
  /** Only this user sees it. */
  private: boolean;
  /** The lines that do, as text. */
  lines: string[];
}

/** Something Kestra AI does on a schedule (server/routines.ts). */
export interface Routine {
  id: string;
  name: string;
  prompt: string;
  schedule: Schedule;
  /** "Every weekday at 8:00 AM". */
  when: string;
  timeZone: string;
  paused: boolean;
  /** Why it paused itself. */
  pauseReason: string | null;
  nextRunAt: number | null;
  /** The chat it answers in. */
  threadId: string | null;
  model: string | null;
  /** The newest first. */
  runs: RoutineRun[];
}
export interface RoutineRun {
  id: string;
  status: "running" | "done" | "error" | "stopped" | "missed";
  error: string | null;
  at: number;
  finishedAt: number | null;
  threadId: string | null;
  tokens: number | null;
  /** In dollars, at API prices. */
  cost: number | null;
}
export type RoutineInput = Partial<Pick<Routine, "name" | "prompt" | "schedule" | "timeZone" | "paused" | "model">>;

/** A routine that ran, in the Inbox of whose it is. */
export interface InboxRun {
  kind: "routine";
  id: string;
  routineId: string;
  threadId: string | null;
  title: string;
  status: "done" | "error" | "missed";
  /** How its answer starts, or what went wrong. */
  body: string;
  createdAt: number;
}

/** What a database does by itself (server/automations.ts). */
export interface Automation {
  id: string;
  databaseId: string;
  name: string;
  /** Only pages this view shows. */
  viewId: string | null;
  when: When;
  steps: Step[];
  paused: boolean;
  /** Why it turned itself off. */
  pauseReason: string | null;
  /** What keeps it from running. */
  problem: string | null;
  nextRunAt: number | null;
  /** Where a webhook one is asked. */
  hookPath?: string;
  /** Who it works as. */
  userId: string;
  updatedAt: number;
  /** The newest first. */
  runs: AutomationRun[];
}
export interface AutomationRun {
  id: string;
  status: "done" | "error";
  error: string | null;
  pageId: string | null;
  did: Done;
  at: number;
}

export interface InboxItem extends Pick<Comment, "id" | "blockId" | "quote" | "userId" | "body" | "createdAt" | "resolvedAt"> {
  /** `notice`: sent by a button, a form or an automation (`via`); `body` is what it says. */
  kind: "comment" | "mention" | "reminder" | "notice";
  via?: string | null;
  reply?: boolean;
  mentionsYou?: boolean;
  /** `body` is what a suggested edit changes, a line each. */
  suggestion?: boolean;
  pageId: string;
  pageTitle: string;
  pageIcon: string | null;
}

/** One entry in the Inbox's "All updates": anyone's activity on a page this user can see. */
export interface ActivityItem {
  id: string;
  /** values: a row's properties; column / view: a database's; comment: resolved, reopened or deleted ones. */
  kind: "created" | "edited" | "trashed" | "restored" | "commented" | "values" | "column" | "view" | "comment";
  pageId: string;
  pageTitle: string;
  pageIcon: string | null;
  inTrash: boolean;
  userId: string | null;
  /** The agent that did it as that person (an MCP token or app, "Kestra AI"), or null when they did it themselves. */
  via: string | null;
  /** What Restore does: put things back as they were before this, move the page to Trash or out of it, or delete your comment. */
  restore?: "revert" | "trash" | "untrash" | "uncomment";
  /** A data entry's changes as lines ("Status: To-do → Done"), and how many more there are. */
  lines?: string[];
  more?: number;
  /** A run of edits spans startedAt to at. */
  startedAt: number;
  at: number;
  title?: { from: string; to: string };
  diff?: { added: string[]; removed: string[]; addedCount: number; removedCount: number };
  body?: string;
  quote?: string | null;
}

/** A line in a page's activity (the header's Edited button): who changed it, and through which agent or app. */
export interface PageEdit {
  id: string;
  /** The history entries this line stands for, for its details (none for a page made before history was kept). */
  ids: string[];
  kind: "created" | "edited" | "trashed" | "restored";
  userId: string | null;
  /** The agent the person did it through (an MCP token or app, "Kestra AI"), or null when they did it themselves. */
  via: string | null;
  at: number;
}

/** What a line of a page's Activity changed, and where (GET /api/pages/:id/edits/detail). */
export interface PageEditDetail {
  title?: { from: string; to: string };
  hunks: {
    /** The heading the change sits under, or null above the first one. */
    where: string | null;
    lines: {
      op: "same" | "add" | "del";
      text: string;
      style: "h1" | "h2" | "h3" | "bullet" | "number" | "todo" | "done" | "quote" | "image" | "p";
    }[];
    /** Text of a block near the change, to find it on the page. */
    anchor: string | null;
  }[];
  /** Changed lines not shown. */
  more: number;
  /** Property values, columns or views changed ("Status: To-do → Done"). */
  lines: string[];
}

export interface ChatSummary {
  id: string;
  title: string;
  updatedAt: number;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

/** "sonnet" | "opus" | "haiku" for Claude; "openai:<id>" or "xai:<id>" for ChatGPT and Grok. */
export type AiModel = string;
export type AiProvider = "claude" | "openai" | "xai";
/** How hard Claude thinks before answering. */
export type AiEffort = "low" | "medium" | "high" | "xhigh" | "max";
export interface AiModelInfo {
  id: AiModel;
  label: string;
  provider: AiProvider;
  /** Reasoning-effort levels the model takes; absent when it has none to pick. */
  efforts?: AiEffort[];
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  return (await offlineRequest(method, url, body)) as T;
}

export const api = {
  get: <T>(url: string) => request<T>("GET", url),
  post: <T>(url: string, body: unknown = {}) => request<T>("POST", url, body),
  patch: <T>(url: string, body: unknown) => request<T>("PATCH", url, body),
  put: <T>(url: string, body: unknown = {}) => request<T>("PUT", url, body),
  del: <T>(url: string) => request<T>("DELETE", url),
};

/**
 * POST to an AI endpoint and stream the SSE reply. Resolves with the full text;
 * `onDelta` sees each chunk. Abort with the signal to stop generating.
 */
/** One step of the assistant using a workspace tool ("Searched pages", "Edited Roadmap"). */
export interface ToolActivity {
  tool: string;
  label: string;
  ok: boolean;
  pageId?: string;
  /** The routine it set up or changed. */
  routineId?: string;
}

export async function streamAi(
  url: string,
  body: unknown,
  onDelta: (chunk: string, full: string) => void,
  signal?: AbortSignal,
  onTool?: (activity: ToolActivity) => void,
): Promise<string> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(data.error ?? `AI request failed (${res.status})`, res.status);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let full = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      let event = "message";
      let data = "";
      for (const line of raw.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trimStart();
      }
      if (!data) continue;
      if (event === "tool") {
        onTool?.(JSON.parse(data) as ToolActivity);
        continue;
      }
      const payload = JSON.parse(data) as string;
      if (event === "delta") {
        full += payload;
        onDelta(payload, full);
      } else if (event === "done") {
        return full || payload;
      } else if (event === "error") {
        throw new ApiError(payload, 500);
      }
    }
  }
  return full;
}

// ── Chat threads (mirror server/threads.ts) ──

export type ReplyStatus = "streaming" | "done" | "error" | "stopped" | "interrupted";

export interface ThreadSummary {
  id: string;
  pageId: string | null;
  title: string;
  createdAt: number;
  updatedAt: number;
  streaming: boolean;
}

/** Fired on window when a chat is saved or deleted, so the sidebar's Chats list refetches. */
export const CHATS_CHANGED = "kv-chats-changed";

export interface ThreadMessage {
  id: string;
  seq: number;
  role: "user" | "assistant";
  content: string;
  status: ReplyStatus;
  error: string | null;
  model: string | null;
  createdAt: number;
  /** Last written; for a finished reply, when it finished. */
  updatedAt?: number;
  /** Workspace tools the reply used ("Searched pages", "Edited Roadmap"). */
  steps: ToolActivity[];
  /** While it streams: the tool call running now ("Reading Roadmap"). */
  current?: string | null;
  /** Pages the reply changed, and whether they were kept or undone (server/ai-changes.ts). */
  changes?: ReplyChanges | null;
  /** Files the user added to this message (server/attachments.ts). */
  attachments?: ChatAttachment[];
  /** The text the user had selected in a page when they sent it. */
  quote?: ChatQuote | null;
  /** The skill the message runs. */
  skill?: { id: string; title: string } | null;
}

export interface ChatQuote {
  pageId: string;
  blockId: string | null;
  text: string;
}

export interface ReplyChanges {
  pages: { id: string; title: string; created: boolean }[];
  review: "pending" | "kept" | "undone";
}

/** Keep every reply of yours still waiting for review on this page (the page banner's Keep). */
export async function keepPageChanges(pageId: string): Promise<void> {
  await api.post("/api/ai/changes/keep", { pageId });
  window.dispatchEvent(new Event(AI_REVIEW_CHANGED));
}

/** Undo, redo or keep what a reply changed. Undo/redo throw a ReviewConflict when a page changed since. */
export async function reviewReply(
  messageId: string,
  action: "undo" | "redo" | "keep",
  force = false,
): Promise<ReplyChanges | null> {
  const res = await fetch(`/api/ai/messages/${encodeURIComponent(messageId)}/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ force }),
  });
  const data = (await res.json().catch(() => ({}))) as { changes?: ReplyChanges | null; error?: string; changedSince?: string[] };
  if (res.status === 409 && data.changedSince?.length) throw new ReviewConflict(data.error ?? "Edited since.", data.changedSince);
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status);
  window.dispatchEvent(new Event(AI_REVIEW_CHANGED));
  return data.changes ?? null;
}

/**
 * Restore a page-history entry: put the page back as it was before it (or move
 * a new page to Trash, or a trashed one out). Without `force`, returns how many
 * later changes to the page a restore would also take back, and does nothing.
 */
export async function restoreActivity(id: string, force = false): Promise<{ later: number } | null> {
  const res = await fetch(`/api/activity/${encodeURIComponent(id)}/restore`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ force }),
  });
  const data = (await res.json().catch(() => ({}))) as { later?: number; error?: string };
  if (res.status === 409 && data.later) return { later: data.later };
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status);
  return null;
}

export class ReviewConflict extends Error {
  readonly pages: string[];
  constructor(message: string, pages: string[]) {
    super(message);
    this.pages = pages;
  }
}

/** Fired on window when a reply's changes are kept, undone or redone, so every view of them refreshes. */
export const AI_REVIEW_CHANGED = "kv-ai-review-changed";

export interface ChatAttachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: "image" | "pdf" | "text";
}

/** Upload a file for a chat message; only you can read it back. Send its id with the message. */
export async function uploadAttachment(file: Blob, name: string): Promise<ChatAttachment> {
  const res = await fetch(`/api/ai/attachments/${uuid()}?name=${encodeURIComponent(name)}`, {
    method: "PUT",
    body: file,
    headers: file.type ? { "Content-Type": file.type } : undefined,
    credentials: "same-origin",
  });
  const data = (await res.json().catch(() => ({}))) as { attachment?: ChatAttachment; error?: string };
  if (!res.ok || !data.attachment) throw new ApiError(data.error ?? "Upload failed", res.status);
  return data.attachment;
}

/** A UUID even off HTTPS (the server checks page, file and attachment ids are UUIDs). */
export function uuid(): string {
  if (typeof crypto.randomUUID === "function" && isSecureContext) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Calls `onEvent` for each SSE event in a response body until it ends. */
async function readSse(body: ReadableStream<Uint8Array>, onEvent: (event: string, data: string) => boolean | void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const raw = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        let event = "message";
        let data = "";
        for (const line of raw.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data += line.slice(5).trimStart();
        }
        if (data && onEvent(event, data) === true) return;
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

/**
 * Follow a reply the server is writing, from character `after` on. If the
 * connection drops it reconnects from the last offset it saw, so no text is
 * lost or repeated. Resolves with the reply's final status, or null if
 * `signal` aborts first (which only stops reading: the reply keeps going).
 */
export async function followReply(
  threadId: string,
  messageId: string,
  after: number,
  onDelta: (text: string, offset: number) => void,
  signal: AbortSignal,
  onSteps?: (steps: ToolActivity[], current: string | null) => void,
): Promise<{ status: ReplyStatus; error: string | null } | null> {
  let offset = after;
  let delay = 500;
  while (!signal.aborted) {
    const got: { end?: { status: ReplyStatus; error: string | null } } = {};
    try {
      const url = `/api/ai/threads/${encodeURIComponent(threadId)}/stream?message=${encodeURIComponent(messageId)}&after=${offset}`;
      const res = await fetch(url, { signal });
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        // Gone or not ours: retrying won't help.
        if (res.status === 401 || res.status === 403 || res.status === 404)
          throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status);
      } else {
        await readSse(res.body, (event, data) => {
          if (event === "delta") {
            const d = JSON.parse(data) as { text: string; offset: number };
            if (d.offset <= offset) return; // already have it
            const text = d.text.slice(d.text.length - (d.offset - offset));
            offset = d.offset;
            delay = 500;
            onDelta(text, offset);
          } else if (event === "steps") {
            const d = JSON.parse(data) as { steps: ToolActivity[]; current?: string | null };
            onSteps?.(d.steps, d.current ?? null);
          } else if (event === "end") {
            got.end = JSON.parse(data) as { status: ReplyStatus; error: string | null };
            return true;
          }
        });
      }
    } catch (err) {
      if (signal.aborted) return null;
      if (err instanceof ApiError) throw err;
    }
    if (got.end) return got.end;
    if (signal.aborted) return null;
    // Dropped mid-reply (network blip, server restart, sleeping laptop): try again.
    await new Promise<void>((r) => {
      const t = setTimeout(r, delay);
      signal.addEventListener("abort", () => (clearTimeout(t), r()), { once: true });
    });
    delay = Math.min(delay * 2, 8_000);
  }
  return null;
}

/** Random id. `crypto.randomUUID` only exists on HTTPS/localhost, so fall back for LAN HTTP. */
export function uid(): string {
  if (typeof crypto.randomUUID === "function" && isSecureContext) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
