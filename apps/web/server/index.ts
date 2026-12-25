import { knowsEveryBlock } from "../shared/docversion.ts";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { IncomingMessage } from "node:http";
import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { streamSSE } from "hono/streaming";
import { createAdaptorServer } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hocuspocus } from "@hocuspocus/server";
import { Database } from "@hocuspocus/extension-database";
import { WebSocketServer } from "ws";
import * as Y from "yjs";
import { db, getSetting, setSetting } from "./db.ts";
import { scheduleBackups } from "./backup.ts";
import { convertTableToDatabase } from "./table-database.ts";
import { importCsv, undoCsv, type CsvImport } from "./csv.ts";
import {
  SESSION_COOKIE,
  consumeInvite,
  createApiToken,
  createInvite,
  createSession,
  deleteApiToken,
  createUser,
  deleteSession,
  findUserByEmail,
  inviteIsValid,
  changePassword,
  createPasswordReset,
  MIN_PASSWORD_LENGTH,
  passwordResetUser,
  resetPassword,
  listApiTokens,
  listUsers,
  readCookie,
  apiTokenName,
  sessionUser,
  userCount,
  userForApiToken,
  userForSession,
  verifyPassword,
  type User,
} from "./auth.ts";
import {
  breadcrumbs,
  canAccess,
  clearPendingImport,
  FRAGMENT,
  PAGE_FONTS,
  type PageFont,
  aiLockedIds,
  archivePage,
  createPage,
  docName,
  docsForSync,
  materializePending,
  placeMovedPage,
  placeUnplacedSubpages,
  unplacePage,
  getPage,
  listVisible,
  loadDoc,
  pageIdFromDoc,
  linesLinking,
  pagePost,
  pagePreview,
  mentionedBy,
  onBacklinks,
  refreshPageTexts,
  pageText,
  pendingImport,
  purgePage,
  storeDoc,
  toDto,
  trashPage,
  unarchivePage,
  updatePage,
  mentionNotices,
  onMentionNotice,
} from "./pages.ts";
import type { PageRow } from "./pages.ts";
import {
  addProperty,
  addView,
  connectedDatabases,
  createDatabase,
  createLink,
  createRow,
  deleteProperty,
  duplicateProperty,
  deleteView,
  getDatabase,
  pageWithId,
  searchWithIds,
  isDatabase,
  relationDatabases,
  setRowReminders,
  setManyRowValues,
  setRowValues,
  updateDatabase,
  updateProperty,
  updateView,
} from "./databases.ts";
import {
  canOpenTemplateDoc,
  createRowFromTemplate,
  createTemplate,
  duplicateTemplate,
  onRepeat,
  startRepeats,
  deleteTemplate,
  setDefaultTemplate,
  templateIdFromDoc,
  templatesOf,
  updateTemplate,
  useTemplateDocs,
} from "./templates.ts";
import { duplicateWithContents } from "./duplicate.ts";
import {
  canOpenSynced,
  copySyncedFiles,
  createSynced,
  onSyncedChange,
  refreshLinkText,
  syncedDocName,
  syncedIdFromDoc,
  syncedInfo,
  syncedOn,
  unsyncAll,
  useSyncedDocs,
} from "./synced.ts";
import {
  CommentError,
  addComment,
  deleteComment,
  editComment,
  inboxComments,
  listComments,
  onCommentsChanged,
  pageReactions,
  reactToPage,
  react,
  resolveComment,
} from "./comments.ts";
import { settleSuggestion, startSuggestion } from "./suggestions.ts";
import { askInThread } from "./comment-ai.ts";
import { MAX_MOVED_BLOCKS, blockLastEdit, moveBlocks, type BlockPlace } from "./block-moves.ts";
import { importPages } from "./import.ts";
import { MAX_FILE_BYTES, filesForSync, readFile, saveFile } from "./files.ts";
import { PlaceError, geocoder, mapStyles, placeAt, searchPlaces } from "./places.ts";
import { isPoint } from "../shared/place.ts";
import { knownPreview, linksInDoc, onLinkNamed, preview, previewPicture } from "./linkPreviews.ts";
import { allowForBlock, allowedBlocks, blockData, databasesFor } from "./htmlBlocks.ts";
import { webAddress } from "../shared/links.ts";
import {
  activityDetail,
  asRestore,
  currentAgent,
  currentRestore,
  getActivity,
  listActivity,
  onActivity,
  pageEditDetail,
  pageEdits,
  trashedBy,
} from "./activity.ts";
import { MAX_ATTACHMENT_BYTES, MAX_PER_MESSAGE, attachmentsMeta, readAttachment, saveAttachment } from "./attachments.ts";
import { createTask, listMyTasks, listTaskDatabases, makeTaskDatabase, setTaskDone, toTaskDatabaseDto } from "./tasks.ts";
import {
  aiAuth,
  aiModels,
  aiStatus,
  asEffort,
  generate,
  isKeyProvider,
  keyFromEnv,
  keySetting,
  type AiModel,
  type ChatMessage,
} from "./ai.ts";
import type { ToolActivity } from "./ai-tools.ts";
import { ChangesError, keepPage, keepReply, pendingForPage, revertReply } from "./ai-changes.ts";
import { grokLoginState, grokSignOut, startGrokLogin } from "./grok-plan.ts";
import { KEY_PROVIDERS } from "./openai-compat.ts";
import { needsPageParser } from "./markdown.ts";
import { handleMcp, type McpContext } from "./mcp.ts";
import { accessTokenApp, listGrants, revokeGrant, userForAccessToken } from "./oauth.ts";
import { oauthRoutes } from "./oauth-http.ts";
import {
  createThread,
  deleteThread,
  finishInlineEdit,
  getThread,
  importLegacyChats,
  listThreads,
  markInterrupted,
  MAX_QUOTE,
  type Quote,
  recordInlineEdit,
  renameThread,
  startReply,
  stopReply,
  streamMessage,
  streamTarget,
  ThreadError,
} from "./threads.ts";
import {
  autoMacInstaller,
  InstallerError,
  installerStream,
  macInstaller,
  removeMacInstaller,
  saveMacInstaller,
} from "./desktop.ts";
import {
  aiPageContext,
  htmlPrompt,
  htmlSystem,
  chatSystemFor,
  inlinePrompt,
  inlineSystem,
  skillInstruction,
  writePrompt,
  writeSystem,
  type ChatScope,
} from "./prompts.ts";
import { FormError, formImage, limitWeb, openForm, submitForm, type AnswerFile } from "./forms.ts";
import { MAX_RESPONSE_BYTES, type Answers } from "../shared/dbform.ts";
import { listMemories, memoryDatabase } from "./memories.ts";
import { restoreEntry, restoreFromTrash } from "./restore.ts";
import { inboxNotices, nothingDone, onNotice, runSteps, type Done } from "./actions.ts";
import { fillAll, getAutofill, setAutofill, setAutofillDeps } from "./autofill.ts";
import { calendarFeed, feedToken, stopFeed } from "./calendarFeed.ts";
import { receiveHook, createAutomation, deleteAutomation, listAutomations, onAutomation, runAutomation, setAutomationDeps, settleAutomations, startAutomations, getAutomation, updateAutomation, type AutomationInput } from "./automations.ts";
import { cleanSteps, type VarValue } from "../shared/actions.ts";
import { inboxReminders, onReminder, rezoneReminders, startReminders, upcomingReminders } from "./reminders.ts";
import { runNow, startScheduler, type RunnerDeps } from "./routine-runner.ts";
import { createRoutine, deleteRoutine, getRoutine, inboxRuns, listRoutines, noteTimeZone, updateRoutine, type RoutineInput } from "./routines.ts";
import { isSkill, listSkills, noteUse, setSkill, skillDownload, skillFor, type SkillSettings } from "./skills.ts";

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "0.0.0.0";
const STATIC_DIR = resolve(process.env.STATIC_DIR ?? join(import.meta.dirname, "..", "dist"));

/** A short hash of the built index.html (which names every hashed asset), or null without a build. */
function clientBuild(): string | null {
  try {
    return createHash("sha256").update(readFileSync(join(STATIC_DIR, "index.html"))).digest("hex").slice(0, 12);
  } catch {
    return null;
  }
}

type Env = { Variables: { user: User } };
const app = new Hono<Env>();

// ── Public (Tailscale Funnel) traffic ────────────────────────────────────────
// The app itself stays on the tailnet. Funnel publishes only what AI
// connectors and forms on the web need (deploy/kv `public on`), and Tailscale marks those
// requests, so anything else that arrives that way is refused here too.
const FUNNEL_PATHS = /^\/(form\/(assets\/[\w.-]+|[0-9a-f-]{36}(\/(data|responses|image\/[0-9a-f-]{36}))?)|mcp|oauth\/(authorize|token|register|revoke)|\.well-known\/(oauth-protected-resource(\/mcp)?|oauth-authorization-server|openid-configuration))$/;
const viaFunnel = (c: Context) => c.req.header("tailscale-funnel-request") !== undefined;
app.use("*", async (c, next) => {
  if (viaFunnel(c) && !FUNNEL_PATHS.test(c.req.path)) return c.text("Not found", 404);
  await next();
});

// JSON replies (the page list, search, MCP) go out gzipped for phones on a slow
// link. Compress leaves SSE streams, ranges and binary files alone; the built
// client is precompressed instead (see the static section).
app.use("/api/*", compress());
app.use("/mcp", compress());

// ── Live events (sidebar tree, comments) ─────────────────────────────────────
// Page bodies sync over Yjs; everything else is small metadata, so clients just
// get a "something changed" nudge over SSE and refetch what they render —
// a lightweight notify-then-fetch real-time pattern.
type LiveEvent =
  | { type: "pages" }
  | { type: "comments"; pageId: string }
  | { type: "activity"; pageId: string }
  | { type: "database"; pageId: string }
  | { type: "members" }
  | { type: "routines" }
  | { type: "reminder" }
  | { type: "backlinks"; pageId: string }
  | { type: "synced" };
const listeners = new Set<(e: LiveEvent) => void>();
const broadcast = (e: LiveEvent): void => {
  for (const l of listeners) l(e);
  // Relations and rollups make a database's view depend on others: a change to
  // one nudges the databases it is related to, and a change to the page tree
  // (a rename, the Trash) nudges every database that has relations.
  const also =
    e.type === "database" ? connectedDatabases(e.pageId) : e.type === "pages" ? relationDatabases() : [];
  for (const pageId of also) for (const l of listeners) l({ type: "database", pageId });
};
// A page's history changed: clients showing "All updates" refetch it.
onActivity((pageId) => broadcast({ type: "activity", pageId }));
onLinkNamed(refreshLinkText);
onBacklinks((pageId) => broadcast({ type: "backlinks", pageId }));
// Someone was @-mentioned: Inboxes refetch, as they do for a new comment.
onNotice((pageId) => broadcast({ type: "comments", pageId }));
onMentionNotice((pageId) => broadcast({ type: "comments", pageId }));
onAutomation(({ databaseId, changed, pages }) => {
  if (pages) broadcast({ type: "pages" });
  for (const pageId of new Set([databaseId, ...changed])) broadcast({ type: "database", pageId });
});
onRepeat((databaseId) => {
  broadcast({ type: "pages" });
  broadcast({ type: "database", pageId: databaseId });
});
onReminder((pageId) => {
  broadcast({ type: "comments", pageId });
  broadcast({ type: "reminder" });
});

// ── Helpers ──────────────────────────────────────────────────────────────────

function secureCookies(c: Context): boolean {
  if (process.env.COOKIE_SECURE) return process.env.COOKIE_SECURE === "true";
  return c.req.header("x-forwarded-proto") === "https" || new URL(c.req.url).protocol === "https:";
}

function writeSessionCookie(c: Context, token: string, expiresAt: number): void {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: secureCookies(c),
    path: "/",
    expires: new Date(expiresAt),
  });
}

function startSession(c: Context, user: User): void {
  const { token, expiresAt } = createSession(user.id);
  writeSessionCookie(c, token, expiresAt);
}

function readSession(c: Context): User | undefined {
  const token = getCookie(c, SESSION_COOKIE);
  const res = sessionUser(token);
  if (!res) return undefined;
  if (token && res.renewedExpiresAt) writeSessionCookie(c, token, res.renewedExpiresAt);
  return res.user;
}

const bad = (c: Context, message: string, status: 400 | 401 | 403 | 404 | 413 | 429 | 502 | 503 = 400) => c.json({ error: message }, status);

async function body<T>(c: Context): Promise<Partial<T>> {
  try {
    return (await c.req.json()) as Partial<T>;
  } catch {
    return {};
  }
}

// ── Auth ─────────────────────────────────────────────────────────────────────

// `version` is the git commit the image was built from (set by the Dockerfile).
// `client` names the web client this server hands out now; an open app compares
// it with the one it loaded and offers a restart when they differ (src/appUpdate.ts).
app.get("/api/health", (c) =>
  c.json({ ok: true, version: process.env.KV_VERSION ?? "dev", client: clientBuild() }, 200, {
    "Cache-Control": "no-store",
  }),
);

