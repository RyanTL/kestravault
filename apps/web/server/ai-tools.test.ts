import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createUser, type User } from "./auth.ts";
import { generate } from "./ai.ts";
import {
  ASSISTANT_TOOLS,
  WITHHELD_TOOLS,
  BUILTIN_TOOLS,
  SERVER_NAME,
  runAssistantTool,
  workspaceToolOptions,
  type ToolActivity,
  type WorkspaceTools,
} from "./ai-tools.ts";
import { saveFile } from "./files.ts";
import { handleMcp, type LiveEvent, type McpContext } from "./mcp.ts";
import { FRAGMENT, clearPendingImport, createPage, docToMarkdown, getPage, pageText } from "./pages.ts";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const owner = createUser({ email: `ao${stamp}@t.local`, name: "Owner", password: "password1", role: "owner" });
const member = createUser({ email: `am${stamp}@t.local`, name: "Member", password: "password1", role: "member" });

// Stand-ins for the live collaboration documents and the SSE nudges.
const docs = new Map<string, Y.Doc>();
const events: LiveEvent[] = [];
const edits: { pageId: string; userId: string }[] = [];
const ctx = (user: User): McpContext => ({
  user,
  origin: "https://kv.test",
  broadcast: (e) => events.push(e),
  editDoc: async (pageId, editor, edit) => {
    edits.push({ pageId, userId: editor.id });
    const doc = docs.get(pageId) ?? new Y.Doc();
    docs.set(pageId, doc);
    edit(doc.getXmlFragment(FRAGMENT));
  },
});

