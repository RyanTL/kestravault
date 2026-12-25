import { createSdkMcpServer, tool, type Options } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { INSTRUCTIONS, TOOL_DEFS, runTool, toolResult, type McpContext, type ToolDef, type ToolOutcome } from "./mcp.ts";
import type { ChangeTracker } from "./ai-changes.ts";
import { MEMORY_DEFS, isMemoryTool, runMemoryTool } from "./ai-memory.ts";
import { canAccess, getPage } from "./pages.ts";

// ── The built-in assistant's workspace tools ─────────────────────────────────
// Kestra AI (Claude) can search, read and edit the workspace through the same
// tools the /mcp endpoint offers to outside agents, served in-process by the
// Agent SDK. Every call runs mcp.ts's handler as the person chatting, so page
// access and private pages apply exactly as in the app, and body edits go
// through the live Yjs document so open editors see them at once.
//
// These are the ONLY tools the model gets: every built-in Claude Code tool
// (Bash, Read, Write, Edit, WebFetch, …) stays off, so it still can't touch
// the server's files, shell or network.

export const SERVER_NAME = "kestra";
const PREFIX = `mcp__${SERVER_NAME}__`;

/**
 * /mcp tools the built-in assistant doesn't get. Trashing and deleting columns
 * are left to people: a page's text could try to talk the model into them, they
 * are read-heavy workspaces where deletes are rare, and a deleted column's
 * values can't be restored from Trash.
 */
export const WITHHELD_TOOLS: ReadonlySet<string> = new Set(["trash_page", "delete_database_property", "delete_comment", "delete_routine", "delete_automation"]);
/** The /mcp tools it may use, plus its own for looking back at and undoing what it did (ai-memory.ts). */
const ASSISTANT_DEFS: ToolDef[] = [...TOOL_DEFS.filter((t) => !WITHHELD_TOOLS.has(t.name)), ...MEMORY_DEFS];

/** The SDK-facing names, e.g. "mcp__kestra__get_page". The only tools the assistant may call. */
export const ASSISTANT_TOOLS = ASSISTANT_DEFS.map((t) => PREFIX + t.name);

/** Built-in tools, listed as well as switched off, in case a newer SDK adds one to the base set. */
export const BUILTIN_TOOLS = [
  "Agent",
  "Bash",
  "BashOutput",
  "Edit",
  "ExitPlanMode",
  "Glob",
  "Grep",
  "KillShell",
  "ListMcpResourcesTool",
  "MultiEdit",
  "NotebookEdit",
  "Read",
  "ReadMcpResourceTool",
  "Skill",
  "Task",
  "TodoWrite",
  "ToolSearch",
  "WebFetch",
  "WebSearch",
  "Write",
];

/** One step of tool use, shown in the chat ("Searched pages", "Edited Roadmap"). */
export interface ToolActivity {
  tool: string;
  label: string;
  ok: boolean;
  /** The page it touched, when there is one the user can open. */
  pageId?: string;
  /** The routine it set up or changed, for the card under the reply. */
  routineId?: string;
}

export interface WorkspaceTools {
  ctx: McpContext;
  onTool: (activity: ToolActivity) => void;
  /** A tool call is starting: what it's doing, in the present tense ("Reading Roadmap"). */
  onToolStart?: (label: string) => void;
  /** Saves pages before the reply changes them, so the person can undo it (ai-changes.ts). */
  changes?: ChangeTracker;
}

/** Turns allowed per answer: enough to search, read a few pages and write back. */
export const MAX_TOOL_TURNS = 16;

/** Run a tool for the assistant: the shared handler, then a line for the chat. */
export async function runAssistantTool(name: string, args: Record<string, unknown>, tools: WorkspaceTools) {
  if (WITHHELD_TOOLS.has(name)) throw new Error(`${name} isn't available to Kestra AI.`);
  tools.onToolStart?.(describeToolStart(name, args, tools.ctx.user.id));
  await tools.changes?.before(name, args);
  const outcome = isMemoryTool(name)
    ? await runMemoryTool(name, args, tools.ctx, tools.changes)
    : await runTool(name, args, tools.ctx);
  tools.changes?.after(name, outcome);
  tools.onTool(describeToolCall(name, args, outcome));
  return outcome;
}