app.get("/api/auth/state", (c) => {
  const user = readSession(c);
  return c.json({
    needsSetup: userCount() === 0,
    user: user ?? null,
    workspaceName: getSetting("workspace_name") ?? "KestraVault",
  });
});

app.post("/api/auth/setup", async (c) => {
  if (userCount() > 0) return bad(c, "This workspace is already set up.", 403);
  const b = await body<{ email: string; name: string; password: string; workspaceName: string }>(c);
  if (!b.email?.includes("@") || !b.name || !b.password || b.password.length < 8)
    return bad(c, "Enter a name, an email, and a password of at least 8 characters.");
  const user = createUser({ email: b.email, name: b.name, password: b.password, role: "owner" });
  if (b.workspaceName) setSetting("workspace_name", b.workspaceName.slice(0, 80));
  seedWelcome(user.id);
  startSession(c, user);
  return c.json({ user });
});

app.post("/api/auth/login", async (c) => {
  const b = await body<{ email: string; password: string }>(c);
  const found = b.email ? findUserByEmail(b.email) : undefined;
  if (!found || !b.password || !verifyPassword(b.password, found.password_hash))
    return bad(c, "Wrong email or password.", 401);
  const { password_hash: _h, ...user } = found;
  startSession(c, user);
  return c.json({ user });
});

app.get("/api/auth/invite/:token", (c) => c.json({ valid: inviteIsValid(c.req.param("token")) }));

app.post("/api/auth/signup", async (c) => {
  const b = await body<{ email: string; name: string; password: string; invite: string }>(c);
  if (!b.invite || !inviteIsValid(b.invite)) return bad(c, "This invite link is invalid or has expired.", 403);
  if (!b.email?.includes("@") || !b.name || !b.password || b.password.length < 8)
    return bad(c, "Enter a name, an email, and a password of at least 8 characters.");
  if (findUserByEmail(b.email)) return bad(c, "An account with that email already exists.");
  const user = createUser({ email: b.email, name: b.name, password: b.password, role: "member" });
  consumeInvite(b.invite, user.id);
  startSession(c, user);
  broadcast({ type: "members" });
  return c.json({ user });
});

// A reset link (Settings → Members, or `./kv reset-password`): who it's for, then the new password.
app.get("/api/auth/reset/:token", (c) => {
  const user = passwordResetUser(c.req.param("token"));
  return c.json(user ? { valid: true, email: user.email, name: user.name } : { valid: false });
});

app.post("/api/auth/reset", async (c) => {
  const b = await body<{ token: string; password: string }>(c);
  if (!b.password || b.password.length < MIN_PASSWORD_LENGTH)
    return bad(c, `Choose a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
  const user = b.token ? resetPassword(b.token, b.password) : undefined;
  if (!user) return bad(c, "This reset link is invalid, already used, or expired. Ask for a new one.", 403);
  startSession(c, user);
  return c.json({ user });
});

app.post("/api/auth/logout", (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) deleteSession(token);
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ ok: true });
});

// Everything below requires a session.
app.use("/api/*", async (c, next) => {
  const user = readSession(c);
  if (!user) return bad(c, "Not signed in.", 401);
  c.set("user", user);
  await next();
});

const ownerOnly = (c: Context<Env>) => (c.get("user").role === "owner" ? null : bad(c, "Only the owner can do that.", 403));

// ── Members & invites ────────────────────────────────────────────────────────

app.get("/api/members", (c) => c.json({ members: listUsers() }));

app.post("/api/invites", (c) => {
  const denied = ownerOnly(c);
  if (denied) return denied;
  const { token, expiresAt } = createInvite(c.get("user").id);
  return c.json({ token, expiresAt });
});

app.delete("/api/members/:id", (c) => {
  const denied = ownerOnly(c);
  if (denied) return denied;
  const id = c.req.param("id");
  if (id === c.get("user").id) return bad(c, "You can't remove yourself.");
  db.prepare("DELETE FROM users WHERE id = ? AND role != 'owner'").run(id);
  broadcast({ type: "members" });
  return c.json({ ok: true });
});

// The owner makes a one-time link that lets a member (or themselves) set a new password.
app.post("/api/members/:id/password-reset", (c) => {
  const denied = ownerOnly(c);
  if (denied) return denied;
  const id = c.req.param("id");
  if (!listUsers().some((u) => u.id === id)) return bad(c, "No such member.", 404);
  const { token, expiresAt } = createPasswordReset(id, c.get("user").id);
  return c.json({ token, expiresAt });
});

// Change your own password; this device stays signed in, the others are signed out.
app.post("/api/account/password", async (c) => {
  const b = await body<{ current: string; password: string }>(c);
  if (!b.password || b.password.length < MIN_PASSWORD_LENGTH)
    return bad(c, `Choose a new password of at least ${MIN_PASSWORD_LENGTH} characters.`);
  if (!changePassword(c.get("user").id, b.current ?? "", b.password, getCookie(c, SESSION_COOKIE)))
    return bad(c, "Your current password is wrong.", 403);
  return c.json({ ok: true });
});

app.patch("/api/workspace", async (c) => {
  const denied = ownerOnly(c);
  if (denied) return denied;
  const b = await body<{ name: string }>(c);
  if (b.name) setSetting("workspace_name", b.name.slice(0, 80));
  return c.json({ ok: true });
});

// ── Desktop app ──────────────────────────────────────────────────────────────
// deploy/kv installs CI's build of the macOS installer, or the owner uploads
// one to override it (server/desktop.ts); every member can then download it
// from Settings → Desktop app.

app.get("/api/desktop", (c) => {
  const pub = (i: ReturnType<typeof macInstaller>) =>
    i && { name: i.name, size: i.size, uploadedAt: i.uploadedAt, version: i.version, source: i.source };
  // `auto` is the automatic build even while an upload overrides it.
  return c.json({ mac: pub(macInstaller()), auto: pub(autoMacInstaller()) });
});

app.get("/api/desktop/mac", (c) => {
  const mac = macInstaller();
  if (!mac) return bad(c, "This server doesn't have the desktop installer yet.", 404);
  return c.body(installerStream(mac.path), 200, {
    "content-type": "application/x-apple-diskimage",
    "content-length": String(mac.size),
    "content-disposition": `attachment; filename="${mac.name}"`,
    "cache-control": "no-store",
  });
});

app.put("/api/desktop/mac", async (c) => {
  const denied = ownerOnly(c);
  if (denied) return denied;
  const stream = c.req.raw.body;
  if (!stream) return bad(c, "Choose the .dmg file to upload.");
  try {
    const mac = await saveMacInstaller(stream, c.req.query("name"));
    return c.json({ mac });
  } catch (err) {
    if (err instanceof InstallerError) return bad(c, err.message);
    throw err;
  }
});

app.delete("/api/desktop/mac", (c) => {
  const denied = ownerOnly(c);
  if (denied) return denied;
  removeMacInstaller();
  return c.json({ ok: true });
});

// ── Pages ────────────────────────────────────────────────────────────────────

app.get("/api/pages", (c) => {
  const userId = c.get("user").id;
  const favorites = (
    db.prepare("SELECT page_id FROM favorites WHERE user_id = ? ORDER BY created_at").all(userId) as {
      page_id: string;
    }[]
  ).map((r) => r.page_id);
  // Archived pages come separately: out of the sidebar, but still openable by link.
  return c.json({
    pages: listVisible(userId).map(toDto),
    archived: listVisible(userId, { archived: "only" }).map(toDto),
    favorites,
  });
});

app.get("/api/pages/trash", (c) => c.json({ pages: listVisible(c.get("user").id, { trash: true }).map(toDto) }));

app.post("/api/pages", async (c) => {
  const b = await body<{
    id: string;
    parentId: string | null;
    title: string;
    icon: string;
    private: boolean;
    markdown: string;
    /** The client puts the page block in the parent itself (the editor's /page). */
    placed: boolean;
  }>(c);
  // A page made offline arrives with its own id, maybe twice (a retry after a
  // dropped answer): the second time, the page it already made is the answer.
  const existing = typeof b.id === "string" ? getPage(b.id) : undefined;
  if (existing) return canAccess(existing, c.get("user").id) ? c.json({ page: toDto(existing) }) : bad(c, "invalid page id");
  try {
    const user = c.get("user");
    const page = createPage({
      userId: user.id,
      parentId: b.parentId ?? null,
      title: b.title,
      icon: b.icon ?? null,
      private: b.private,
      markdown: b.markdown,
      id: typeof b.id === "string" ? b.id : undefined,
    });
    broadcast({ type: "pages" });
    // A page made inside another (the sidebar's +) shows as a page block at the
    // end of its parent. The page is made either way.
    if (page.parent_id && b.placed !== true)
      await placeMovedPage(page.id, null, user.id, (id, edit) => editDoc(id, user, edit)).catch((err) =>
        console.warn("placing a new page failed", err),
      );
    return c.json({ page: toDto(page) });
  } catch (err) {
    return bad(c, (err as Error).message);
  }
});

app.get("/api/pages/:id", (c) => {
  const page = getPage(c.req.param("id"));
  if (!canAccess(page, c.get("user").id) ) return bad(c, "Page not found.", 404);
  return c.json({
    page: toDto(page),
    breadcrumbs: breadcrumbs(page.id).map(toDto),
  });
});

// A page that's in Trash, for a mention of it: its title, and who put it there when.
app.get("/api/pages/:id/trashed", (c) => {
  const page = getPage(c.req.param("id"));
  if (!canAccess(page, c.get("user").id) || page.deleted_at === null) return c.json({ page: null });
  return c.json({ page: toDto(page), at: page.deleted_at, by: trashedBy(page.id) });
});

// Its first lines, for the card that shows when hovering a link to it.
app.get("/api/pages/:id/preview", (c) => {
  const id = c.req.param("id");
  const user = c.get("user");
  if (!canAccess(getPage(id), user.id)) return bad(c, "Page not found.", 404);
  return c.json({ markdown: pagePreview(id, user.id) });
});

// A row's page as a post, for a database's feed.
app.get("/api/pages/:id/post", (c) => {
  const id = c.req.param("id");
  const user = c.get("user");
  if (!canAccess(getPage(id), user.id)) return bad(c, "Page not found.", 404);
  return c.json({ ...pagePost(id, user.id), reactions: pageReactions(id) });
});

// The pages that mention or link to this one, with the lines that do.
app.get("/api/pages/:id/backlinks", (c) => {
  const id = c.req.param("id");
  const user = c.get("user");
  if (!canAccess(getPage(id), user.id)) return bad(c, "Page not found.", 404);
  return c.json({
    backlinks: mentionedBy(id, user.id).map((p) => ({
      id: p.id,
      title: p.title,
      icon: p.icon,
      isDatabase: !!p.is_database,
      private: p.private_owner !== null,
      lines: linesLinking(p.id, id),
    })),
  });
});

app.patch("/api/pages/:id", async (c) => {
  const b = await body<{
    title: string;
    /** The title with @-mentions (shared/mention.ts); null clears them. */
    titleMd: string | null;
    icon: string | null;
    parentId: string | null;
    position: number;
    private: boolean;
    aiLocked: boolean;
    locked: boolean;
    cover: string | null;
    description: string | null;
    skill: boolean;
    font: PageFont;
    smallText: boolean;
    fullWidth: boolean;
    /** The client already put the page's block in its new parent (a page block pasted there). */
    placed: boolean;
  }>(c);
  for (const key of ["aiLocked", "locked", "skill", "smallText", "fullWidth"] as const)
    if (b[key] !== undefined && typeof b[key] !== "boolean") return bad(c, `${key} must be true or false.`);
  if (b.font !== undefined && !PAGE_FONTS.includes(b.font)) return bad(c, `font must be one of ${PAGE_FONTS.join(", ")}.`);
  if (b.titleMd !== undefined && b.titleMd !== null && typeof b.titleMd !== "string") return bad(c, "titleMd must be text or null.");
  try {
    const user = c.get("user");
    const from = getPage(c.req.param("id"))?.parent_id ?? null;
    const { placed, ...patch } = b;
    const page = updatePage(c.req.param("id"), user.id, patch);
    // Whoever makes a page a skill gets it turned on; everyone else turns it on themselves.
    if (b.skill === true && isSkill(page)) setSkill(user.id, page.id, { enabled: true });
    broadcast({ type: "pages" });
    // The move is saved either way; the page block in the bodies is a nicety.
    const edit = (id: string, change: (fragment: Y.XmlFragment) => void) => editDoc(id, user, change);
    await (
      placed === true ? (from && from !== page.parent_id ? unplacePage(page.id, from, user.id, edit) : Promise.resolve()) : placeMovedPage(page.id, from, user.id, edit)
    ).catch((err) =>
      console.warn("placing a moved page failed", err),
    );
    return c.json({ page: toDto(page) });
  } catch (err) {
    return bad(c, (err as Error).message);
  }
});

const pageAction = (fn: (id: string, userId: string) => unknown) => (c: Context<Env>) => {
  try {
    const result = fn(c.req.param("id")!, c.get("user").id);
    broadcast({ type: "pages" });
    const page = result && typeof result === "object" && "id" in result ? toDto(result as never) : undefined;
    return c.json({ ok: true, page });
  } catch (err) {
    return bad(c, (err as Error).message);
  }
};

// A page moved to Trash leaves its parent's body, and comes back at the end of
// it when restored. `placed`: the client put its block back
// itself (undo in the editor, or a paste), so the server doesn't.
app.delete("/api/pages/:id", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  try {
    const parentId = getPage(id)?.parent_id ?? null;
    trashPage(id, user.id);
    broadcast({ type: "pages" });
    if (parentId)
      await unplacePage(id, parentId, user.id, (pid, edit) => editDoc(pid, user, edit)).catch((err) =>
        console.warn("taking a trashed page out of its parent failed", err),
      );
    return c.json({ ok: true });
  } catch (err) {
    return bad(c, (err as Error).message);
  }
});
app.post("/api/pages/:id/restore", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const b = await body<{ placed: boolean }>(c);
  try {
    await restoreFromTrash(id, user, { broadcast, editDoc }, b.placed === true);
    return c.json({ ok: true, page: toDto(getPage(id)!) });
  } catch (err) {
    return bad(c, (err as Error).message);
  }
});
app.post("/api/pages/:id/archive", pageAction(archivePage));
app.post("/api/pages/:id/unarchive", pageAction(unarchivePage));
app.delete("/api/pages/:id/permanent", pageAction(purgePage));
app.post("/api/pages/:id/duplicate", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const b = await body<{ placed: boolean; empty: boolean }>(c);
  let copy: PageRow;
  try {
    copy = duplicateWithContents(id, user.id, liveDoc, { empty: b.empty === true });
  } catch (err) {
    return bad(c, (err as Error).message);
  }
  broadcast({ type: "pages" });
  // A copy of a sub-page shows right below its original in the parent, as in
  //. (A database's copy keeps to the sidebar: its original may be inline.)
  // `placed`: the client puts the copy's block in itself (duplicating a block).
  if (copy.parent_id && !isDatabase(copy.id) && b.placed !== true)
    await placeMovedPage(copy.id, null, user.id, (pid, edit) => editDoc(pid, user, edit), { after: id }).catch((err) =>
      console.warn("placing a duplicated page failed", err),
    );
  return c.json({ ok: true, page: toDto(getPage(copy.id)!) });
});
app.post("/api/pages/:id/claim-import", async (c) => {
  const page = getPage(c.req.param("id"));
  if (!canAccess(page, c.get("user").id)) return bad(c, "Page not found.", 404);
  const markdown = pendingImport(page.id);
  // Toggles, columns, mentions and equations are Markdown the editor's parser would drop: the server writes that body itself.
  if (markdown && needsPageParser(markdown)) {
    await materializePending(c.get("user").id, [page.id], (id, edit) => editDoc(id, c.get("user"), edit));
    return c.json({ markdown: null });
  }
  if (markdown) clearPendingImport(page.id, c.get("user").id);
  return c.json({ markdown });
});

// "Turn into database" on a simple table (the block menu).
app.post("/api/pages/:id/table-to-database", async (c) => {
  const user = c.get("user");
  const page = getPage(c.req.param("id"));
  if (!canAccess(page, user.id) || page.deleted_at !== null) return bad(c, "Page not found.", 404);
  const b = await body<{ blockId: string; from: string }>(c);
  if (typeof b.blockId !== "string" || !b.blockId) return bad(c, "blockId is required.");
  const from = syncedBody(b.from, page);
  if (from === null) return bad(c, "Synced block not found.", 404);
  try {
    // A table in a synced block turns in that block's body.
    const edit: typeof editDoc = (id, by, change) => editDoc(id === page.id && from ? from : id, by, change);
    const { database } = await convertTableToDatabase(page, user, edit, { blockId: b.blockId });
    broadcast({ type: "pages" });
    return c.json({ page: toDto(database) });
  } catch (err) {
    return bad(c, (err as Error).message);
  }
});

/** The document of a synced block whose original is on `page`: undefined when none is named, null when it isn't there. */
const syncedBody = (id: unknown, page: PageRow): string | undefined | null =>
  id === undefined ? undefined : typeof id === "string" && syncedOn(page.id).includes(id) ? syncedDocName(id) : null;

// The block menu's "Move to": blocks from this page's body to another page's.
// `place` puts them back where they were (Undo); `copy` leaves them here too,
// for the editor to take out itself ("Turn into page"). `from` and `into` name a
// synced block on the page, when the blocks are (or go) in it.
app.post("/api/pages/:id/move-blocks", async (c) => {
  const user = c.get("user");
  const source = getPage(c.req.param("id"));
  if (!canAccess(source, user.id)) return bad(c, "Page not found.", 404);
  const b = await body<{ blockIds: string[]; to: string; place: BlockPlace; copy: boolean; from: string; into: string }>(c);
  const ids = b.blockIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_MOVED_BLOCKS || !ids.every((id) => typeof id === "string" && id))
    return bad(c, `blockIds must be a list of 1 to ${MAX_MOVED_BLOCKS} block ids.`);
  const target = typeof b.to === "string" ? getPage(b.to) : undefined;
  if (!canAccess(target, user.id)) return bad(c, "Page not found.", 404);
  const [from, into] = [syncedBody(b.from, source), syncedBody(b.into, target)];
  if (from === null || into === null) return bad(c, "Synced block not found.", 404);
  const place: BlockPlace = {};
  for (const side of ["after", "before", "under"] as const) {
    const id = b.place?.[side];
    if (typeof id === "string" && id) place[side] = id;
  }
  try {
    const moved = await moveBlocks(source, target, ids, user, editDoc, { place, copy: b.copy === true, from, to: into });
    broadcast({ type: "pages" });
    for (const pageId of [source.id, target.id]) broadcast({ type: "comments", pageId });
    return c.json(moved);
  } catch (err) {
    return bad(c, (err as Error).message);
  }
});

// ── Synced blocks (synced.ts) ──
app.post("/api/synced", async (c) => {
  const user = c.get("user");
  const b = await body<{ id: string; pageId: string; blockIds: string[] }>(c);
  const page = typeof b.pageId === "string" ? getPage(b.pageId) : undefined;
  if (!canAccess(page, user.id) || page.deleted_at !== null) return bad(c, "Page not found.", 404);
  const blockIds = b.blockIds ?? [];
  if (!Array.isArray(blockIds) || blockIds.length > MAX_MOVED_BLOCKS || !blockIds.every((id) => typeof id === "string" && id))
    return bad(c, `blockIds must be a list of up to ${MAX_MOVED_BLOCKS} block ids.`);
  try {
    await materializePending(user.id, [page.id], (id, edit) => editDoc(id, user, edit));
    return c.json({ synced: createSynced({ id: String(b.id), page, user, blockIds }) });
  } catch (err) {
    return bad(c, (err as Error).message);
  }
});
app.get("/api/synced/:id", (c) => c.json({ synced: syncedInfo(c.req.param("id"), c.get("user").id) }));
// "Unsync" on one page: its own copies of the files; the editor swaps the block itself.
app.post("/api/synced/:id/files", async (c) => {
  const b = await body<{ pageId: string }>(c);
  try {
    return c.json({ files: copySyncedFiles(c.req.param("id"), String(b.pageId), c.get("user").id) });
  } catch (err) {
    return bad(c, (err as Error).message, 404);
  }
});
app.post("/api/synced/:id/unsync", async (c) => {
  try {
    const pages = await unsyncAll(c.req.param("id"), c.get("user"));
    broadcast({ type: "pages" });
    return c.json({ pages: pages.length });
  } catch (err) {
    return bad(c, (err as Error).message, 404);
  }
});

// ── Import (an archive export, converted in the browser: src/importer) ──
app.post("/api/import", async (c) => {
  if (Number(c.req.header("content-length") ?? 0) > 200 * 1024 * 1024) return bad(c, "That import is too large (over 200 MB).", 413);
  const b = await body<{ parentId: string | null; private: boolean; pages: unknown }>(c);
  try {
    const result = importPages(c.get("user").id, b);
    broadcast({ type: "pages" });
    return c.json({ pages: result.pages.map(toDto), count: result.count });
  } catch (err) {
    return bad(c, (err as Error).message);
  }
});

// ── Files: images in pages and covers. Served only to people who can open the page. ──
app.put("/api/files/:id", async (c) => {
  if (Number(c.req.header("content-length") ?? 0) > MAX_FILE_BYTES) return bad(c, "Files can be at most 25 MB.", 413);
  try {
    const data = new Uint8Array(await c.req.arrayBuffer());
    const file = saveFile({
      id: c.req.param("id"),
      pageId: c.req.query("page") ?? "",
      userId: c.get("user").id,
      name: c.req.query("name") ?? "file",
      mime: c.req.header("content-type"),
      data,
    });
    return c.json(file);
  } catch (err) {
    return bad(c, (err as Error).message);
  }
});

app.get("/api/files/:id", (c) => {
  const file = readFile(c.req.param("id"), c.get("user").id);
  if (!file) return bad(c, "File not found.", 404);
  const inline = /^(image|video|audio)\//.test(file.mime) || file.mime === "application/pdf";
  return c.body(file.data as Uint8Array<ArrayBuffer>, 200, {
    "Content-Type": file.mime,
    "Content-Length": String(file.data.byteLength),
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${encodeURIComponent(file.name)}"`,
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    // An uploaded SVG or PDF opened on its own can't run script as this site.
    "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
  });
});