type CallResult = { content: { type: string; text?: string; data?: string; mimeType?: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
type Handler = (req: { method: string; params: Record<string, unknown> }, extra: unknown) => Promise<unknown>;

/**
 * The assistant's in-process MCP server, driven the way the Agent SDK drives
 * it: the same `tools/list` and `tools/call` handlers, Zod validation included.
 */
function assistant(user: User) {
  const activity: ToolActivity[] = [];
  const tools: WorkspaceTools = { ctx: ctx(user), onTool: (a) => activity.push(a) };
  const options = workspaceToolOptions(tools);
  const server = options.mcpServers![SERVER_NAME] as unknown as {
    type: string;
    instance: { server: { _requestHandlers: Map<string, Handler> } };
  };
  const handler = (method: string) => server.instance.server._requestHandlers.get(method)!;
  return {
    options,
    server,
    activity,
    list: async () => ((await handler("tools/list")({ method: "tools/list", params: {} }, {})) as { tools: { name: string }[] }).tools,
    call: async (name: string, args: Record<string, unknown>) =>
      (await handler("tools/call")({ method: "tools/call", params: { name, arguments: args } }, {})) as CallResult,
  };
}

let nextId = 1;
async function viaMcp(name: string, args: Record<string, unknown>, user: User) {
  const reply = (await handleMcp(
    { jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } },
    ctx(user),
  )) as { result: CallResult };
  return reply.result;
}

describe("tool access", () => {
  it("offers only the workspace tools, never a built-in file, shell or web tool", async () => {
    const { options, server, list } = assistant(owner);
    expect(options.tools).toEqual([]); // the base set of built-in tools is empty
    expect(options.allowedTools).toEqual(ASSISTANT_TOOLS);
    expect(options.allowedTools!.every((t) => t.startsWith(`mcp__${SERVER_NAME}__`))).toBe(true);
    for (const builtin of ["Bash", "Read", "Write", "Edit", "WebFetch", "WebSearch", "Glob", "Grep", "Task", "NotebookEdit"]) {
      expect(options.disallowedTools).toContain(builtin);
      expect(options.allowedTools).not.toContain(builtin);
    }
    expect(BUILTIN_TOOLS.some((t) => options.allowedTools!.includes(t))).toBe(false);
    expect(options.permissionMode).toBe("dontAsk"); // anything else is denied, never prompted
    expect(options.strictMcpConfig).toBe(true);
    expect(Object.keys(options.mcpServers!)).toEqual([SERVER_NAME]);
    expect(server.type).toBe("sdk"); // in-process, no subprocess or network transport
    expect(options.maxTurns).toBeGreaterThan(2);
    expect(options.maxTurns).toBeLessThanOrEqual(20);

    const mcp = (await handleMcp({ jsonrpc: "2.0", id: 0, method: "tools/list" }, ctx(owner))) as {
      result: { tools: { name: string; description: string }[] };
    };
    // The /mcp tools minus the withheld ones (trash_page).
    const names = (await list()).map((t) => t.name);
    // …plus the chat's own two, which outside agents don't get.
    const own = ["list_my_changes", "undo_my_changes"];
    expect(names).toEqual([...mcp.result.tools.map((t) => t.name).filter((n) => !WITHHELD_TOOLS.has(n)), ...own]);
    for (const n of own) expect(mcp.result.tools.map((t) => t.name)).not.toContain(n);
    expect(mcp.result.tools.map((t) => t.name)).toContain("trash_page");
    expect(names).not.toContain("trash_page");
    expect(options.allowedTools).not.toContain(`mcp__${SERVER_NAME}__trash_page`);
    expect(ASSISTANT_TOOLS).toEqual(names.map((n) => `mcp__${SERVER_NAME}__${n}`));
  });

  it("can't read, find or edit a page the user can't access", async () => {
    const secret = createPage({ userId: owner.id, title: `Payroll ${stamp}`, private: true, markdown: "salaries" });
    const ai = assistant(member);

    const read = await ai.call("get_page", { page_id: secret.id });
    expect(read.isError).toBe(true);
    expect(read.content[0]!.text).toMatch(/not found/);
    expect(read.content[0]!.text).not.toContain("Payroll");

    const found = await ai.call("search_pages", { query: `Payroll ${stamp}` });
    expect(found.structuredContent).toEqual({ results: [] });

    for (const [name, args] of [
      ["append_to_page", { page_id: secret.id, markdown: "hacked" }],
      ["replace_page_content", { page_id: secret.id, markdown: "hacked" }],
      ["update_page", { page_id: secret.id, title: "hacked" }],
      ["add_comment", { page_id: secret.id, body: "hacked" }],
      ["create_page", { title: "x", parent_id: secret.id }],
    ] as const) {
      expect((await ai.call(name, args)).isError, name).toBe(true);
    }
    expect(pageText(secret.id)).toBe("salaries");
    expect(edits.some((e) => e.pageId === secret.id)).toBe(false);

    // The failed steps shown in the chat don't leak the title either.
    expect(ai.activity.filter((a) => !a.ok).every((a) => !a.label.includes("Payroll"))).toBe(true);
    expect(ai.activity.find((a) => a.tool === "get_page")).toMatchObject({ ok: false });
    expect(ai.activity.find((a) => a.tool === "get_page")?.pageId).toBeUndefined();

    // The owner, whose page it is, can.
    const mine = await assistant(owner).call("get_page", { page_id: secret.id });
    expect(mine.isError).toBeFalsy();
    expect(mine.structuredContent).toMatchObject({ title: `Payroll ${stamp}`, markdown: "salaries" });
  });

  it("can't trash a page, even when asked for the tool by name", async () => {
    const page = createPage({ userId: owner.id, title: `Keep ${stamp}`, markdown: "keep me" });
    const ai = assistant(owner);
    const res = await ai.call("trash_page", { page_id: page.id }).catch((err: Error) => ({ isError: true, err }));
    expect(res.isError).toBe(true);
    await expect(runAssistantTool("trash_page", { page_id: page.id }, { ctx: ctx(owner), onTool: () => {} })).rejects.toThrow();
    expect(getPage(page.id)?.deleted_at ?? null).toBeNull();
  });

  it("rejects arguments that don't match the tool's schema", async () => {
    const res = await assistant(owner).call("get_page", { page_id: 42 });
    expect(res.isError).toBe(true);
  });
});

describe("shared with MCP", () => {
  it("returns the same results as the /mcp endpoint", async () => {
    const page = createPage({ userId: owner.id, title: `Roadmap ${stamp}`, markdown: "## Q1\n- ship" });
    for (const [name, args] of [
      ["get_page", { page_id: page.id }],
      ["search_pages", { query: `Roadmap ${stamp}` }],
      ["list_pages", { parent_id: page.id }],
      ["get_page", { page_id: "missing" }],
    ] as const) {
      expect(await assistant(owner).call(name, args), name).toEqual(await viaMcp(name, args, owner));
    }
  });

  it("edits pages through the live document as the person chatting", async () => {
    const page = createPage({ userId: owner.id, title: `Notes ${stamp}`, markdown: "start" });
    clearPendingImport(page.id, owner.id); // opened once, so writes go to the live doc
    const ai = assistant(member); // a shared page: members can edit it
    const res = await ai.call("append_to_page", { page_id: page.id, markdown: "**Summary**" });
    expect(res.isError).toBeFalsy();
    expect(edits.at(-1)).toEqual({ pageId: page.id, userId: member.id });
    expect(docToMarkdown(docs.get(page.id)!)).toBe("**Summary**");
    expect(events).toContainEqual({ type: "pages" });
    expect(ai.activity.at(-1)).toEqual({ tool: "append_to_page", label: `Edited Notes ${stamp}`, ok: true, pageId: page.id });
  });

  it("hands Claude a page's image as an image block", async () => {
    const page = createPage({ userId: owner.id, title: `Whiteboard ${stamp}` });
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const file = saveFile({ id: randomUUID(), pageId: page.id, userId: owner.id, name: "board.png", data: png });
    const ai = assistant(member); // a shared page: members can open it
    const res = await ai.call("view_image", { file: file.url });
    expect(res.isError).toBeFalsy();
    expect(res.content[1]).toEqual({ type: "image", data: png.toString("base64"), mimeType: "image/png" });
    expect(res).toEqual(await viaMcp("view_image", { file: file.url }, member));
    expect(ai.activity.at(-1)).toEqual({ tool: "view_image", label: `Looked at board.png in Whiteboard ${stamp}`, ok: true, pageId: page.id });
  });

  it("describes what it did for the chat", async () => {
    const ai = assistant(owner);
    await ai.call("search_pages", { query: "anything" });
    const created = await ai.call("create_database", { title: `Leads ${stamp}`, properties: [{ name: "Email", type: "text" }] });
    const dbId = (created.structuredContent as { database: { id: string } }).database.id;
    await ai.call("add_database_rows", { database_id: dbId, rows: [{ title: "Jane", values: { Email: "j@x.test" } }] });
    expect(ai.activity.map((a) => a.label)).toEqual([
      "Searched pages for “anything”",
      `Created database Leads ${stamp}`,
      `Added 1 row to Leads ${stamp}`,
    ]);
  });
});

describe("generate", () => {
  it("reports tool activity from the chat (mock provider)", async () => {
    const prev = process.env.KV_AI_MOCK;
    process.env.KV_AI_MOCK = "1";
    try {
      const activity: ToolActivity[] = [];
      const out = await generate({
        system: "",
        messages: [{ role: "user", content: "roadmap" }],
        signal: new AbortController().signal,
        onDelta: () => {},
        workspace: { ctx: ctx(owner), onTool: (a) => activity.push(a) },
      });
      expect(out).toContain("Kestra AI");
      expect(activity).toEqual([{ tool: "search_pages", label: "Searched pages for “roadmap”", ok: true }]);
    } finally {
      if (prev === undefined) delete process.env.KV_AI_MOCK;
      else process.env.KV_AI_MOCK = prev;
    }
  });
});