/** Agent SDK options that give Claude the workspace tools and nothing else. */
export function workspaceToolOptions(tools: WorkspaceTools): Partial<Options> {
  const server = createSdkMcpServer({
    name: SERVER_NAME,
    version: process.env.KV_VERSION ?? "dev",
    instructions: INSTRUCTIONS,
    alwaysLoad: true, // listed up front, never behind ToolSearch (which is off)
    tools: ASSISTANT_DEFS.map((def) =>
      tool(
        def.name,
        def.description,
        zodShape(def),
        async (args) => toolResult(await runAssistantTool(def.name, args as Record<string, unknown>, tools)),
        { annotations: { title: def.title, ...def.annotations } },
      ),
    ),
  });
  return {
    tools: [], // no built-in tools at all
    disallowedTools: BUILTIN_TOOLS,
    mcpServers: { [SERVER_NAME]: server },
    strictMcpConfig: true, // ignore any MCP config on the host
    allowedTools: ASSISTANT_TOOLS,
    permissionMode: "dontAsk", // anything not allowed above is denied, never prompted
    maxTurns: MAX_TOOL_TURNS,
  };
}

type JsonSchema = { type?: unknown; description?: string; properties?: Record<string, JsonSchema>; items?: JsonSchema };

/**
 * The tool's JSON Schema as the Zod shape the Agent SDK takes. The SDK only
 * carries over descriptions set on the top-level fields, so each field gets
 * its description again, with those of nested fields (a row's title, values…)
 * folded in.
 */
export function zodShape(def: ToolDef): z.ZodRawShape {
  const json = def.inputSchema as JsonSchema;
  const schema = z.fromJSONSchema(json as Parameters<typeof z.fromJSONSchema>[0]);
  if (!(schema instanceof z.ZodObject)) throw new Error(`${def.name}: input schema isn't an object`);
  return Object.fromEntries(
    Object.entries(schema.shape as Record<string, z.ZodType>).map(([key, field]) => {
      const text = fieldDescription(json.properties?.[key]);
      return [key, text ? field.describe(text) : field];
    }),
  );
}

function fieldDescription(prop: JsonSchema | undefined): string | undefined {
  if (!prop) return undefined;
  const inner = prop.items ?? prop;
  const nested = Object.entries(inner.properties ?? {})
    .map(([k, p]) => (p.description ? `${k}: ${p.description.replace(/\.$/, "")}` : k))
    .join("; ");
  if (!nested) return prop.description;
  const intro = prop.items ? "Each item has" : "Fields";
  return [prop.description, `${intro} — ${nested}`].filter(Boolean).join(" ");
}

// ── Activity lines ───────────────────────────────────────────────────────────

const quote = (s: unknown) => (typeof s === "string" && s.trim() ? ` for “${s.trim().slice(0, 60)}”` : "");

/**
 * A short, human line for one call. Titles are only looked up after the call
 * succeeded, i.e. after the handler checked the user can see the page, so a
 * failed call never reveals the title of a page the user can't open.
 */