// ── Places: the search behind a Place property, and the maps it shows on ──
const placeRoute = (run: (c: Context<Env>) => Promise<unknown>) => async (c: Context<Env>) => {
  try {
    return c.json((await run(c)) as Json);
  } catch (err) {
    if (err instanceof PlaceError) return bad(c, err.message, err.status);
    throw err;
  }
};
const coordinate = (c: Context<Env>, name: string): number => Number(c.req.query(name) || NaN);
app.get("/api/places", placeRoute(async (c) => {
  const near = { lat: coordinate(c, "lat"), lon: coordinate(c, "lon") };
  return { places: await searchPlaces(c.req.query("q") ?? "", { lang: c.req.query("lang"), ...(isPoint(near.lat, near.lon) ? { near } : {}) }) };
}));
app.get("/api/places/at", placeRoute(async (c) => ({ place: await placeAt(coordinate(c, "lat"), coordinate(c, "lon"), { lang: c.req.query("lang") }) })));
app.get("/api/map", (c) => c.json({ styles: mapStyles(), search: geocoder() !== null }));

// ── Link previews: what the addresses in bookmarks and mentions lead to ──
// Those known already come back at once. With `read`, the server goes and looks at the others.
app.post("/api/link-previews", async (c) => {
  const b = await body<{ urls: string[]; read?: boolean }>(c);
  if (!Array.isArray(b.urls) || b.urls.length > 200) return bad(c, "urls must be a list of at most 200 addresses.");
  const urls = b.urls.filter((u): u is string => typeof u === "string" && webAddress(u) === u);
  const found = b.read ? await Promise.all(urls.slice(0, 10).map(preview)) : urls.map(knownPreview);
  return c.json({ previews: Object.fromEntries(found.flatMap((p, i) => (p ? [[urls[i]!, p]] : []))) });
});

app.get("/api/link-previews/:id/:which{image|icon}", (c) => {
  const picture = previewPicture(c.req.param("id"), c.req.param("which") as "image" | "icon");
  if (!picture) return bad(c, "Picture not found.", 404);
  return c.body(picture.data as Uint8Array<ArrayBuffer>, 200, {
    "Content-Type": picture.mime,
    "Content-Length": String(picture.data.byteLength),
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    // An icon can be an SVG: opened on its own, it can't run script as this site.
    "Content-Security-Policy": "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
  });
});

app.put("/api/favorites/:id", (c) => {
  const id = c.req.param("id");
  if (!canAccess(getPage(id), c.get("user").id)) return bad(c, "Page not found.", 404);
  db.prepare("INSERT OR IGNORE INTO favorites (user_id, page_id, created_at) VALUES (?, ?, ?)").run(
    c.get("user").id,
    id,
    Date.now(),
  );
  return c.json({ ok: true });
});

app.delete("/api/favorites/:id", (c) => {
  db.prepare("DELETE FROM favorites WHERE user_id = ? AND page_id = ?").run(c.get("user").id, c.req.param("id"));
  return c.json({ ok: true });
});

// ── Offline copy: page bodies for a device that keeps every page (src/offline) ──
// The client already knows each page's updatedAt from /api/pages, and asks for
// the bodies that changed since it last saved them, up to SYNC_BATCH at a time.
app.post("/api/sync/docs", async (c) => {
  const b = await body<{ ids: string[]; editor?: string }>(c);
  if (!Array.isArray(b.ids)) return bad(c, "ids must be a list of page ids.");
  // An app from before the last update asks again once it has restarted.
  if (!knowsEveryBlock(b.editor)) return c.json({ docs: [] });
  const user = c.get("user");
  await materializePending(user.id, b.ids, (pageId, edit) => editDoc(pageId, user, edit));
  const docs = docsForSync(c.get("user").id, b.ids).map((d) => {
    // A page open right now may have edits the debounced store hasn't written yet.
    const live = hocuspocus.documents.get(docName(d.id));
    const state = live ? Y.encodeStateAsUpdate(live) : d.state;
    // Synced blocks travel with the page their original is on.
    const synced = syncedOn(d.id).map((id) => {
      const info = syncedInfo(id, user.id);
      return { id, state: Buffer.from(liveDoc(syncedDocName(id)) ?? new Uint8Array()).toString("base64"), info };
    });
    return { id: d.id, state: Buffer.from(state).toString("base64"), text: d.text, updatedAt: d.updatedAt, synced, links: linksInDoc(state) };
  });
  return c.json({ docs });
});

