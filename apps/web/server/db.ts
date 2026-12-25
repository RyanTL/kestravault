import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { dropTypeChecks } from "./db-migrate.ts";

// ── Storage ──────────────────────────────────────────────────────────────────
// One SQLite file holds the whole workspace. It uses a hierarchical block-page record model
// (see apps/web/README.md): every page is a record with an upward
// `parent_id` pointer used for tree rendering *and* permission resolution, and
// its body is a Yjs document (the `docs` table) that the collaboration server
// owns. A plain-text snapshot of each body is derived server-side on every
// store so search and AI context never depend on what a client claims.
//
// node:sqlite is built into Node ≥ 22.13, so the self-hosted image needs no
// native build step.

export const DATA_DIR = resolve(process.env.DATA_DIR ?? join(process.cwd(), "data"));
mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(join(DATA_DIR, "kestravault.db"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  color TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS invites (
  token TEXT PRIMARY KEY,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_by TEXT
);
-- One-time links that set a new password (server/auth.ts). Only a hash of the
-- token is kept; created_by is NULL when the server's own command made it.
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE TABLE IF NOT EXISTS pages (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES pages(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  icon TEXT,
  position REAL NOT NULL DEFAULT 0,
  private_owner TEXT REFERENCES users(id) ON DELETE CASCADE,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT,
  deleted_at INTEGER,
  text TEXT NOT NULL DEFAULT '',
  pending_md TEXT
);
CREATE INDEX IF NOT EXISTS pages_parent ON pages(parent_id);
CREATE INDEX IF NOT EXISTS pages_order ON pages(parent_id, position);
CREATE TABLE IF NOT EXISTS docs (
  name TEXT PRIMARY KEY,
  data BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS favorites (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, page_id)
);
CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  block_id TEXT,
  quote TEXT,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS comments_page ON comments(page_id);
-- Inline @-mentions in page bodies (shared/mention.ts), one row per page or
-- person mentioned in a block (kind 'link': a page linked to without a mention), rebuilt on every save (pages.ts syncMentions):
-- backlinks, keeping text snapshots' page titles current, and telling people
-- they were mentioned. block_id is '' for a mention still in pending Markdown.
CREATE TABLE IF NOT EXISTS page_mentions (
  source_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  block_id TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (source_id, kind, target_id, block_id)
);
CREATE INDEX IF NOT EXISTS page_mentions_target ON page_mentions(kind, target_id);
-- "Ryan mentioned you in Roadmap": a person @-mentioned by someone else, for their Inbox.
CREATE TABLE IF NOT EXISTS mention_notices (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  block_id TEXT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  by_user TEXT REFERENCES users(id) ON DELETE SET NULL,
  quote TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mention_notices_user ON mention_notices(user_id, created_at);
-- What a button's "Send notification to" told someone (server/actions.ts), for their Inbox.
CREATE TABLE IF NOT EXISTS action_notices (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  by_user TEXT REFERENCES users(id) ON DELETE SET NULL,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS action_notices_user ON action_notices(user_id, created_at);
-- Dates with a reminder (server/reminders.ts): a date mention in a page's body (block_id, '' while it's pending
-- Markdown) or a row's Date property (property_id). people: who it's for, [] for user_id, who set it.
CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  block_id TEXT,
  property_id TEXT REFERENCES db_properties(id) ON DELETE CASCADE,
  value TEXT NOT NULL,
  remind TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  people TEXT NOT NULL DEFAULT '[]',
  line TEXT NOT NULL DEFAULT '',
  fire_at INTEGER NOT NULL,
  fired_at INTEGER
);
CREATE INDEX IF NOT EXISTS reminders_due ON reminders(fire_at) WHERE fired_at IS NULL;
CREATE INDEX IF NOT EXISTS reminders_page ON reminders(page_id);
-- The ones that went off, for their person's Inbox.
CREATE TABLE IF NOT EXISTS reminder_notices (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  block_id TEXT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  value TEXT NOT NULL,
  line TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reminder_notices_user ON reminder_notices(user_id, created_at);
CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  messages TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
-- Databases: a page whose child pages are rows. The schema (typed properties)
-- and saved views belong to the database page; each row page stores one value
-- per property. "Name" is the row page's own title, not a property.
CREATE TABLE IF NOT EXISTS databases (
  page_id TEXT PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS db_properties (
  id TEXT PRIMARY KEY,
  database_id TEXT NOT NULL REFERENCES databases(page_id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '[]',
  position REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS db_properties_db ON db_properties(database_id);
CREATE TABLE IF NOT EXISTS db_values (
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  property_id TEXT NOT NULL REFERENCES db_properties(id) ON DELETE CASCADE,
  value TEXT NOT NULL,
  PRIMARY KEY (page_id, property_id)
);
CREATE INDEX IF NOT EXISTS db_values_prop ON db_values(property_id);
CREATE TABLE IF NOT EXISTS db_views (
  id TEXT PRIMARY KEY,
  database_id TEXT NOT NULL REFERENCES databases(page_id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',
  position REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS db_views_db ON db_views(database_id);
-- Templates for a database's new rows (database templates): the title,
-- icon and property values a new row starts with, by property id as in
-- db_values. The body is its own Yjs document in docs, named "template:<id>".
-- deleted_at: taken out of the New menu but kept, so it can come back.
CREATE TABLE IF NOT EXISTS db_templates (
  id TEXT PRIMARY KEY,
  database_id TEXT NOT NULL REFERENCES databases(page_id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  icon TEXT,
  props TEXT NOT NULL DEFAULT '{}',
  position REAL NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS db_templates_db ON db_templates(database_id);
-- Uploaded files (images in pages, covers, files brought in by an import).
-- Each belongs to a page, and only people who can open that page can fetch it,
-- so a private page's images stay private. Kept in SQLite so backups have them.
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS files_page ON files(page_id);
-- Synced blocks (server/synced.ts): content shown on several pages at once. It
-- is a Yjs document of its own in docs, named "synced:<id>"; page_id is the page
-- the original sits on, whose readers can open it. private_owner only counts
-- once that page is gone for good while a page of someone else still shows it.
-- synced_refs: the pages with a block for it, rebuilt on every save of a page.
CREATE TABLE IF NOT EXISTS synced_blocks (
  id TEXT PRIMARY KEY,
  page_id TEXT REFERENCES pages(id) ON DELETE SET NULL,
  private_owner TEXT,
  text TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS synced_blocks_page ON synced_blocks(page_id);
CREATE TABLE IF NOT EXISTS synced_refs (
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  synced_id TEXT NOT NULL,
  PRIMARY KEY (page_id, synced_id)
);
CREATE INDEX IF NOT EXISTS synced_refs_synced ON synced_refs(synced_id);
-- Personal access tokens for AI agents (MCP clients). Only a SHA-256 of the
-- token is kept; the token itself is shown once, when it's created.
CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS api_tokens_user ON api_tokens(user_id);
-- OAuth 2.1 for MCP connectors (claude.ai, ChatGPT): apps register
-- themselves, a person approves one (a grant), and the app gets short-lived
-- access tokens plus a refresh token. Tokens and codes are stored hashed.
CREATE TABLE IF NOT EXISTS oauth_clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  auth_method TEXT NOT NULL,
  secret_hash TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_grants (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS oauth_grants_user ON oauth_grants(user_id);
CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_tokens_grant ON oauth_tokens(grant_id);
-- Kestra AI chat threads (server/threads.ts). Replies are generated on the
-- server and written into their message row as they stream, so a reader can
-- reconnect from any offset. status: streaming | done | error | stopped |
-- interrupted (the server restarted mid-reply). No CHECK on status so new
-- states stay additive. The legacy chats table above is imported once.
CREATE TABLE IF NOT EXISTS ai_threads (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  page_id TEXT REFERENCES pages(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_threads_user ON ai_threads(user_id, updated_at);
CREATE TABLE IF NOT EXISTS ai_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES ai_threads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'done',
  error TEXT,
  model TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (thread_id, seq)
);
CREATE INDEX IF NOT EXISTS ai_messages_status ON ai_messages(status);
-- Files added to a chat message (server/attachments.ts): readable only by the
-- person who uploaded them. Messages list their ids in ai_messages.attachments.
CREATE TABLE IF NOT EXISTS ai_attachments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_at INTEGER NOT NULL
);
-- What an AI reply changed, so it can be undone (server/ai-changes.ts): one
-- row per page the reply touched, holding the page as it was just before the
-- first edit ("before") and as the reply left it ("after", written when the
-- reply ends). kind: body (the page's document) | meta (title, icon, place and
-- a row's property values) | created (the reply made the page; undo trashes it).
CREATE TABLE IF NOT EXISTS ai_changes (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES ai_messages(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  before TEXT,
  after TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_changes_message ON ai_changes(message_id);
CREATE INDEX IF NOT EXISTS ai_changes_page ON ai_changes(page_id);
-- Page history for the Inbox's "All updates" (page updates): who
-- made, edited, renamed, trashed or restored each page. One person's run of
-- edits to a page folds into one row (see activity.ts), which keeps the text
-- and title from before the run and as the run left them, for the diff.
-- kind: created | edited | trashed | restored.
CREATE TABLE IF NOT EXISTS page_activity (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  before_title TEXT,
  after_title TEXT,
  before_text TEXT,
  after_text TEXT
);
CREATE INDEX IF NOT EXISTS page_activity_page ON page_activity(page_id, updated_at);
CREATE INDEX IF NOT EXISTS page_activity_time ON page_activity(updated_at);
-- What Kestra AI does for a person on a schedule (server/routines.ts), and each time it did. time_zone: the
-- schedule's times are a clock's there. next_run_at NULL: it won't run again. thread_id: the chat it answers in.
CREATE TABLE IF NOT EXISTS routines (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  schedule TEXT NOT NULL,
  time_zone TEXT NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  pause_reason TEXT,
  next_run_at INTEGER,
  thread_id TEXT REFERENCES ai_threads(id) ON DELETE SET NULL,
  model TEXT,
  via TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS routines_user ON routines(user_id);
CREATE INDEX IF NOT EXISTS routines_due ON routines(next_run_at);
CREATE TABLE IF NOT EXISTS routine_runs (
  id TEXT PRIMARY KEY,
  routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  thread_id TEXT REFERENCES ai_threads(id) ON DELETE SET NULL,
  message_id TEXT,
  status TEXT NOT NULL,
  error TEXT,
  summary TEXT,
  due_at INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  tokens INTEGER,
  cost REAL
);
CREATE INDEX IF NOT EXISTS routine_runs_routine ON routine_runs(routine_id, started_at);
-- What a database does by itself (server/automations.ts). user_id: who it works as, whoever last said what it does.
CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY,
  database_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  view_id TEXT,
  trigger TEXT NOT NULL,
  steps TEXT NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  pause_reason TEXT,
  next_run_at INTEGER,
  made INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  via TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS automations_database ON automations(database_id);
CREATE INDEX IF NOT EXISTS automations_due ON automations(next_run_at);
CREATE TABLE IF NOT EXISTS automation_runs (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  page_id TEXT,
  status TEXT NOT NULL,
  error TEXT,
  did TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS automation_runs_automation ON automation_runs(automation_id, at);
-- Addresses that start an automation from outside (server/automations.ts).
CREATE TABLE IF NOT EXISTS automation_hooks (
  automation_id TEXT PRIMARY KEY REFERENCES automations(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE
);
-- Columns the AI fills in (server/autofill.ts).
CREATE TABLE IF NOT EXISTS db_autofill (
  property_id TEXT PRIMARY KEY REFERENCES db_properties(id) ON DELETE CASCADE,
  database_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  instructions TEXT NOT NULL,
  auto INTEGER NOT NULL DEFAULT 1,
  error TEXT
);
-- Views other calendar apps subscribe to (server/calendarFeed.ts).
CREATE TABLE IF NOT EXISTS calendar_feeds (
  token TEXT PRIMARY KEY,
  database_id TEXT NOT NULL,
  view_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
-- What a person let an HTML block use (server/htmlBlocks.ts).
CREATE TABLE IF NOT EXISTS html_access (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  block_id TEXT NOT NULL,
  item TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, block_id, item)
);
-- How each person has a skill set up (server/skills.ts); NULL is the default. skill_uses: when they used it.
CREATE TABLE IF NOT EXISTS skill_prefs (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  enabled INTEGER,
  auto INTEGER,
  connected INTEGER,
  in_page INTEGER,
  in_chat INTEGER,
  PRIMARY KEY (user_id, page_id)
);
CREATE TABLE IF NOT EXISTS skill_uses (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  used_at INTEGER NOT NULL,
  via TEXT
);
CREATE INDEX IF NOT EXISTS skill_uses_user ON skill_uses(user_id, used_at);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

// Property and view types are validated in databases.ts, not by a CHECK that a
// new type would have to fight: drop the constraint from databases made before.
dropTypeChecks(db);

// Columns added after first release: add them to existing databases in place.
const pageCols = (db.prepare("PRAGMA table_info(pages)").all() as { name: string }[]).map((c) => c.name);
// A database row's property values as text ("Status: Done · Points: 5"),
// derived in databases.ts so search and AI context see them like body text.
if (!pageCols.includes("props_text")) db.exec("ALTER TABLE pages ADD COLUMN props_text TEXT NOT NULL DEFAULT ''");
// 1 when the page is locked from AI (its sub-pages inherit it): the built-in
// assistant and /mcp agents see only its title. See aiLockedIds in pages.ts.
// "Lock page": its text, title and look stay as they are until someone unlocks it.
if (!pageCols.includes("edit_locked")) db.exec("ALTER TABLE pages ADD COLUMN edit_locked INTEGER NOT NULL DEFAULT 0");
if (!pageCols.includes("ai_locked")) db.exec("ALTER TABLE pages ADD COLUMN ai_locked INTEGER NOT NULL DEFAULT 0");
// When the page was archived (it and its sub-pages share the time), or NULL.
// Archived pages leave the sidebar, database views and everything AI can see,
// but stay readable from the Archive. See archivePage in pages.ts.
if (!pageCols.includes("archived_at")) db.exec("ALTER TABLE pages ADD COLUMN archived_at INTEGER");
// A cover image across the top of the page (page cover): a URL, either
// an outside image or one of the workspace's own files (/api/files/:id). NULL: none.
if (!pageCols.includes("cover")) db.exec("ALTER TABLE pages ADD COLUMN cover TEXT");
// A line of text under the title (database description). NULL: none.
if (!pageCols.includes("description")) db.exec("ALTER TABLE pages ADD COLUMN description TEXT");
// A title with @-mentions, as `@[label](target)` tokens (shared/mention.ts); `title` keeps its words. NULL when it has none.
if (!pageCols.includes("title_md")) db.exec("ALTER TABLE pages ADD COLUMN title_md TEXT");
// 1 when the page is a skill, instructions an AI follows (server/skills.ts); on a database, every row is one.
if (!pageCols.includes("is_skill")) db.exec("ALTER TABLE pages ADD COLUMN is_skill INTEGER NOT NULL DEFAULT 0");
// How the page looks to everyone: its font ("serif" or "mono"), small text and full width. NULL: never set, so
// what a device chose for itself before these were the page's own still counts there.
for (const [col, type] of [["font", "TEXT"], ["small_text", "INTEGER"], ["full_width", "INTEGER"]] as const)
  if (!pageCols.includes(col)) db.exec(`ALTER TABLE pages ADD COLUMN ${col} ${type}`);
// Where a person is, as their app last said: for the times they set (server/routines.ts).
const userCols = (db.prepare("PRAGMA table_info(users)").all() as { name: string }[]).map((c) => c.name);
if (!userCols.includes("time_zone")) db.exec("ALTER TABLE users ADD COLUMN time_zone TEXT");
// A template's title with @-mentions, as in pages; and when it adds a row by itself ("Duplicate every…"):
// JSON (shared/repeat.ts), whose rows they are, when the next one is due and how many it has added. NULL: it doesn't.
const templateCols = (db.prepare("PRAGMA table_info(db_templates)").all() as { name: string }[]).map((c) => c.name);
for (const col of ["title_md TEXT", "repeat TEXT", "repeat_by TEXT", "repeat_next INTEGER", "repeat_made INTEGER NOT NULL DEFAULT 0"])
  if (!templateCols.includes(col.split(" ")[0]!)) db.exec(`ALTER TABLE db_templates ADD COLUMN ${col}`);
db.exec("CREATE INDEX IF NOT EXISTS db_templates_due ON db_templates(repeat_next) WHERE repeat_next IS NOT NULL");
const dbCols = (db.prepare("PRAGMA table_info(databases)").all() as { name: string }[]).map((c) => c.name);
// A task database ("Tasks"): JSON naming its Status, Assignee and Due
// property ids, so My Tasks can gather rows across databases. NULL otherwise.
if (!dbCols.includes("tasks")) db.exec("ALTER TABLE databases ADD COLUMN tasks TEXT");
// A person's memory (server/memories.ts): JSON naming its Type and Saved by property ids. NULL otherwise.
if (!dbCols.includes("memory")) db.exec("ALTER TABLE databases ADD COLUMN memory TEXT");
// What the title column is called ("Company", "Task"); NULL reads as "Name".
if (!dbCols.includes("title_name")) db.exec("ALTER TABLE databases ADD COLUMN title_name TEXT");
// The template the New button uses (a db_templates id); NULL: an empty page.
if (!dbCols.includes("default_template")) db.exec("ALTER TABLE databases ADD COLUMN default_template TEXT");
// Sub-items: the id of the relation to this same database that holds each row's parent ("Parent item"). NULL: off.
// Dependencies: JSON { blockedBy (a relation to this same database), shift, avoidWeekends }. NULL: off.
if (!dbCols.includes("dependencies")) db.exec("ALTER TABLE databases ADD COLUMN dependencies TEXT");
if (!dbCols.includes("sub_items")) db.exec("ALTER TABLE databases ADD COLUMN sub_items TEXT");
// A linked view of a database ("Linked view of database"): a block in
// another page that shows this database's rows through views of its own. Those
// views carry the block's link id; NULL is one of the database's own views.
const viewCols = (db.prepare("PRAGMA table_info(db_views)").all() as { name: string }[]).map((c) => c.name);
if (!viewCols.includes("link_id")) db.exec("ALTER TABLE db_views ADD COLUMN link_id TEXT");
db.exec("CREATE INDEX IF NOT EXISTS db_views_link ON db_views(link_id)");
// Per-property settings as JSON: a relation's target database and synced
// property, a rollup's relation / target / function, a number's display format.
// NULL for every other type.
const propCols = (db.prepare("PRAGMA table_info(db_properties)").all() as { name: string }[]).map((c) => c.name);
if (!propCols.includes("config")) db.exec("ALTER TABLE db_properties ADD COLUMN config TEXT");
// An ID property: the last number it gave a row, so a deleted row's is never given again.
if (!propCols.includes("counter")) db.exec("ALTER TABLE db_properties ADD COLUMN counter INTEGER NOT NULL DEFAULT 0");
// What a property is for, in its people's words: the ⓘ beside its name.
if (!propCols.includes("description")) db.exec("ALTER TABLE db_properties ADD COLUMN description TEXT");
// A date range's end day or time ("End date"), beside its start in
// `value`, so builds from before ranges still read the start. NULL otherwise.
const valueCols = (db.prepare("PRAGMA table_info(db_values)").all() as { name: string }[]).map((c) => c.name);
if (!valueCols.includes("end_value")) db.exec("ALTER TABLE db_values ADD COLUMN end_value TEXT");
// The workspace tools an AI reply used, as JSON ("Searched pages", "Edited Roadmap").
const aiMsgCols = (db.prepare("PRAGMA table_info(ai_messages)").all() as { name: string }[]).map((c) => c.name);
if (!aiMsgCols.includes("steps")) db.exec("ALTER TABLE ai_messages ADD COLUMN steps TEXT");
// The files a user message carries, as JSON [{id, name, mime, size, kind}] (see attachments.ts).
if (!aiMsgCols.includes("attachments")) db.exec("ALTER TABLE ai_messages ADD COLUMN attachments TEXT");
// The page text a user message was sent about, as JSON {pageId, blockId, text}.
if (!aiMsgCols.includes("quote")) db.exec("ALTER TABLE ai_messages ADD COLUMN quote TEXT");
// The skill a user message runs, as JSON {id, title} (server/skills.ts).
if (!aiMsgCols.includes("skill")) db.exec("ALTER TABLE ai_messages ADD COLUMN skill TEXT");
// What the person did with the pages a reply changed (ai_changes): NULL while
// it waits for review, "kept" or "undone".
if (!aiMsgCols.includes("review")) db.exec("ALTER TABLE ai_messages ADD COLUMN review TEXT");
const activityCols = (db.prepare("PRAGMA table_info(page_activity)").all() as { name: string }[]).map((c) => c.name);
// The agent that made a change as its person: an MCP token's or connected
// app's name, or "Kestra AI". NULL when they did it themselves in the app.
if (!activityCols.includes("via")) db.exec("ALTER TABLE page_activity ADD COLUMN via TEXT");
// The page's document as it was before an edit run (a compacted Yjs update),
// so the Inbox can put it back. NULL for a run that only renamed the page.
if (!activityCols.includes("before_doc")) db.exec("ALTER TABLE page_activity ADD COLUMN before_doc BLOB");
// For entries that change data rather than text (kind values | column | view |
// comment): what each thing was before the run and after it, as JSON keyed by
// property, column, view or comment id (DataChanges in activity.ts).
if (!activityCols.includes("data")) db.exec("ALTER TABLE page_activity ADD COLUMN data TEXT");

// The automation a notification came from (server/automations.ts); NULL from a person, a button or a form.
if (!(db.prepare("PRAGMA table_info(action_notices)").all() as { name: string }[]).some((c) => c.name === "via")) db.exec("ALTER TABLE action_notices ADD COLUMN via TEXT");
// The agent that wrote a comment as its person (see page_activity.via).
const commentCols = (db.prepare("PRAGMA table_info(comments)").all() as { name: string }[]).map((c) => c.name);
if (!commentCols.includes("via")) db.exec("ALTER TABLE comments ADD COLUMN via TEXT");
// Threads (server/comments.ts): the comment a reply is under, when it was edited, where its text is, its words
// with mentions, and the message of Kestra AI's it shows.
for (const c of ["parent_id TEXT", "edited_at INTEGER", "anchor TEXT", "body_md TEXT", "ai_message_id TEXT"])
  if (!commentCols.includes(c.split(" ")[0]!)) db.exec(`ALTER TABLE comments ADD COLUMN ${c}`);
// A suggested edit (server/suggestions.ts): what it changes as JSON, whether it was accepted or rejected, and
// 1 in gone when it isn't in the page any more (undone while it was being typed).
for (const c of ["suggestion TEXT", "outcome TEXT", "gone INTEGER NOT NULL DEFAULT 0"])
  if (!commentCols.includes(c.split(" ")[0]!)) db.exec(`ALTER TABLE comments ADD COLUMN ${c}`);
db.exec(`
CREATE INDEX IF NOT EXISTS comments_parent ON comments(parent_id);
CREATE TABLE IF NOT EXISTS comment_reactions (
  comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (comment_id, user_id, emoji)
);
-- Reactions to a page itself, from a database's feed.
CREATE TABLE IF NOT EXISTS page_reactions (
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (page_id, user_id, emoji)
);
`);

// What an outside address leads to (server/linkPreviews.ts), for bookmarks and
// link mentions: a page keeps only the address. `ok` is 0 when the site couldn't
// be read; it's tried again later. `embed` is 1 when the site lets others show it in a frame.
db.exec(`
CREATE TABLE IF NOT EXISTS link_previews (
  url TEXT PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  ok INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  site TEXT NOT NULL DEFAULT '',
  embed INTEGER NOT NULL DEFAULT 0,
  image BLOB,
  image_mime TEXT,
  icon BLOB,
  icon_mime TEXT,
  fetched_at INTEGER NOT NULL
);
`);

// ── Full-text search ─────────────────────────────────────────────────────────
// `pages_fts` is an FTS5 index over each page's title, body text and property
// text, so search ranks by relevance (bm25) instead of scanning with LIKE. It
// keeps its own copy of the text keyed by the page's rowid, with the page id
// alongside: VACUUM or a restored backup may renumber rowids, so queries join
// on the id and startup rebuilds the index whenever it has drifted from
// `pages`. Triggers keep it in step with every write, cascaded deletes
// included. If this SQLite lacks FTS5, `ftsReady` stays false and search
// falls back to LIKE.
export const ftsReady = setUpPagesFts();

function setUpPagesFts(): boolean {
  try {
    db.exec(`
CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(
  page_id UNINDEXED, title, text, props_text, tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS pages_fts_ai AFTER INSERT ON pages BEGIN
  INSERT INTO pages_fts (rowid, page_id, title, text, props_text)
  VALUES (new.rowid, new.id, new.title, new.text, new.props_text);
END;
CREATE TRIGGER IF NOT EXISTS pages_fts_ad AFTER DELETE ON pages BEGIN
  DELETE FROM pages_fts WHERE rowid = old.rowid;
END;
CREATE TRIGGER IF NOT EXISTS pages_fts_au AFTER UPDATE OF id, title, text, props_text ON pages BEGIN
  DELETE FROM pages_fts WHERE rowid = old.rowid;
  INSERT INTO pages_fts (rowid, page_id, title, text, props_text)
  VALUES (new.rowid, new.id, new.title, new.text, new.props_text);
END;
`);
    syncPagesFts();
    return true;
  } catch (err) {
    console.warn("Full-text search unavailable, using plain matching:", (err as Error).message);
    return false;
  }
}

/** Rebuild `pages_fts` from `pages` when the two disagree. Returns true if it rebuilt. */
export function syncPagesFts(): boolean {
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  const drifted =
    count("SELECT COUNT(*) AS n FROM pages") !== count("SELECT COUNT(*) AS n FROM pages_fts") ||
    count(
      `SELECT COUNT(*) AS n FROM pages_fts f LEFT JOIN pages p ON p.rowid = f.rowid
       WHERE p.id IS NULL OR p.id IS NOT f.page_id OR p.title IS NOT f.title
          OR p.text IS NOT f.text OR p.props_text IS NOT f.props_text`,
    ) > 0;
  if (!drifted) return false;
  db.exec("BEGIN");
  try {
    db.exec(`DELETE FROM pages_fts;
INSERT INTO pages_fts (rowid, page_id, title, text, props_text) SELECT rowid, id, title, text, props_text FROM pages;`);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return true;
}

export function getSetting(key: string): string | undefined {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value;
}

export function setSetting(key: string, value: string | null): void {
  if (value === null) db.prepare("DELETE FROM settings WHERE key = ?").run(key);
  else
    db.prepare(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(key, value);
}