export function describeToolCall(name: string, args: Record<string, unknown>, outcome: ToolOutcome): ToolActivity {
  if (!outcome.ok) return { tool: name, label: `${FAILED[name] ?? "A workspace action failed"}: ${outcome.error}`, ok: false };
  const r = outcome.result as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const titleOf = (id: unknown) => (typeof id === "string" ? getPage(id)?.title || "Untitled" : "Untitled");
  const count = (list: unknown, noun: string) => `${(list as unknown[]).length} ${noun}${(list as unknown[]).length === 1 ? "" : "s"}`;
  const on = (id: unknown, label: string): ToolActivity => ({
    tool: name,
    label,
    ok: true,
    ...(typeof id === "string" ? { pageId: id } : {}),
  });
  switch (name) {
    case "search_pages":
      return on(undefined, `Searched pages${quote(args.query)}`);
    case "search_places":
      return on(undefined, `Looked up${quote(args.query) || " a place"}`);
    case "list_pages":
      return args.parent_id ? on(args.parent_id, `Listed pages in ${titleOf(args.parent_id)}`) : on(undefined, "Listed pages");
    case "get_page":
      return on(r.id, `Read ${r.title}`);
    case "list_backlinks":
      return on(args.page_id, `Looked at what links to ${titleOf(args.page_id)}`);
    case "get_page_history":
      return on(args.page_id, `Read the history of ${titleOf(args.page_id)}`);
    case "get_page_version":
      return on(args.page_id, `Read an earlier version of ${titleOf(args.page_id)}`);
    case "restore_page_version":
      return on(args.page_id, r.restored ? `Restored an earlier version of ${titleOf(args.page_id)}` : `Checked what restoring ${titleOf(args.page_id)} would undo`);
    case "list_trash":
      return on(undefined, `Looked in Trash${quote(args.query)}`);
    case "restore_page":
      return on(r.page?.id, `Restored ${r.page?.title} from Trash`);
    case "create_page":
      return on(r.page?.id, `Created ${r.page?.title}`);
    case "append_to_page":
    case "replace_page_content":
      return on(r.page?.id, `Edited ${r.page?.title}`);
    case "update_page":
      return on(r.page?.id, `Updated ${r.page?.title}`);
    case "trash_page":
      return on(undefined, `Moved ${titleOf(args.page_id)} to Trash`);
    case "view_image":
      return on(r.page?.id, `Looked at ${r.name} in ${r.page?.title}`);
    case "get_database":
      return on(r.id, `Read ${r.title}`);
    case "create_database":
      return on(r.database?.id, `Created database ${r.database?.title}`);
    case "update_database":
      return on(r.database?.id, `Changed settings of ${r.database?.title}`);
    case "add_database_property":
      return on(args.database_id, `Added column ${r.property?.name} to ${titleOf(args.database_id)}`);
    case "duplicate_database_property":
      return on(args.database_id, `Duplicated column ${args.property} in ${titleOf(args.database_id)}`);
    case "update_database_property":
      return on(args.database_id, `Changed column ${r.property?.name} in ${titleOf(args.database_id)}`);
    case "create_database_view":
      return on(args.database_id, `Added view ${r.view?.name} to ${titleOf(args.database_id)}`);
    case "update_database_view":
      return on(args.database_id, `Changed view ${r.view?.name} in ${titleOf(args.database_id)}`);
    case "delete_database_view":
      return on(args.database_id, `Deleted view ${r.deleted} from ${titleOf(args.database_id)}`);
    case "create_linked_database_view":
      return on(r.page?.id, `Showed ${r.database?.title} in ${r.page?.title}`);
    case "create_database_template":
      return on(args.database_id, `Added template ${r.template?.title} to ${titleOf(args.database_id)}`);
    case "update_database_template":
      return on(args.database_id, `Changed template ${r.template?.title} in ${titleOf(args.database_id)}`);
    case "delete_database_template":
      return on(args.database_id, `Removed template ${r.removed} from ${titleOf(args.database_id)}`);
    case "query_database":
      return on(args.database_id, `Queried ${titleOf(args.database_id)} (${r.matched} match${r.matched === 1 ? "" : "es"})`);
    case "add_database_rows":
      return on(args.database_id, `Added ${r.added} row${r.added === 1 ? "" : "s"} to ${titleOf(args.database_id)}`);
    case "update_database_row":
      return on(r.id, `Updated ${r.title || "Untitled"}`);
    case "update_database_rows":
      return on(args.database_id, `Updated ${r.updated} row${r.updated === 1 ? "" : "s"} in ${titleOf(args.database_id)}`);
    case "list_comments":
      return on(args.page_id, `Read the comments on ${titleOf(args.page_id)}`);
    case "add_comment":
      return on(args.page_id, `Commented on ${titleOf(args.page_id)}`);
    case "suggest_edits":
      return on(args.page_id, `Suggested ${count(r.suggestions, "edit")} on ${titleOf(args.page_id)}`);
    case "resolve_suggestion":
      return on(args.page_id, `${args.action === "accept" ? "Accepted" : "Rejected"} ${count(r.accepted ?? r.rejected, "suggestion")} on ${titleOf(args.page_id)}`);
    case "update_comment": {
      const did = args.resolved === true ? "Resolved" : args.resolved === false ? "Reopened" : args.body ? "Edited" : "Reacted to";
      return on(r.page_id, `${did} a comment on ${titleOf(r.page_id)}`);
    }
    case "list_skills":
      return on(undefined, "Looked through skills");
    case "get_skill":
      return on(r.id, `Used the skill ${r.name}`);
    case "save_skill":
      return on(r.page?.id, r.created ? `Made the skill ${r.page?.title}` : `Updated the skill ${r.page?.title}`);
    case "list_automations":
      return on(r.database?.id, `Looked at the automations of ${r.database?.title}`);
    case "save_automation": {
      const did = r.created ? "Set up" : args.paused === true ? "Turned off" : args.paused === false && r.automation?.on ? "Turned on" : "Changed";
      return on(String(args.database_id), `${did} the automation ${r.automation?.name}${r.note ? ", which waits for you to turn it on" : ""}`);
    }
    case "list_routines":
      return on(undefined, "Looked at your routines");
    case "save_routine": {
      const did = r.created ? "Set up" : args.paused === true ? "Paused" : args.paused === false ? "Turned on" : "Changed";
      return { ...on(undefined, `${did} the routine ${r.routine?.name}`), routineId: String(r.routine?.id) };
    }
    case "search_memory":
      return on(undefined, `Looked in memory${quote(args.query)}`);
    case "save_memory":
      return on(r.memory?.id, r.created ? `Remembered ${r.memory?.title}` : `Updated the memory ${r.memory?.title}`);
    case "forget_memory":
      return on(undefined, `Forgot ${r.memory?.title}`);
    case "list_my_changes":
      return on(undefined, "Looked back at earlier changes");
    case "undo_my_changes": {
      const pages = new Set((r.undone as { page_id: string }[]).map((x) => x.page_id));
      const only = pages.size === 1 ? [...pages][0] : undefined;
      return on(only, only ? `Undid changes to ${titleOf(only)}` : `Undid changes to ${pages.size} pages`);
    }
    default:
      return on(undefined, `Used ${name}`);
  }
}