// Every image and file the user can open, newest first, so the device can keep them all
// (src/offline/sync.ts); it fetches each one it lacks from GET /api/files/:id.
app.get("/api/sync/files", (c) => c.json({ files: filesForSync(c.get("user").id) }));

// ── Skills (server/skills.ts) ────────────────────────────────────────────────

app.get("/api/skills", (c) => c.json({ skills: listSkills(c.get("user").id) }));

app.patch("/api/skills/:id", async (c) => {
  try {
    return c.json({ skill: setSkill(c.get("user").id, c.req.param("id"), await body<Partial<SkillSettings>>(c)) });
  } catch (err) {
    return bad(c, (err as Error).message);
  }
});

app.get("/api/skills/:id/download", (c) => {
  try {
    return c.json(skillDownload(c.get("user").id, c.req.param("id"), appOrigin(c)));
  } catch (err) {
    return bad(c, (err as Error).message, 404);
  }
});

// ── Routines (server/routines.ts, routine-runner.ts) ─────────────────────────

const routineDeps: RunnerDeps = {
  // Links in a run's tool results have no address of their own: the app may be reached by several.
  context: (user) => ({ user, origin: "", broadcast, editDoc, via: "Kestra AI" }),
  changed: () => broadcast({ type: "routines" }),
};

const routineRoute = (run: (c: Context<Env>, userId: string) => Promise<unknown> | unknown) => async (c: Context<Env>) => {
  try {
    return c.json((await run(c, c.get("user").id)) as object);
  } catch (err) {
    return bad(c, (err as Error).message);
  }
};

app.get("/api/routines", (c) => c.json({ routines: listRoutines(c.get("user").id) }));

app.post("/api/routines", routineRoute(async (c, userId) => {
  const routine = createRoutine(userId, await body<RoutineInput>(c));
  routineDeps.changed();
  return { routine };
}));

app.patch("/api/routines/:id", routineRoute(async (c, userId) => {
  const routine = updateRoutine(userId, c.req.param("id")!, await body<RoutineInput>(c));
  routineDeps.changed();
  return { routine };
}));

app.delete("/api/routines/:id", routineRoute((c, userId) => {
  deleteRoutine(userId, c.req.param("id")!);
  routineDeps.changed();
  return { ok: true };
}));

app.post("/api/routines/:id/run", routineRoute((c, userId) => {
  const id = c.req.param("id")!;
  void runNow(userId, id, routineDeps);
  return { routine: getRoutine(userId, id) };
}));

// Where they are, for the times they set and "today" in the chat.
app.put("/api/account/time-zone", async (c) => {
  const userId = c.get("user").id;
  if (noteTimeZone(userId, (await body<{ timeZone: string }>(c)).timeZone)) rezoneReminders(userId);
  return c.json({ ok: true });
});

// ── HTML blocks (server/htmlBlocks.ts) ───────────────────────────────────────

app.get("/api/html-access", (c) => c.json({ allowed: allowedBlocks(c.get("user").id) }));

app.post("/api/html-access/:block", async (c) => {
  const block = c.req.param("block");
  if (!/^[\w-]{8,64}$/.test(block)) return bad(c, "That isn't a block.");
  return c.json({ allowed: allowForBlock(c.get("user").id, block, (await body<{ items: string[] }>(c)).items) });
});

// What a block's `window.kestra` asks for, once the app has checked it's a database this person let it use.
app.post("/api/html-data", async (c) => {
  const b = await body<{ op: string; database: string; args: Json }>(c);
  const ctx: McpContext = { user: c.get("user"), origin: appOrigin(c), broadcast, editDoc };
  try {
    return c.json({ value: await blockData(b.op, String(b.database), b.args ?? {}, ctx) });
  } catch (err) {
    return bad(c, (err as Error).message);
  }
});

// ── Memory (server/memories.ts) ──────────────────────────────────────────────

app.get("/api/memories", (c) => {
  const userId = c.get("user").id;
  const page = memoryDatabase(userId);
  const locked = aiLockedIds();
  return c.json({ database: page ? { id: page.id, title: page.title, count: listMemories(userId, locked).length, locked: locked.has(page.id) } : null });
});

app.get("/api/search", (c) => {
  const q = (c.req.query("q") ?? "").trim();
  if (!q) return c.json({ results: [] });
  return c.json({
    results: searchWithIds(c.get("user").id, q, 20, { withArchived: true }).map((r) => ({ ...toDto(r), snippet: r.snippet })),
  });
});

// The row an ID names (TASK-42), for a link to it.
app.get("/api/ids/:id", (c) => {
  const page = pageWithId(c.req.param("id"), c.get("user").id);
  return page ? c.json({ page: { id: page.id } }) : bad(c, "No page has this ID.", 404);
});

app.get("/api/pages/:id/markdown", (c) => {
  const page = getPage(c.req.param("id"));
  if (!canAccess(page, c.get("user").id)) return bad(c, "Page not found.", 404);
  return c.json({ markdown: pageText(page.id, { userId: c.get("user").id }) });
});

// ── Databases ────────────────────────────────────────────────────────────────
// Schema, views and row values are metadata like the tree, so they use the
// same notify-then-fetch shape: every write broadcasts a "database" nudge and
// open views refetch. Row titles and order ride on the "pages" nudge.

const dbAction =
  <T>(fn: (c: Context<Env>, userId: string) => T | Promise<T>, events: (c: Context<Env>) => LiveEvent[]) =>
  async (c: Context<Env>) => {
    try {
      const result = await fn(c, c.get("user").id);
      for (const e of events(c)) broadcast(e);
      return c.json(result ?? { ok: true });
    } catch (err) {
      const message = (err as Error).message;
      return bad(c, message, /not found/.test(message) ? 404 : 400);
    }
  };

const dbChanged = (c: Context<Env>): LiveEvent[] => [{ type: "database", pageId: c.req.param("id")! }];

type Json = Record<string, unknown>;

app.post(
  "/api/databases",
  dbAction(
    async (c, userId) => {
      const b = await body<{ parentId: string | null; title: string; icon: string; private: boolean; tasks: boolean; form: boolean }>(c);
      return {
        page: toDto(
          createDatabase({
            userId,
            parentId: b.parentId ?? null,
            title: b.title,
            icon: b.icon ?? null,
            private: b.private,
            tasks: b.tasks === true,
            form: b.form === true,
          }),
        ),
      };
    },
    () => [{ type: "pages" }],
  ),
);

// A CSV as a new database, or its rows into one that's there ("Merge with CSV").
app.post(
  "/api/csv",
  bodyLimit({ maxSize: 32 * 1024 * 1024, onError: (c) => bad(c, "This file is too large (over 20 MB).", 413) }),
  dbAction(
    async (c, userId) => {
      const b = await body<CsvImport>(c);
      if (typeof b.text !== "string") throw new Error("choose a file");
      const { database, ...result } = importCsv(userId, { ...b, text: b.text });
      broadcast({ type: "database", pageId: database.id });
      return { ...result, page: toDto(database) };
    },
    () => [{ type: "pages" }],
  ),
);
app.post(
  "/api/csv/undo",
  dbAction(
    async (c, userId) => {
      const b = await body<{ databaseId: string; made: boolean; rows: string[]; added: string[] }>(c);
      undoCsv(userId, b);
      broadcast({ type: "database", pageId: b.databaseId! });
    },
    () => [{ type: "pages" }],
  ),
);

// `?link=<id>`: a linked view of the database (a block in another page), with that block's views.
app.get(
  "/api/databases/:id",
  dbAction(
    (c, userId) => ({
      database: { ...getDatabase(c.req.param("id")!, userId, { linkId: c.req.query("link") }), ...templatesOf(c.req.param("id")!) },
    }),
    () => [],
  ),
);

// A new linked view of this database: its link id and first view, for a block in another page.
app.post(
  "/api/databases/:id/links",
  dbAction(async (c, userId) => createLink(c.req.param("id")!, userId, await body<Json>(c)), dbChanged),
);

// Templates for new rows (the New button's ▾). A template's body is edited live, as "template:<id>".
app.post(
  "/api/databases/:id/templates",
  dbAction(async (c) => {
    const b = await body<Json>(c);
    const template = await createTemplate(c.req.param("id")!, c.get("user"), {
      title: b.title,
      titleMd: b.titleMd,
      icon: b.icon,
      values: b.values,
      isDefault: b.isDefault === true,
      repeat: b.repeat,
    });
    return { template };
  }, dbChanged),
);

app.patch(
  "/api/databases/:id/templates/:tid",
  dbAction(
    async (c, userId) => {
      const b = await body<Json>(c);
      return { template: updateTemplate(c.req.param("id")!, c.req.param("tid")!, userId, { ...b, restore: b.restore === true }) };
    },
    dbChanged,
  ),
);

app.post(
  "/api/databases/:id/templates/:tid/duplicate",
  dbAction((c, userId) => ({ template: duplicateTemplate(c.req.param("id")!, c.req.param("tid")!, userId) }), dbChanged),
);

app.delete(
  "/api/databases/:id/templates/:tid",
  dbAction((c, userId) => deleteTemplate(c.req.param("id")!, c.req.param("tid")!, userId), dbChanged),
);

app.put(
  "/api/databases/:id/default-template",
  dbAction(async (c, userId) => {
    const b = await body<{ templateId: string | null }>(c);
    return { defaultTemplate: setDefaultTemplate(c.req.param("id")!, userId, typeof b.templateId === "string" ? b.templateId : null) };
  }, dbChanged),
);

app.patch(
  "/api/databases/:id",
  dbAction(async (c, userId) => updateDatabase(c.req.param("id")!, userId, await body<Json>(c)), dbChanged),
);

app.post(
  "/api/databases/:id/properties",
  dbAction(async (c, userId) => ({ property: addProperty(c.req.param("id")!, userId, await body<Json>(c)) }), dbChanged),
);

app.post(
  "/api/databases/:id/properties/:pid/duplicate",
  dbAction((c, userId) => ({ property: duplicateProperty(c.req.param("id")!, c.req.param("pid")!, userId) }), dbChanged),
);

app.patch(
  "/api/databases/:id/properties/:pid",
  dbAction(
    async (c, userId) => ({
      property: updateProperty(c.req.param("id")!, c.req.param("pid")!, userId, await body<Json>(c)),
    }),
    dbChanged,
  ),
);

app.delete(
  "/api/databases/:id/properties/:pid",
  dbAction((c, userId) => deleteProperty(c.req.param("id")!, c.req.param("pid")!, userId), dbChanged),
);

app.post(
  "/api/databases/:id/rows",
  dbAction(
    async (c, userId) => {
      const b = await body<{ id: string; title: string; values: Json; at?: "top" | "end"; template?: string; now?: string }>(c);
      // Same as POST /api/pages: a row added offline may be sent twice.
      const existing = typeof b.id === "string" ? getPage(b.id) : undefined;
      if (existing) {
        if (!canAccess(existing, userId) || existing.parent_id !== c.req.param("id")) throw new Error("invalid page id");
        return { page: toDto(existing) };
      }
      const input = { id: b.id, title: b.title, values: b.values, at: b.at, now: b.now };
      return {
        page: toDto(
          typeof b.template === "string" && b.template
            ? createRowFromTemplate(c.req.param("id")!, userId, b.template, input)
            : createRow(c.req.param("id")!, userId, input),
        ),
      };
    },
    (c) => [{ type: "pages" }, ...dbChanged(c)],
  ),
);

// The table's bulk edit: values for many rows in one go.
app.patch(
  "/api/databases/:id/rows",
  dbAction(async (c, userId) => {
    setManyRowValues(c.req.param("id")!, userId, (await body<{ rows: unknown }>(c)).rows);
    return { ok: true };
  }, dbChanged),
);

app.patch(
  "/api/rows/:id",
  dbAction(
    async (c, userId) => {
      const b = await body<{ values: Json; reminders: Record<string, unknown> }>(c);
      const id = c.req.param("id")!;
      const values = setRowValues(id, userId, b.values ?? {});
      setRowReminders(id, userId, b.reminders ?? {});
      return { values };
    },
    (c) => [{ type: "database", pageId: getPage(c.req.param("id")!)?.parent_id ?? "" }],
  ),
);

app.post(
  "/api/databases/:id/views",
  dbAction(async (c, userId) => ({ view: addView(c.req.param("id")!, userId, await body<Json>(c)) }), dbChanged),
);

app.patch(
  "/api/databases/:id/views/:vid",
  dbAction(
    async (c, userId) => ({ view: updateView(c.req.param("id")!, c.req.param("vid")!, userId, await body<Json>(c)) }),
    dbChanged,
  ),
);

app.delete(
  "/api/databases/:id/views/:vid",
  dbAction((c, userId) => deleteView(c.req.param("id")!, c.req.param("vid")!, userId), dbChanged),
);

// ── Buttons ──────────────────────────────────────────────────────────────────

// What a clicked button changes in the workspace, as whoever clicked it. The app
// sends its steps in order and does the ones about the page on screen itself.
app.post("/api/actions/run", async (c) => {
  const user = c.get("user");
  const b = await body<{ pageId: string; steps: unknown; now: string; vars: Record<string, VarValue>; added: string }>(c);
  const vars = Object.fromEntries(Object.entries(b.vars && typeof b.vars === "object" ? b.vars : {}).filter(([, v]) => ["string", "number", "boolean"].includes(typeof v)));
  const now = typeof b.now === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(b.now) ? b.now : undefined;
  const steps = cleanSteps(b.steps);
  // One step at a time, so open pages see what was done even when a later one fails.
  let run = { added: typeof b.added === "string" ? b.added : null, vars };
  let props = {};
  const done = nothingDone();
  for (const step of steps.length ? steps.map((s) => [s]) : [[]]) {
    try {
      const result = await runSteps(step, user, { pageId: typeof b.pageId === "string" ? b.pageId : null, now, ...run, origin: publicOrigin(c) });
      run = { added: result.added, vars: result.vars };
      props = result.props;
      for (const k of Object.keys(done) as (keyof Done)[]) done[k] += result.done[k];
      for (const pageId of result.changed) broadcast({ type: "database", pageId });
      if (result.done.added || result.done.edited || result.done.archived) broadcast({ type: "pages" });
    } catch (err) {
      return bad(c, (err as Error).message, /not found/.test((err as Error).message) ? 404 : 400);
    }
  }
  return c.json({ ...run, props, done });
});

// ── AI Autofill and calendar feeds ───────────────────────────────────────────

setAutofillDeps({ write: generate, changed: (pageId) => broadcast({ type: "database", pageId }) });
app.get("/api/databases/:id/properties/:pid/autofill", (c) => automationRoute((_c, userId) => ({ autofill: getAutofill(c.req.param("id"), c.req.param("pid"), userId) }))(c));
app.put("/api/databases/:id/properties/:pid/autofill", (c) => automationRoute(async (_c, userId) => ({ autofill: setAutofill(c.req.param("id"), c.req.param("pid"), userId, await body<{ instructions: string; auto: boolean }>(c)) }))(c));
app.delete("/api/databases/:id/properties/:pid/autofill", (c) => automationRoute((_c, userId) => ({ autofill: setAutofill(c.req.param("id"), c.req.param("pid"), userId, null) }))(c));
app.post("/api/databases/:id/properties/:pid/autofill/fill", (c) => automationRoute((_c, userId) => ({ pages: fillAll(c.req.param("id"), c.req.param("pid"), userId) }))(c));

app.post("/api/databases/:id/views/:vid/feed", (c) => automationRoute((_c, userId) => ({ url: `${publicOrigin(c)}/calendar/${feedToken(c.req.param("id"), c.req.param("vid"), userId)}.ics` }))(c));
app.delete("/api/databases/:id/views/:vid/feed", (c) => automationRoute((_c, userId) => (stopFeed(c.req.param("vid"), userId), { ok: true }))(c));
// Starting an automation from outside (an iPhone Shortcut, a script): the address is the key here too, and it's as private.
app.post("/hooks/:token", bodyLimit({ maxSize: 64 * 1024, onError: (c) => bad(c, "Too much at once: up to 64 KB.", 413) }), async (c) => {
  const run = await receiveHook(c.req.param("token"), await c.req.json().catch(() => null));
  if (!run) return bad(c, "Not found.", 404);
  if (run === "off") return bad(c, "This automation is turned off.", 503);
  if (run === "busy") return bad(c, "Too many requests: wait a minute.", 429);
  return c.json({ ok: run.status === "done", ...(run.error ? { error: run.error } : {}) }, run.status === "done" ? 200 : 422);
});
// No session: the address itself is the key. It isn't one of FUNNEL_PATHS, so it's never on the web.
app.get("/calendar/:file", (c) => {
  const feed = calendarFeed(c.req.param("file").replace(/\.ics$/, ""), publicOrigin(c));
  if (!feed) return c.text("Not found", 404);
  return c.body(feed, 200, { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "private, no-cache", "Referrer-Policy": "no-referrer" });
});

// ── Automations (server/automations.ts) ──────────────────────────────────────

const automationRoute = (run: (c: Context<Env>, userId: string) => Promise<unknown> | unknown) => async (c: Context<Env>) => {
  try {
    return c.json((await run(c, c.get("user").id)) as object);
  } catch (err) {
    return bad(c, (err as Error).message, /not found/.test((err as Error).message) ? 404 : 400);
  }
};
// The address links in a webhook start with: nobody's request is there when one runs, so it's where one was last set up from.
setAutomationDeps({ origin: () => getSetting("automation_origin") ?? "" });
const seeOrigin = (c: Context) => {
  if (getSetting("automation_origin") !== publicOrigin(c)) setSetting("automation_origin", publicOrigin(c));
};
/** What it is now, telling every open app that its database has something new. */
const automationChanged = <T extends { databaseId: string }>(automation: T) => {
  broadcast({ type: "database", pageId: automation.databaseId });
  return { automation };
};

app.get("/api/databases/:id/automations", automationRoute((c, userId) => ({ automations: listAutomations(c.req.param("id")!, userId) })));
app.post("/api/databases/:id/automations", automationRoute(async (c, userId) => {
  seeOrigin(c);
  return automationChanged(createAutomation(c.req.param("id")!, userId, await body<AutomationInput>(c)));
}));
app.patch("/api/automations/:id", automationRoute(async (c, userId) => {
  seeOrigin(c);
  return automationChanged(updateAutomation(c.req.param("id")!, userId, await body<AutomationInput>(c)));
}));
app.delete("/api/automations/:id", automationRoute((c, userId) => automationChanged(deleteAutomation(c.req.param("id")!, userId))));
// "Run now", for one on a schedule.
app.post("/api/automations/:id/run", automationRoute(async (c, userId) => {
  const automation = getAutomation(c.req.param("id")!, userId);
  if (automation.when.triggers[0]?.on !== "schedule") throw new Error("Only one on a schedule can be run by hand. The others need a page to start them.");
  const run = await runAutomation(automation.id, { pageId: null });
  return { automation: getAutomation(automation.id, userId), run };
}));

// ── Tasks ────────────────────────────────────────────────────────────────────
// My Tasks reads across task databases; writes go through the row/database
// helpers, so the usual "pages" / "database" nudges keep every view live.

app.get(
  "/api/tasks",
  dbAction(
    (c, userId) => ({
      tasks: listMyTasks(userId, { includeDone: c.req.query("done") === "1" }),
      databases: listTaskDatabases(userId).map(toTaskDatabaseDto),
    }),
    () => [],
  ),
);

app.post(
  "/api/tasks",
  dbAction(
    async (c, userId) => {
      const { page } = createTask(userId, await body<Json>(c));
      broadcast({ type: "database", pageId: page.parent_id! }); // open views show the new row's values
      return { page: toDto(page) };
    },
    () => [{ type: "pages" }],
  ),
);

app.patch(
  "/api/tasks/:id",
  dbAction(
    async (c, userId) => {
      const b = await body<{ done: boolean }>(c);
      setTaskDone(c.req.param("id")!, userId, b.done === true);
      return { ok: true };
    },
    (c) => [{ type: "database", pageId: getPage(c.req.param("id")!)?.parent_id ?? "" }],
  ),
);

app.put(
  "/api/databases/:id/tasks",
  dbAction((c, userId) => ({ tasks: makeTaskDatabase(c.req.param("id")!, userId) }), dbChanged),
);

// ── Comments ─────────────────────────────────────────────────────────────────

// Threads on a page and on its text (server/comments.ts).
onCommentsChanged((pageId) => broadcast({ type: "comments", pageId }));

const commentRoute = (fn: (c: Context<Env>) => unknown) => async (c: Context<Env>) => {
  try {
    return c.json(((await fn(c)) as object | undefined) ?? { ok: true });
  } catch (err) {
    return bad(c, (err as Error).message, err instanceof CommentError ? err.status : 400);
  }
};

app.get("/api/pages/:id/comments", (c) => {
  const page = getPage(c.req.param("id"));
  if (!canAccess(page, c.get("user").id)) return bad(c, "Page not found.", 404);
  return c.json({ comments: listComments(page.id, c.get("user").id) });
});

// The sidebar Inbox: other people's comments on pages this user can see, and
// the times someone @-mentioned this user, newest first. Read state lives on the client (a "last seen" timestamp).
app.get("/api/inbox", (c) => {
  const userId = c.get("user").id;
  const comments = inboxComments(userId);
  // "Alex mentioned you in Roadmap", with the line it's in (@-mention notifications).
  const mentions = mentionNotices(userId).map((n) => ({
    kind: "mention" as const,
    id: n.id,
    pageId: n.page_id,
    pageTitle: n.page_title,
    pageIcon: n.page_icon,
    blockId: n.block_id,
    quote: n.quote,
    userId: n.by_user,
    body: "",
    createdAt: n.created_at,
    resolvedAt: null,
  }));
  const reminders = inboxReminders(userId);
  // Routines that ran have no page: only for apps that ask, since an older phone app expects one.
  const runs = c.req.query("routines") === "1" ? inboxRuns(userId) : [];
  return c.json({ items: [...comments, ...mentions, ...reminders, ...inboxNotices(userId), ...runs].sort((a, b) => b.createdAt - a.createdAt).slice(0, 50) });
});

// What's coming up, for the phone app to show even when it's closed.
app.get("/api/reminders/upcoming", (c) => c.json({ reminders: upcomingReminders(c.get("user").id) }));

// The Inbox's "All updates": everyone's history on the pages this user can see
// (new pages, batched edits with what changed, renames, Trash, comments).
// Agents that act as the user (MCP tokens, connected apps, Kestra AI) are
// named on what they did, and Restore takes a change back.
app.get("/api/activity", (c) => {
  const before = Number(c.req.query("before"));
  return c.json(
    listActivity(c.get("user").id, { before: before > 0 ? before : undefined, pageId: c.req.query("page") || undefined }),
  );
});

// A page's activity for the "Edited 7m ago" button: who edited it, through
// which agent or app, and who created it, newest first.
app.get("/api/pages/:id/edits", (c) => {
  const page = getPage(c.req.param("id"));
  if (!canAccess(page, c.get("user").id)) return bad(c, "Page not found.", 404);
  return c.json({ edits: pageEdits(page.id) });
});

// What one line of that activity changed, and where: its changed lines with
// a little context, under the heading each sits in (`ids` from the line).
app.get("/api/pages/:id/edits/detail", (c) => {
  const page = getPage(c.req.param("id"));
  if (!canAccess(page, c.get("user").id)) return bad(c, "Page not found.", 404);
  const ids = (c.req.query("ids") ?? "").split(",").filter(Boolean);
  return c.json({ detail: pageEditDetail(page.id, ids) });
});

// Who last edited one block, and when, for the block menu's footer (null when the history can't tell).
app.get("/api/pages/:id/blocks/:blockId/edited", (c) => {
  const page = getPage(c.req.param("id"));
  if (!canAccess(page, c.get("user").id)) return bad(c, "Page not found.", 404);
  for (const name of [docName(page.id), ...syncedOn(page.id).map(syncedDocName)]) {
    const doc = new Y.Doc();
    try {
      const state = liveDoc(name);
      if (state) Y.applyUpdate(doc, state);
      const edit = blockLastEdit(page.id, doc, c.req.param("blockId"));
      if (edit) return c.json({ edit });
    } finally {
      doc.destroy();
    }
  }
  return c.json({ edit: null });
});

// One entry with every line it changed.
app.get("/api/activity/:id", (c) => {
  const item = activityDetail(c.get("user").id, c.req.param("id"));
  return item ? c.json({ item }) : bad(c, "Not found.", 404);
});

// Restore (restore.ts). Undoing an edit also takes back what came after it on
// that page, so that answers 409 with `later` until the client confirms with `force`.
app.post("/api/activity/:id/restore", async (c) => {
  const user = c.get("user");
  const row = getActivity(c.req.param("id"));
  if (!row) {
    // A comment in the feed: taking it back deletes it (its writer only).
    try {
      asRestore(() => deleteComment(c.req.param("id"), user));
    } catch {
      return bad(c, "Not found.", 404);
    }
    return c.json({ ok: true });
  }
  if (!canAccess(getPage(row.page_id), user.id)) return bad(c, "Not found.", 404);
  const b = await body<{ force?: boolean }>(c);
  try {
    const done = await restoreEntry(row, user, { broadcast, editDoc }, b.force === true);
    return "later" in done ? c.json(done, 409) : c.json(done);
  } catch (err) {
    return bad(c, (err as Error).message);
  }
});