/**
 * What a call is doing while it runs ("Reading Roadmap"). A page's title is
 * only named if this user can open the page; otherwise it's "a page".
 */
export function describeToolStart(name: string, args: Record<string, unknown>, userId: string): string {
  const id = args.page_id ?? args.database_id ?? args.row_id ?? args.parent_id;
  const page = typeof id === "string" ? getPage(id) : undefined;
  const title = canAccess(page, userId) ? page.title || "Untitled" : "a page";
  const named = (s: unknown) => (typeof s === "string" && s.trim() ? `“${s.trim().slice(0, 60)}”` : "a page");
  switch (name) {
    case "search_pages":
      return `Searching pages${quote(args.query)}`;
    case "search_places":
      return `Looking up${quote(args.query) || " a place"}`;
    case "list_pages":
      return args.parent_id ? `Looking through ${title}` : "Looking through pages";
    case "get_page":
    case "get_database":
      return `Reading ${title}`;
    case "list_backlinks":
      return `Looking at what links to ${title}`;
    case "get_page_history":
      return `Reading the history of ${title}`;
    case "get_page_version":
      return `Reading an earlier version of ${title}`;
    case "restore_page_version":
      return `Restoring an earlier version of ${title}`;
    case "list_trash":
      return "Looking in Trash";
    case "restore_page":
      return `Restoring ${title} from Trash`;
    case "view_image":
      return `Looking at an image in ${title}`;
    case "create_page":
      return `Creating ${named(args.title)}`;
    case "create_database":
      return `Creating database ${named(args.title)}`;
    case "append_to_page":
    case "replace_page_content":
      return `Editing ${title}`;
    case "query_database":
      return `Querying ${title}`;
    case "add_database_rows":
      return `Adding rows to ${title}`;
    case "update_database_rows":
      return `Updating rows in ${title}`;
    case "list_comments":
      return `Reading the comments on ${title}`;
    case "add_comment":
      return `Commenting on ${title}`;
    case "suggest_edits":
      return `Suggesting edits on ${title}`;
    case "resolve_suggestion":
      return `Settling suggestions on ${title}`;
    case "update_comment":
      return "Updating a comment";
    case "list_skills":
      return "Looking through skills";
    case "get_skill":
      return "Reading a skill";
    case "save_skill":
      return args.page_id ? `Updating the skill ${title}` : `Making the skill ${named(args.name)}`;
    case "list_automations":
      return "Looking at a database's automations";
    case "save_automation":
      return args.automation_id ? "Changing an automation" : `Setting up ${named(args.name)}`;
    case "list_routines":
      return "Looking at your routines";
    case "save_routine":
      return args.routine_id ? "Changing a routine" : `Setting up ${named(args.name)}`;
    case "search_memory":
      return "Looking through memory";
    case "save_memory":
      return args.memory_id ? "Updating a memory" : `Remembering ${named(args.title)}`;
    case "forget_memory":
      return "Forgetting a memory";
    case "list_my_changes":
      return "Looking back at earlier changes";
    case "undo_my_changes":
      return "Undoing earlier changes";
    default:
      return `Updating ${title}`;
  }
}