app.post("/api/pages/:id/comments", commentRoute(async (c) => {
  const user = c.get("user");
  const page = getPage(c.req.param("id")!);
  if (!canAccess(page, user.id)) throw new CommentError("Page not found.", 404);
  const b = await body<{ body: string; bodyMd: string; blockId: string; quote: string; anchor: string; replyTo: string; model: string; effort: string }>(c);
  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
  const { row, mentionsAi } = addComment(page, user, {
    body: text(b.body), bodyMd: text(b.bodyMd), blockId: text(b.blockId), quote: text(b.quote), anchor: text(b.anchor), replyTo: text(b.replyTo),
  });
  // Mentioning Kestra AI asks it: it answers in the thread, with the workspace tools and this person's permissions.
  const ctx = { user, origin: appOrigin(c), broadcast, editDoc, via: "Kestra AI" };
  const asked = mentionsAi ? askInThread({ user, comment: row, model: asModel(b.model), effort: asEffort(b.effort), ctx }) : {};
  return { ok: true, id: row.id, ...(asked.error ? { aiError: asked.error } : {}) };
}));

// A suggested edit (server/suggestions.ts). Its text is in the page's document; this is who's making it.
app.post("/api/pages/:id/suggestions", commentRoute(async (c) => {
  const page = getPage(c.req.param("id")!);
  if (!canAccess(page, c.get("user").id)) throw new CommentError("Page not found.", 404);
  const b = await body<{ id: string; blockId: string }>(c);
  startSuggestion(page, c.get("user"), String(b.id ?? ""), typeof b.blockId === "string" ? b.blockId : null);
}));

app.patch("/api/comments/:id", commentRoute(async (c) => {
  const b = await body<{ resolved: boolean; body: string; bodyMd: string; outcome: "accepted" | "rejected" | null }>(c);
  const id = c.req.param("id")!;
  if (b.outcome === "accepted" || b.outcome === "rejected" || b.outcome === null) settleSuggestion(id, c.get("user"), b.outcome);
  if (typeof b.body === "string" || typeof b.bodyMd === "string") editComment(id, c.get("user"), { body: b.body, bodyMd: b.bodyMd });
  if (typeof b.resolved === "boolean") resolveComment(id, c.get("user"), b.resolved);
}));

app.delete("/api/comments/:id", commentRoute((c) => deleteComment(c.req.param("id")!, c.get("user"))));

app.post("/api/comments/:id/reactions", commentRoute(async (c) => {
  const b = await body<{ emoji: string; on: boolean }>(c);
  react(c.req.param("id")!, c.get("user"), String(b.emoji ?? ""), b.on !== false);
}));

app.post("/api/pages/:id/reactions", commentRoute(async (c) => {
  const page = getPage(c.req.param("id")!);
  if (!canAccess(page, c.get("user").id)) throw new CommentError("Page not found.", 404);
  const b = await body<{ emoji: string; on: boolean }>(c);
  reactToPage(page, c.get("user"), String(b.emoji ?? ""), b.on !== false);
}));

// ── Live events stream ───────────────────────────────────────────────────────

app.get("/api/events", (c) =>
  streamSSE(c, async (stream) => {
    const queue: LiveEvent[] = [];
    let wake: (() => void) | undefined;
    const listener = (e: LiveEvent) => {
      queue.push(e);
      wake?.();
    };
    listeners.add(listener);
    stream.onAbort(() => {
      listeners.delete(listener);
      wake?.();
    });
    await stream.writeSSE({ event: "ready", data: "{}" });
    while (!stream.aborted) {
      if (!queue.length) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await new Promise<void>((r) => {
          wake = r;
          timer = setTimeout(r, 25_000); // heartbeat keeps proxies from closing the stream
        });
        clearTimeout(timer);
      }
      wake = undefined;
      if (stream.aborted) break;
      if (!queue.length) {
        await stream.writeSSE({ event: "ping", data: "{}" });
        continue;
      }
      await stream.writeSSE({ event: "change", data: JSON.stringify(queue.splice(0)) });
    }
    listeners.delete(listener);
  }),
);

// ── AI ───────────────────────────────────────────────────────────────────────

// Which providers have credentials, and every model they offer. Never returns
// the tokens or keys themselves.
app.get("/api/ai/config", async (c) => {
  const models = await aiModels();
  const { signedIn, account } = grokLoginState();
  const keyed = (p: "openai" | "xai") => ({
    connected: models.some((m) => m.provider === p),
    saved: !!getSetting(keySetting(p)),
    env: keyFromEnv(p),
  });
  return c.json({
    models,
    providers: {
      claude: {
        connected: aiAuth().mode !== "cli",
        mode: aiAuth().mode,
        saved: !!getSetting("claude_oauth_token"),
        env: !!process.env.CLAUDE_CODE_OAUTH_TOKEN,
      },
      openai: keyed("openai"),
      // Signed in or not only: a sign-in code in progress is for the owner's eyes.
      xai: { ...keyed("xai"), plan: { signedIn, account } },
    },
  });
});

app.post("/api/ai/status", async (c) => {
  const b = await body<{ provider?: string }>(c);
  return c.json(await aiStatus(isKeyProvider(b.provider) ? b.provider : "claude"));
});

// Save or remove (key: null) a provider's credential. Owner only.
app.put("/api/ai/providers/:provider", async (c) => {
  const denied = ownerOnly(c);
  if (denied) return denied;
  const provider = c.req.param("provider");
  const b = await body<{ key: string | null }>(c);
  const key = b.key?.trim() || null;
  if (provider === "claude") {
    if (key && !key.startsWith("sk-ant-")) return bad(c, "That doesn't look like a Claude token (expected sk-ant-…).");
    setSetting("claude_oauth_token", key);
  } else if (isKeyProvider(provider)) {
    const { name, keyPrefix } = KEY_PROVIDERS[provider];
    if (key && !key.startsWith(keyPrefix)) return bad(c, `That doesn't look like an ${name} API key (expected ${keyPrefix}…).`);
    setSetting(keySetting(provider), key);
  } else return bad(c, "Unknown AI provider.");
  return c.json({ ok: true });
});

// Grok on a SuperGrok plan: start a device-code sign-in, poll it, or sign out
// (which also cancels one in progress). Owner only.
app.post("/api/ai/providers/xai/login", async (c) => {
  const denied = ownerOnly(c);
  if (denied) return denied;
  try {
    return c.json(await startGrokLogin());
  } catch (err) {
    return bad(c, (err as Error).message);
  }
});

app.get("/api/ai/providers/xai/login", (c) => ownerOnly(c) ?? c.json(grokLoginState()));

app.delete("/api/ai/providers/xai/login", (c) => {
  const denied = ownerOnly(c);
  if (denied) return denied;
  grokSignOut();
  return c.json(grokLoginState());
});

// Any id; generate() falls back to a connected model if it isn't one.
const asModel = (m: unknown): AiModel | undefined => (typeof m === "string" ? m : undefined);

/** Stream a generation as SSE: `delta` (and `tool`) events, then `done` or `error`. */
function streamAi(
  c: Context<Env>,
  run: (onDelta: (t: string) => void, signal: AbortSignal, onTool: (a: ToolActivity) => void) => Promise<string>,
) {
  return streamSSE(c, async (stream) => {
    const controller = new AbortController();
    stream.onAbort(() => controller.abort());
    try {
      const text = await run(
        (t) => {
          void stream.writeSSE({ event: "delta", data: JSON.stringify(t) });
        },
        controller.signal,
        (a) => {
          void stream.writeSSE({ event: "tool", data: JSON.stringify(a) });
        },
      );
      await stream.writeSSE({ event: "done", data: JSON.stringify(text) });
    } catch (err) {
      if (!controller.signal.aborted)
        await stream.writeSSE({ event: "error", data: JSON.stringify((err as Error).message) });
    }
  });
}

const contextFor = (userId: string, pageId: string | undefined) => aiPageContext(userId, pageId, aiLockedIds());

const lockedFromAi = (c: Context, page: PageRow) =>
  page.archived_at !== null
    ? bad(c, "This page is archived, which hides it from AI. Unarchive it to use AI here.", 403)
    : bad(c, "This page is locked from AI. Unlock it from the page's ••• menu to use AI here.", 403);

/** With context on, Claude may also use the workspace tools, acting as this user. */
function chatTools(c: Context, user: User, scope: ChatScope | undefined): McpContext | undefined {
  return scope !== "none" ? { user, origin: appOrigin(c), broadcast, editDoc, via: "Kestra AI" } : undefined;
}

app.post("/api/ai/chat", async (c) => {
  const user = c.get("user");
  const b = await body<{ messages: ChatMessage[]; pageId: string; scope: ChatScope; model: string }>(c);
  const messages = (b.messages ?? [])
    .filter((m) => m && typeof m.content === "string")
    .slice(-30)
    .map((m): ChatMessage => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content }));
  if (!messages.length) return bad(c, "Ask something first.");
  const question = messages.filter((m) => m.role === "user").at(-1)?.content ?? "";
  const system = chatSystemFor(user, b.scope, b.pageId, question);
  const ctx = chatTools(c, user, b.scope);
  return streamAi(c, (onDelta, signal, onTool) =>
    generate({
      system,
      messages,
      model: asModel(b.model),
      signal,
      onDelta,
      workspace: ctx ? { ctx, onTool } : undefined,
    }),
  );
});

/** What to write: the words asked for, or a skill to follow (with what was typed beside it). */
function instructionOf(userId: string, b: { instruction?: string; skill?: string }): string {
  const asked = typeof b.instruction === "string" ? b.instruction : "";
  const found = typeof b.skill === "string" ? skillFor(userId, b.skill) : undefined;
  if (typeof b.skill === "string" && !found) return "";
  if (!found) return asked;
  noteUse(userId, found.page.id, null);
  return skillInstruction(found.block, asked);
}

app.post("/api/ai/inline", async (c) => {
  const user = c.get("user");
  const b = await body<{ instruction: string; selection: string; pageId: string; model: string; skill: string }>(c);
  const instruction = instructionOf(user.id, b);
  if (!instruction || !b.selection) return bad(c, "Select some text first.");
  const ctx = contextFor(user.id, b.pageId);
  if (ctx?.locked) return lockedFromAi(c, ctx.page);
  return streamAi(c, (onDelta, signal) =>
    generate({
      system: inlineSystem(),
      messages: [{ role: "user", content: inlinePrompt(instruction, b.selection!, ctx?.text ?? "") }],
      model: asModel(b.model),
      signal,
      onDelta,
    }),
  );
});

app.post("/api/ai/write", async (c) => {
  const user = c.get("user");
  const b = await body<{ instruction: string; pageId: string; model: string; skill: string }>(c);
  const instruction = instructionOf(user.id, b);
  if (!instruction) return bad(c, "Tell the AI what to write.");
  const ctx = contextFor(user.id, b.pageId);
  if (ctx?.locked) return lockedFromAi(c, ctx.page);
  return streamAi(c, (onDelta, signal) =>
    generate({
      system: writeSystem(),
      messages: [{ role: "user", content: writePrompt(instruction, ctx?.page.title ?? "", ctx?.text ?? "") }],
      model: asModel(b.model),
      signal,
      onDelta,
    }),
  );
});

const MAX_AI_HTML = 150_000;
// An HTML block's code, made from a description or changed (editor/HtmlBlock.tsx).
app.post("/api/ai/html", async (c) => {
  const user = c.get("user");
  const b = await body<{ instruction: string; code: string; pageId: string; model: string }>(c);
  const instruction = b.instruction?.trim().slice(0, 20_000);
  if (!instruction) return bad(c, "Tell the AI what to make.");
  if ((b.code?.length ?? 0) > MAX_AI_HTML) return bad(c, "This block's code is too long for the AI to rewrite.");
  const ctx = contextFor(user.id, b.pageId);
  if (ctx?.locked) return lockedFromAi(c, ctx.page);
  return streamAi(c, (onDelta, signal) =>
    generate({
      system: htmlSystem(),
      messages: [{ role: "user", content: htmlPrompt(instruction, b.code ?? "", ctx?.page.title ?? "", ctx?.text ?? "", databasesFor(user, ctx?.text ?? "", `${instruction} ${b.code ?? ""}`, aiLockedIds())) }],
      model: asModel(b.model),
      signal,
      onDelta,
    }),
  );
});

// Accepting the Ask AI card's result: saved as a chat whose card can undo it
// (threads.ts). The client calls this before it changes the page, then /done
// once its edit has reached the server.
app.post("/api/ai/inline-edits", async (c) => {
  const user = c.get("user");
  const b = await body<{ pageId: string; request: string; result: string; model: string }>(c);
  if (!b.pageId || !canAccess(getPage(b.pageId), user.id)) return bad(c, "Page not found.", 404);
  try {
    const ctx: McpContext = { user, origin: appOrigin(c), broadcast, editDoc };
    return c.json(
      await recordInlineEdit({
        userId: user.id,
        pageId: b.pageId,
        request: b.request ?? "",
        result: b.result ?? "",
        model: b.model,
        ctx,
      }),
    );
  } catch (err) {
    return threadErr(c, err);
  }
});

app.post("/api/ai/inline-edits/:id/done", async (c) => {
  const user = c.get("user");
  const ctx: McpContext = { user, origin: appOrigin(c), broadcast, editDoc };
  return (await finishInlineEdit(user.id, c.req.param("id"), ctx)) ? c.json({ ok: true }) : bad(c, "Edit not found.", 404);
});

// ── Chat threads ─────────────────────────────────────────────────────────────
// Saved per user (server/threads.ts). A reply is generated on the server and
// outlives the request that started it: the client reads it from
// /stream?after=<offset> and reconnects from where it left off.

const threadErr = (c: Context, err: unknown) =>
  err instanceof ThreadError ? c.json({ error: err.message }, err.status) : bad(c, (err as Error).message);

app.get("/api/ai/threads", (c) => c.json({ threads: listThreads(c.get("user").id) }));

app.post("/api/ai/threads", async (c) => {
  const user = c.get("user");
  const b = await body<{ pageId: string }>(c);
  // Only remember a page the user can read.
  const pageId = b.pageId && canAccess(getPage(b.pageId), user.id) ? b.pageId : null;
  return c.json({ thread: createThread(user.id, { pageId }) });
});

app.get("/api/ai/threads/:id", (c) => {
  const got = getThread(c.get("user").id, c.req.param("id"));
  return got ? c.json(got) : bad(c, "Chat not found.", 404);
});

app.patch("/api/ai/threads/:id", async (c) => {
  const b = await body<{ title: string }>(c);
  if (typeof b.title !== "string") return bad(c, "Give the chat a title.");
  return renameThread(c.get("user").id, c.req.param("id"), b.title)
    ? c.json({ ok: true })
    : bad(c, "Chat not found.", 404);
});

app.delete("/api/ai/threads/:id", (c) =>
  deleteThread(c.get("user").id, c.req.param("id")) ? c.json({ ok: true }) : bad(c, "Chat not found.", 404),
);

app.post("/api/ai/threads/:id/messages", async (c) => {
  const user = c.get("user");
  const threadId = c.req.param("id");
  const b = await body<{
    content: string;
    attachments: string[];
    quote: { pageId?: unknown; blockId?: unknown; text?: unknown };
    skill: string;
    pageId: string;
    scope: ChatScope;
    model: string;
    effort: string;
  }>(c);
  const content = typeof b.content === "string" ? b.content.trim() : "";
  const ids = Array.isArray(b.attachments) ? b.attachments.filter((x): x is string => typeof x === "string") : [];
  if (ids.length > MAX_PER_MESSAGE) return bad(c, `Attach at most ${MAX_PER_MESSAGE} files to one message.`);
  // Only the sender's own uploads; anyone else's ids are dropped.
  const attachments = attachmentsMeta(user.id, ids);
  const skill = typeof b.skill === "string" ? skillFor(user.id, b.skill) : undefined;
  if (typeof b.skill === "string" && !skill) return bad(c, "This skill can't be used now. Its page is locked from AI, archived or gone.", 404);
  if (!content && !attachments.length && !skill) return bad(c, "Ask something first.");
  let quote: Quote | null = null;
  if (b.quote && typeof b.quote.text === "string" && b.quote.text.trim()) {
    const page = getPage(String(b.quote.pageId));
    if (!canAccess(page, user.id)) return bad(c, "Page not found.", 404);
    if (page.archived_at !== null || aiLockedIds().has(page.id)) return bad(c, "This page is hidden from AI.", 403);
    const blockId = typeof b.quote.blockId === "string" ? b.quote.blockId.slice(0, 100) : null;
    quote = { pageId: page.id, blockId, text: b.quote.text.slice(0, MAX_QUOTE) };
  }
  if (!getThread(user.id, threadId)) return bad(c, "Chat not found.", 404);
  try {
    const question = [content, skill?.page.title].filter(Boolean).join(" ") || attachments.map((a) => a.name).join(" ");
    const system = chatSystemFor(user, b.scope, b.pageId, question);
    const tools = chatTools(c, user, b.scope);
    return c.json(
      startReply({
        userId: user.id,
        threadId,
        content,
        attachments,
        quote,
        skill: skill ? { id: skill.page.id, title: skill.page.title || "Untitled" } : null,
        system,
        model: asModel(b.model),
        effort: asEffort(b.effort),
        tools,
      }),
    );
  } catch (err) {
    return threadErr(c, err);
  }
});

// Files for a chat message: uploaded first, then named by id when it's sent.
// Only the uploader can read one back.
app.put("/api/ai/attachments/:id", async (c) => {
  if (Number(c.req.header("content-length") ?? 0) > MAX_ATTACHMENT_BYTES)
    return bad(c, "Attachments can be at most 25 MB.", 413);
  try {
    const data = new Uint8Array(await c.req.arrayBuffer());
    return c.json({
      attachment: saveAttachment({
        id: c.req.param("id"),
        userId: c.get("user").id,
        name: c.req.query("name") ?? "file",
        mime: c.req.header("content-type"),
        data,
      }),
    });
  } catch (err) {
    return bad(c, (err as Error).message);
  }
});

app.get("/api/ai/attachments/:id", (c) => {
  const file = readAttachment(c.req.param("id"), c.get("user").id);
  if (!file) return bad(c, "File not found.", 404);
  const inline = file.kind === "image" || file.kind === "pdf";
  return c.body(file.data as Uint8Array<ArrayBuffer>, 200, {
    "Content-Type": file.mime,
    "Content-Length": String(file.data.byteLength),
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${encodeURIComponent(file.name)}"`,
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
  });
});

// SSE: `start` {messageId}, `delta` {text, offset} from ?after=<offset>, then
// `end` {status, error}. Closing this stream never stops the reply; /stop does.
app.get("/api/ai/threads/:id/stream", (c) => {
  const messageId = streamTarget(c.get("user").id, c.req.param("id"), c.req.query("message") || undefined);
  if (!messageId) return bad(c, "Chat not found.", 404);
  const after = Number(c.req.query("after") ?? 0);
  return streamSSE(c, async (stream) => {
    const controller = new AbortController();
    stream.onAbort(() => controller.abort());
    await stream.writeSSE({ event: "start", data: JSON.stringify({ messageId }) });
    for await (const ev of streamMessage(messageId, after, controller.signal)) {
      if (stream.aborted) break;
      if (ev.type === "ping") await stream.writeSSE({ event: "ping", data: "{}" });
      else await stream.writeSSE({ event: ev.type, data: JSON.stringify(ev) });
    }
  });
});

app.post("/api/ai/threads/:id/stop", (c) =>
  stopReply(c.get("user").id, c.req.param("id")) ? c.json({ ok: true }) : bad(c, "Chat not found.", 404),
);

// Reviewing what a reply changed (ai-changes.ts): undo puts every page back as
// it was before the reply, redo puts the reply's version back, keep closes the
// review. Undo and redo answer 409 with `changedSince` when a page was edited
// in between; the client asks, then retries with `force`.
async function reviewRoute(c: Context<Env>, to: "before" | "after") {
  const user = c.get("user");
  const b = await body<{ force: boolean }>(c);
  try {
    const ctx: McpContext = { user, origin: appOrigin(c), broadcast, editDoc };
    return c.json({ changes: await revertReply(user.id, c.req.param("id")!, to, ctx, b.force === true) });
  } catch (err) {
    if (err instanceof ChangesError) return c.json({ error: err.message, changedSince: err.changedSince }, err.status);
    return bad(c, (err as Error).message);
  }
}
app.post("/api/ai/messages/:id/undo", (c) => reviewRoute(c, "before"));
app.post("/api/ai/messages/:id/redo", (c) => reviewRoute(c, "after"));
app.post("/api/ai/messages/:id/keep", (c) => {
  try {
    return c.json({ changes: keepReply(c.get("user").id, c.req.param("id")) });
  } catch (err) {
    return bad(c, (err as Error).message, err instanceof ChangesError && err.status === 404 ? 404 : 400);
  }
});
// The newest reply of yours that changed this page and still waits for review (the page's banner).
app.get("/api/ai/changes", (c) => c.json({ pending: pendingForPage(c.get("user").id, c.req.query("page") ?? "") }));
// The banner's Keep: every reply of yours still waiting on this page, so one click closes it.
app.post("/api/ai/changes/keep", async (c) => {
  const b = await body<{ pageId: string }>(c);
  if (typeof b.pageId !== "string" || !b.pageId) return bad(c, "pageId is required.");
  keepPage(c.get("user").id, b.pageId);
  return c.json({ ok: true });
});

// Saved chats from older builds' clients (one JSON blob per chat). Threads
// replaced them; their rows are imported into threads once on startup.
app.get("/api/chats", (c) => {
  const rows = db
    .prepare("SELECT id, title, updated_at FROM chats WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50")
    .all(c.get("user").id) as { id: string; title: string; updated_at: number }[];
  return c.json({ chats: rows.map((r) => ({ id: r.id, title: r.title, updatedAt: r.updated_at })) });
});

app.get("/api/chats/:id", (c) => {
  const row = db
    .prepare("SELECT id, title, messages FROM chats WHERE id = ? AND user_id = ?")
    .get(c.req.param("id"), c.get("user").id) as { id: string; title: string; messages: string } | undefined;
  if (!row) return bad(c, "Chat not found.", 404);
  return c.json({ id: row.id, title: row.title, messages: JSON.parse(row.messages) });
});

app.put("/api/chats/:id", async (c) => {
  const b = await body<{ title: string; messages: ChatMessage[] }>(c);
  db.prepare(
    `INSERT INTO chats (id, user_id, title, messages, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET title = excluded.title, messages = excluded.messages, updated_at = excluded.updated_at
     WHERE chats.user_id = excluded.user_id`,
  ).run(c.req.param("id"), c.get("user").id, (b.title ?? "New chat").slice(0, 120), JSON.stringify(b.messages ?? []), Date.now());
  return c.json({ ok: true });
});

app.delete("/api/chats/:id", (c) => {
  db.prepare("DELETE FROM chats WHERE id = ? AND user_id = ?").run(c.req.param("id"), c.get("user").id);
  return c.json({ ok: true });
});

// ── AI agents: personal access tokens + MCP ──────────────────────────────────
// Agents (Claude, ChatGPT, Cursor, Claude Code…) connect to /mcp with a token
// from Settings → AI → MCP server and act as the person who made it.

app.get("/api/tokens", (c) => c.json({ tokens: listApiTokens(c.get("user").id) }));

app.post("/api/tokens", async (c) => {
  const b = await body<{ name: string }>(c);
  return c.json(createApiToken(c.get("user").id, b.name ?? ""));
});

app.delete("/api/tokens/:id", (c) =>
  deleteApiToken(c.get("user").id, c.req.param("id")) ? c.json({ ok: true }) : bad(c, "Token not found.", 404),
);

/** The address people reach the app at (Tailscale serve forwards https). */
function publicOrigin(c: Context): string {
  const url = new URL(c.req.url);
  const proto = c.req.header("x-forwarded-proto") ?? url.protocol.replace(":", "");
  const host = c.req.header("x-forwarded-host") ?? c.req.header("host") ?? url.host;
  return `${proto}://${host}`;
}

/** The public address connectors use (KV_PUBLIC_URL, set by `kv public on`). */
const issuer = (c: Context): string => process.env.KV_PUBLIC_URL?.replace(/\/+$/, "") || publicOrigin(c);

/**
 * Where people open pages: over Funnel that's the tailnet address. KV_APP_URL
 * (set by `kv public on`) when the app isn't on 443, else the same host on 443.
 */
function appOrigin(c: Context): string {
  if (!viaFunnel(c)) return publicOrigin(c);
  const app = process.env.KV_APP_URL?.replace(/\/+$/, "");
  if (app) return app;
  const u = new URL(issuer(c));
  u.port = "";
  return u.origin;
}

app.get("/api/agents/config", (c) =>
  c.json({
    publicUrl: process.env.KV_PUBLIC_URL ? `${issuer(c)}/mcp` : null,
    // Where a form shared on the web opens: `kv public on` says when it publishes /form too.
    formsUrl: process.env.KV_PUBLIC_URL && process.env.KV_PUBLIC_FORMS === "1" ? `${issuer(c)}/form` : null,
    grants: listGrants(c.get("user").id),
  }),
);

app.delete("/api/oauth/grants/:id", (c) =>
  revokeGrant(c.get("user").id, c.req.param("id")) ? c.json({ ok: true }) : bad(c, "App not found.", 404),
);

app.route(
  "/",
  oauthRoutes({
    issuer,
    currentUser: (c) => userForSession(getCookie(c, SESSION_COOKIE)),
    startSession: (c, user) => startSession(c, user),
  }),
);

/** A document as it's open now, or else as stored. */
function liveDoc(name: string): Uint8Array | null {
  const live = hocuspocus.documents.get(name);
  return live ? Y.encodeStateAsUpdate(live) : loadDoc(name);
}

/** Edit a page's body, or a synced block's ("synced:<id>"), in the live document. */
async function editDoc(pageId: string, user: User, edit: (fragment: Y.XmlFragment) => void): Promise<void> {
  const connection = await hocuspocus.openDirectConnection(syncedIdFromDoc(pageId) ? pageId : docName(pageId), {
    user,
    via: currentAgent(),
    restore: currentRestore(),
  });
  try {
    await connection.transact((doc) => edit(doc.getXmlFragment(FRAGMENT)));
  } finally {
    await connection.disconnect(); // stores the doc (and its text snapshot) right away
  }
}