const FAILED: Record<string, string> = {
  search_pages: "Search failed",
  search_places: "Couldn't look up a place",
  list_pages: "Couldn't list pages",
  get_page: "Couldn't read a page",
  create_page: "Couldn't create a page",
  append_to_page: "Couldn't edit a page",
  replace_page_content: "Couldn't edit a page",
  update_page: "Couldn't update a page",
  trash_page: "Couldn't move a page to Trash",
  view_image: "Couldn't view an image",
  list_backlinks: "Couldn't look at what links there",
  get_page_history: "Couldn't read the history",
  get_page_version: "Couldn't read that version",
  restore_page_version: "Couldn't restore that version",
  list_trash: "Couldn't look in Trash",
  restore_page: "Couldn't restore a page",
  get_database: "Couldn't read a database",
  create_database: "Couldn't create a database",
  update_database: "Couldn't change a database",
  add_database_property: "Couldn't add a column",
  duplicate_database_property: "Couldn't duplicate a column",
  update_database_property: "Couldn't change a column",
  delete_database_property: "Couldn't delete a column",
  create_database_view: "Couldn't add a view",
  update_database_view: "Couldn't change a view",
  delete_database_view: "Couldn't delete a view",
  create_linked_database_view: "Couldn't show the database there",
  create_database_template: "Couldn't add a template",
  update_database_template: "Couldn't change a template",
  delete_database_template: "Couldn't remove a template",
  query_database: "Couldn't query the database",
  add_database_rows: "Couldn't add rows",
  update_database_row: "Couldn't update a row",
  update_database_rows: "Couldn't update the rows",
  list_comments: "Couldn't read the comments",
  add_comment: "Couldn't comment",
  update_comment: "Couldn't update a comment",
  suggest_edits: "Couldn't suggest edits",
  resolve_suggestion: "Couldn't settle a suggestion",
  list_skills: "Couldn't list skills",
  get_skill: "Couldn't use a skill",
  save_skill: "Couldn't save a skill",
  list_automations: "Couldn't look at the automations",
  save_automation: "Couldn't save an automation",
  list_routines: "Couldn't look at your routines",
  save_routine: "Couldn't save a routine",
  search_memory: "Couldn't look through memory",
  save_memory: "Couldn't save a memory",
  forget_memory: "Couldn't forget a memory",
  list_my_changes: "Couldn't look back at earlier changes",
  undo_my_changes: "Couldn't undo earlier changes",
};