app.post("/mcp", async (c) => {
  const header = c.req.header("authorization") ?? "";
  const token = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim();
  const user = userForApiToken(token) ?? userForAccessToken(token);
  if (!user) {
    // Points OAuth clients (claude.ai, ChatGPT) at how to sign in.
    const metadata = `${viaFunnel(c) ? issuer(c) : publicOrigin(c)}/.well-known/oauth-protected-resource/mcp`;
    c.header("WWW-Authenticate", `Bearer resource_metadata="${metadata}"${token ? ', error="invalid_token"' : ""}`);
    return bad(c, "Missing or invalid token. Create one in Kestra under Settings → AI → MCP server.", 401);
  }
  let payload: unknown;
  try {
    payload = await c.req.json();
  } catch {
    return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  // The page history names the agent: the token's name, or the connected app's.
  const via = apiTokenName(token) ?? accessTokenApp(token) ?? "An agent";
  const reply = await handleMcp(payload, { user, origin: appOrigin(c), broadcast, editDoc, via });
  return reply ? c.json(reply) : c.body(null, 202);
});

// Stateless server: no server-initiated stream, no sessions to end.
app.on(["GET", "DELETE"], "/mcp", (c) => c.body(null, 405, { Allow: "POST" }));

// ── Forms ────────────────────────────────────────────────────────────────────
// Filling out a form view, by someone in the workspace or, for a form shared on
// the web, by anyone (server/forms.ts). From outside there's no session at all:
// only forms shared on the web answer there.

const formUser = (c: Context): User | null => (viaFunnel(c) ? null : (readSession(c) ?? null));

app.get("/form/:id/data", (c) => {
  const opened = openForm(c.req.param("id"), formUser(c), c.req.query("preview") === "1");
  // From outside, a form for the workspace is no different from one that isn't there.
  return c.json(viaFunnel(c) && opened.state === "signin" ? { state: "missing" } : opened, 200, { "Cache-Control": "no-store" });
});

app.get("/form/:id/image/:file", (c) => {
  const image = formImage(c.req.param("id"), c.req.param("file"), formUser(c));
  if (!image) return c.text("Not found", 404);
  return c.body(image.data as Uint8Array<ArrayBuffer>, 200, {
    "Content-Type": image.mime,
    "Cache-Control": "private, max-age=3600",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
  });
});

app.post("/form/:id/responses", bodyLimit({ maxSize: MAX_RESPONSE_BYTES + 1024 * 1024, onError: (c) => bad(c, "The files are too big together: up to 30 MB.", 413) }), async (c) => {
  const id = c.req.param("id");
  const user = formUser(c);
  try {
    const opened = openForm(id, user);
    if (opened.state !== "open" && opened.state !== "signin") throw new FormError(opened.state === "closed" ? "This form is closed." : "This form isn't available.", 404);
    const data = await c.req.formData();
    const answers = JSON.parse(String(data.get("answers") ?? "{}")) as Answers;
    const files: Record<string, AnswerFile[]> = {};
    let bytes = 0;
    for (const [key, value] of data.entries()) {
      if (typeof value === "string" || !key.startsWith("file:")) continue;
      const file = { name: value.name, mime: value.type, data: new Uint8Array(await value.arrayBuffer()) };
      bytes += file.data.byteLength;
      (files[key.slice(5)] ??= []).push(file);
    }
    // Tailscale names the caller in the last address of the header; anything before it is the caller's own say.
    if (!user) limitWeb(id, c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() ?? "unknown", bytes);
    const made = submitForm(id, user, answers && typeof answers === "object" ? answers : {}, files);
    broadcast({ type: "pages" });
    broadcast({ type: "database", pageId: made.databaseId });
    return c.json({ ok: true, page: made.mine ? made.pageId : null });
  } catch (err) {
    if (err instanceof FormError) return c.json({ error: err.message, problems: err.problems }, err.status);
    console.warn("a form response failed", err);
    return bad(c, "That didn't go through. Check your answers and try again.");
  }
});

// Its page, from outside: a small app of its own (src/form/web.tsx), not Kestra. Inside, Kestra shows the form itself.
app.use("/form/assets/*", serveStatic({ root: STATIC_DIR }));
app.get("/form/:id", async (c, next) => {
  if (!viaFunnel(c)) return next();
  const file = join(STATIC_DIR, "form", "index.html");
  if (!existsSync(file)) return c.text("Not found", 404);
  return c.html(readFileSync(file, "utf8"), 200, {
    "Cache-Control": "no-cache",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex",
    "Referrer-Policy": "no-referrer",
  });
});

// ── Static client (production) ───────────────────────────────────────────────

if (existsSync(STATIC_DIR)) {
  // Read per request (it's tiny) so a rebuild never leaves stale asset hashes.
  const indexHtml = () => readFileSync(join(STATIC_DIR, "index.html"), "utf8");
  // Hashed file names never change content: cache them for good. The build
  // writes .br/.gz copies (vite.config.ts) that serveStatic picks by Accept-Encoding.
  app.use("/assets/*", async (c, next) => {
    await next();
    if (c.res.status === 200) c.res.headers.set("Cache-Control", "public, max-age=31536000, immutable");
  });
  app.use("/assets/*", serveStatic({ root: STATIC_DIR, precompressed: true }));
  // An asset from an older build: a 404, not the app's HTML (which a browser would cache as that script).
  app.all("/assets/*", (c) => c.text("Not found", 404));
  // Browsers also ask for /favicon.ico and the PNG/touch icons directly; without these they'd get the app's HTML.
  for (const icon of [
    "/favicon.svg",
    "/favicon.ico",
    "/favicon-32.png",
    "/apple-touch-icon.png",
    "/icon-192.png",
    "/icon-512.png",
    "/manifest.webmanifest",
  ])
    app.use(icon, serveStatic({ root: STATIC_DIR }));
  // The offline service worker (src/offline/sw.js): always re-checked, so a new build's worker installs promptly.
  app.get("/sw.js", (c) => {
    const file = join(STATIC_DIR, "sw.js");
    if (!existsSync(file)) return c.text("Not found", 404);
    return c.body(readFileSync(file, "utf8"), 200, {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "no-cache",
    });
  });
  // Link previews (Slack, iMessage…) need an absolute og:image, so fill in the address this request came in on.
  // kv-client tells the app which build it is, to notice when the server has a newer one.
  app.get("*", (c) =>
    c.req.path.startsWith("/api/")
      ? bad(c, "Not found.", 404)
      : c.html(
          indexHtml()
            .replace('content="/icon-512.png"', `content="${publicOrigin(c)}/icon-512.png"`)
            .replace("<head>", `<head>\n    <meta name="kv-client" content="${clientBuild()}" />`),
          200,
          // Always ask, so a new release's asset hashes load right away.
          { "Cache-Control": "no-cache" },
        ),
  );
}

// ── First-run content ────────────────────────────────────────────────────────

function seedWelcome(userId: string): void {
  createPage({
    userId,
    title: "Getting started",
    icon: "👋",
    activity: false,
    markdown: `Welcome to your workspace. Everything here is made of **blocks** — type \`/\` for the block menu.

## Try it
- [ ] Type \`/\` to add a heading, to-do, toggle, quote, code, table, or image
- [ ] Select text to format it — or pick **Ask AI** to rewrite it
- [ ] Press **Space** on an empty line to have AI write for you
- [ ] Press **⌘J** to chat with Kestra AI about this page or the whole workspace
- [ ] Drag the ⋮⋮ handle to reorder blocks; press Tab to nest them
- [ ] Invite teammates from **Settings → Members** and edit together in real time

> Your data lives on your own server. AI runs on the provider you connect: Claude, ChatGPT or Grok.`,
  });
  createPage({ userId, title: "Private notes", icon: "🔒", private: true, markdown: "Only you can see pages in **Private**.", activity: false });
}

// ── Collaboration server (Yjs over WebSocket) ────────────────────────────────

interface CollabContext {
  user: User;
  /** The agent editing as `user` through editDoc, and the restore it's part of, for the page history. */
  via?: string;
  restore?: Set<string>;
}

const hocuspocus = new Hocuspocus<CollabContext>({
  quiet: true,
  debounce: 1500,
  maxDebounce: 8000,
  async onAuthenticate({ requestHeaders, documentName, token }) {
    const user = userForSession(readCookie(requestHeaders.get("cookie"), SESSION_COOKIE));
    // `reason` reaches the client: "forbidden" tells it to drop its cached copy of the page.
    if (!user) throw Object.assign(new Error("Not signed in"), { reason: "unauthenticated" });
    if (!knowsEveryBlock(token)) throw Object.assign(new Error("Restart to update"), { reason: "outdated" });
    // A synced block opens for whoever can open the page its original is on.
    const syncedId = syncedIdFromDoc(documentName);
    if (syncedId !== undefined) {
      if (!canOpenSynced(syncedId, user.id)) throw Object.assign(new Error("Forbidden"), { reason: "forbidden" });
      return { user };
    }
    // A template's body opens for whoever can open its database.
    if (templateIdFromDoc(documentName) !== undefined) {
      if (!canOpenTemplateDoc(documentName, user.id)) throw Object.assign(new Error("Forbidden"), { reason: "forbidden" });
      return { user };
    }
    const pageId = pageIdFromDoc(documentName);
    if (!pageId || !canAccess(getPage(pageId), user.id))
      throw Object.assign(new Error("Forbidden"), { reason: "forbidden" });
    return { user };
  },
  extensions: [
    new Database({
      fetch: async ({ documentName }) => loadDoc(documentName),
      store: async ({ documentName, state, document, lastContext }) => {
        const context = lastContext as CollabContext | undefined;
        storeDoc(documentName, new Uint8Array(state), document, context?.user?.id, context);
      },
    }),
  ],
});

useSyncedDocs({
  edit: (name, user, edit) => editDoc(name.startsWith("page:") ? name.slice(5) : name, user, edit),
  read: liveDoc,
});
onSyncedChange((pages) => {
  broadcast({ type: "synced" });
  if (pages) broadcast({ type: "pages" });
});

// Template bodies are live documents too: agents' edits reach an open editor, and a new row copies what's on screen.
useTemplateDocs({
  edit: async (name, user, edit) => {
    const connection = await hocuspocus.openDirectConnection(name, { user, via: currentAgent() });
    try {
      await connection.transact((doc) => edit(doc.getXmlFragment(FRAGMENT)));
    } finally {
      await connection.disconnect();
    }
  },
  read: liveDoc,
});

const server = createAdaptorServer({ fetch: app.fetch });
const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });

server.on("upgrade", (req: IncomingMessage, socket, head) => {
  if (!req.url?.startsWith("/collab")) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    const request = new Request(`http://${req.headers.host ?? "localhost"}${req.url}`, { headers });
    const connection = hocuspocus.handleConnection(ws, request);
    ws.on("message", (data: Buffer) => connection.handleMessage(new Uint8Array(data)));
    ws.on("close", (code: number, reason: Buffer) => connection.handleClose({ code, reason: reason.toString() }));
    ws.on("pong", () => connection.touch());
  });
});

scheduleBackups();

// Which pages each one links to (backlinks), and page text that keeps line breaks, blank lines between blocks, images, heading levels (1–4), numbered-list order, inline marks, link URLs, tables, and toggles and callouts with what they hold: rewrite older snapshots once.
const PAGE_TEXT_VERSION = "10";
if (getSetting("page_text_version") !== PAGE_TEXT_VERSION) {
  const refreshed = refreshPageTexts();
  setSetting("page_text_version", PAGE_TEXT_VERSION);
  if (refreshed) console.log(`Refreshed the text of ${refreshed} page${refreshed === 1 ? "" : "s"}.`);
}

// Sub-pages made before page blocks were placed for them show in their parent's body: once.
if (getSetting("subpage_blocks_version") !== "1") {
  const placed = placeUnplacedSubpages();
  setSetting("subpage_blocks_version", "1");
  if (placed) console.log(`Placed ${placed} sub-page${placed === 1 ? "" : "s"} in their parent's body.`);
}

// Chat replies that were streaming when the server stopped can't continue.
const interrupted = markInterrupted();
if (interrupted) console.log(`Marked ${interrupted} unfinished AI repl${interrupted === 1 ? "y" : "ies"} as interrupted.`);
try {
  const imported = importLegacyChats();
  if (imported) console.log(`Imported ${imported} saved chat${imported === 1 ? "" : "s"} into threads.`);
} catch (err) {
  console.error("Couldn't import saved chats:", err);
}

startScheduler(routineDeps);
startReminders();
startRepeats();
startAutomations();

server.listen(PORT, HOST, () => {
  console.log(`KestraVault web is running on http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`);
  // Learn which Claude model each alias is now, so the first model menu opens with versions and no wait.
  void aiModels().catch(() => undefined);
  console.log(`AI mode: ${aiAuth().mode}`);
});

const shutdown = async () => {
  // An edit made in the last few seconds still starts what it should.
  await Promise.race([settleAutomations(), new Promise((done) => setTimeout(done, 3000))]).catch(() => {});
  hocuspocus.flushPendingStores();
  server.close();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
