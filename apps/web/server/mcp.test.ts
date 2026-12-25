import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createApiToken, createUser, deleteApiToken, listApiTokens, userForApiToken, type User } from "./auth.ts";
import { handleMcp, type LiveEvent, type McpContext } from "./mcp.ts";
import { saveFile } from "./files.ts";
import { db } from "./db.ts";
import {
  FRAGMENT,
  archivePage,
  clearPendingImport,
  createPage,
  docName,
  docToMarkdown,
  getPage,
  pageText,
  storeDoc,
  updatePage,
} from "./pages.ts";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const owner = createUser({ email: `mo${stamp}@t.local`, name: "Owner", password: "password1", role: "owner" });
const member = createUser({ email: `mm${stamp}@t.local`, name: "Member Two", password: "password1", role: "member" });

// A stand-in for the live collaboration documents.
const docs = new Map<string, Y.Doc>();
const events: LiveEvent[] = [];
const ctx = (user: User = owner): McpContext => ({
  user,
  origin: "https://kv.test",
  broadcast: (e) => events.push(e),
  editDoc: async (pageId, _user, edit) => {
    const doc = docs.get(pageId) ?? new Y.Doc();
    docs.set(pageId, doc);
    edit(doc.getXmlFragment(FRAGMENT));
  },
});

let nextId = 1;
async function rpc(method: string, params: Record<string, unknown> = {}, user?: User) {
  const reply = (await handleMcp({ jsonrpc: "2.0", id: nextId++, method, params }, ctx(user))) as {
    result?: Record<string, unknown>;
    error?: { message: string };
  };
  return reply;
}

async function call(name: string, args: Record<string, unknown>, user?: User) {
  const { result } = await rpc("tools/call", { name, arguments: args }, user);
  const r = result as { content: { text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
  if (r.isError) throw new Error(r.content[0]!.text);
  return r.structuredContent as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

describe("personal access tokens", () => {
  it("authenticate as their owner until revoked", () => {
    const { token, apiToken } = createApiToken(owner.id, "  Claude  ");
    expect(token).toMatch(/^kv_pat_/);
    expect(apiToken.name).toBe("Claude");
    expect(userForApiToken(token)?.id).toBe(owner.id);
    expect(listApiTokens(owner.id)[0]?.lastUsedAt).toBeTypeOf("number");
    expect(userForApiToken(token + "x")).toBeUndefined();
    expect(userForApiToken("kv_session_lookalike")).toBeUndefined();
    expect(deleteApiToken(member.id, apiToken.id)).toBe(false); // not theirs
    expect(deleteApiToken(owner.id, apiToken.id)).toBe(true);
    expect(userForApiToken(token)).toBeUndefined();
  });
});

describe("protocol", () => {
  it("negotiates a version and lists tools", async () => {
    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t" } });
    expect(init.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
    const unknown = await rpc("initialize", { protocolVersion: "1999-01-01" });
    expect(unknown.result?.protocolVersion).toBe("2025-11-25");

    const { result } = await rpc("tools/list");
    const tools = result!.tools as { name: string; inputSchema: { type: string } }[];
    expect(tools.map((t) => t.name)).toContain("add_database_rows");
    expect(tools.every((t) => t.inputSchema.type === "object")).toBe(true);
  });

  it("answers notifications with nothing and unknown methods with an error", async () => {
    expect(await handleMcp({ jsonrpc: "2.0", method: "notifications/initialized" }, ctx())).toBeNull();
    expect((await rpc("resources/list")).error?.message).toMatch(/not found/);
    const batch = await handleMcp(
      [
        { jsonrpc: "2.0", id: "a", method: "ping" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
      ],
      ctx(),
    );
    expect(batch).toEqual([{ jsonrpc: "2.0", id: "a", result: {} }]);
  });

  it("reports tool failures as results the model can read", async () => {
    const { result } = await rpc("tools/call", { name: "get_page", arguments: { page_id: "nope" } });
    expect(result).toMatchObject({ isError: true });
  });
});

describe("pages", () => {
  it("creates, finds, reads and appends", async () => {
    const { page } = await call("create_page", { title: `Meeting ${stamp}`, markdown: "## Notes\n- one", icon: "📝" });
    expect(page.url).toBe(`https://kv.test/p/${page.id}`);
    expect(events).toContainEqual({ type: "pages" });

    const { results } = await call("search_pages", { query: `Meeting ${stamp}` });
    expect(results[0].id).toBe(page.id);

    // Never opened yet: the Markdown joins the pending import.
    await call("append_to_page", { page_id: page.id, markdown: "- two" });
    expect((await call("get_page", { page_id: page.id })).markdown).toBe("## Notes\n- one\n\n- two");

    // Once an editor has imported it, writes go to the live document.
    clearPendingImport(page.id, owner.id);
    await call("append_to_page", { page_id: page.id, markdown: "**three**" });
    expect(docToMarkdown(docs.get(page.id)!)).toBe("**three**");
  });

  it("keeps a line break and a blank line when the page is rewritten", async () => {
    const { page } = await call("create_page", { title: `Lines ${stamp}` });
    clearPendingImport(page.id, owner.id);
    await call("replace_page_content", {
      page_id: page.id,
      markdown: "A sentence\nLong-term: keep going\n\n**Now:** math\n\n## Later",
    });
    // The live document is what get_page exports once the page has been opened.
    expect(docToMarkdown(docs.get(page.id)!)).toBe("A sentence\\\nLong-term: keep going\n\n**Now:** math\n\n## Later");
    await call("append_to_page", { page_id: page.id, markdown: "One more\nline" });
    expect(docToMarkdown(docs.get(page.id)!)).toBe(
      "A sentence\\\nLong-term: keep going\n\n**Now:** math\n\n## Later\n\nOne more\\\nline",
    );
  });

  it("keeps private pages private", async () => {
    const secret = createPage({ userId: owner.id, title: `Secret ${stamp}`, private: true });
    await expect(call("get_page", { page_id: secret.id }, member)).rejects.toThrow(/not found/);
    expect((await call("search_pages", { query: `Secret ${stamp}` }, member)).results).toEqual([]);
    await expect(call("create_page", { title: "x", parent_id: secret.id }, member)).rejects.toThrow(/not found/);
  });

  it("renames, moves and trashes", async () => {
    const { page: parent } = await call("create_page", { title: "Parent" });
    const { page: child } = await call("create_page", { title: "Child" });
    const { page } = await call("update_page", { page_id: child.id, title: "Renamed", parent_id: parent.id });
    expect(page).toMatchObject({ title: "Renamed", parentId: parent.id });
    expect((await call("list_pages", { parent_id: parent.id })).pages.map((p: { id: string }) => p.id)).toEqual([child.id]);
    await call("trash_page", { page_id: parent.id });
    expect(getPage(child.id)?.deleted_at).not.toBeNull();
    await expect(call("get_page", { page_id: child.id })).rejects.toThrow(/not found/);
  });
});

describe("tables and inline databases", () => {
  const body = (pageId: string) => docToMarkdown(docs.get(pageId)!);

  it("turns a database copied as a Markdown table back into a database", async () => {
    const { page, databaseHint } = await call("create_page", {
      title: `Video pipeline ${stamp}`,
      markdown: [
        "Imported table.",
        "",
        "## Pipeline (3 videos)",
        "",
        "| # | Video | Status | Format | Publish date | YouTube URL |",
        "| --- | --- | --- | --- | --- | --- |",
        "| 1 | Vid 01 new releases | Next | Long-form | | |",
        "| 2 | ESP32 | Idea | Long-form | 2027-09-20 | |",
        "| 3 | Arch Linux | Idea | Long-form | | |",
        "",
        "After the table.",
      ].join("\n"),
    });
    // The write itself points at the fix, for agents whose client skips the server's instructions.
    expect(databaseHint).toMatch(/table 1 \(Status: status, Format: select, Publish date: date\)/);
    expect(databaseHint).toMatch(/convert_table_to_database/);
    await expect(call("convert_table_to_database", { page_id: page.id, table: 2 })).rejects.toThrow(/table must be 1 to 1/);
    const made = await call("convert_table_to_database", { page_id: page.id });
    expect(made).toMatchObject({ database: { title: "Pipeline", isDatabase: true, parentId: page.id }, titleProperty: "Video", rowCount: 3 });
    expect(made.properties).toEqual([
      { name: "Status", type: "status" },
      { name: "Format", type: "select" },
      { name: "Publish date", type: "date" },
      { name: "YouTube URL", type: "url" },
    ]);
    // The heading became the database's title; the table is gone, the text around it stays.
    expect(body(page.id)).toBe(`Imported table.\n\n[Database: Pipeline](/p/${made.database.id})\n\nAfter the table.`);

    const read = await call("get_database", { database_id: made.database.id });
    expect(read.rows.map((r: { title: string }) => r.title)).toEqual(["Vid 01 new releases", "ESP32", "Arch Linux"]);
    expect(read.rows[1].values).toMatchObject({ Status: "Idea", Format: "Long-form", "Publish date": "2027-09-20" });
    await expect(call("convert_table_to_database", { page_id: page.id })).rejects.toThrow(/has no table/);
  });

  it("keeps a column of links as their addresses", async () => {
    const { page } = await call("create_page", {
      title: `Links ${stamp}`,
      markdown: [
        "| Video | Status | Reference |",
        "| --- | --- | --- |",
        "| ESP32 | Idea | [open](https://example.com/esp32-1) |",
        "| Arch | Idea | [open](https://example.com/arch-2) |",
        "| Claude | Next | [open](https://example.com/claude-3) |",
      ].join("\n"),
    });
    const made = await call("convert_table_to_database", { page_id: page.id });
    expect(made.properties).toContainEqual({ name: "Reference", type: "url" });
    const read = await call("get_database", { database_id: made.database.id });
    expect(read.rows.map((r: { values: Record<string, unknown> }) => r.values.Reference)).toContain("https://example.com/arch-2");
  });

  it("flags only tables that look like databases, numbered on the whole page", async () => {
    const plain = ["| Key | Meaning |", "| --- | --- |", "| ⌘K | Search |", "| ⌘N | New page |", "| ⌘P | Open |"].join("\n");
    const { page, databaseHint } = await call("create_page", { title: `Shortcuts ${stamp}`, markdown: plain });
    expect(databaseHint).toBeUndefined();
    const tasks = ["| Task | Status |", "| --- | --- |", "| Write | Done |", "| Edit | Doing |", "| Ship | Doing |"].join("\n");
    const appended = await call("append_to_page", { page_id: page.id, markdown: `More:\n\n${tasks}` });
    expect(appended.databaseHint).toMatch(/table 2 \(Status: status\)/);
  });

  it("puts a database made inside a page in that page's body", async () => {
    const { page } = await call("create_page", { title: `Host ${stamp}`, markdown: "Intro" });
    const { database, inline } = await call("create_database", { title: "Reading list", parent_id: page.id });
    expect(inline).toBe(true);
    expect(body(page.id)).toBe(`Intro\n\n[Database: Reading list](/p/${database.id})`);
    const full = await call("create_database", { title: "Archive", parent_id: page.id, inline: false });
    expect(full.inline).toBeUndefined();
    expect(body(page.id)).not.toContain("Archive");
  });
});

describe("databases", () => {
  it("saves leads by property and option names", async () => {
    const { database, properties } = await call("create_database", {
      title: `Leads ${stamp}`,
      icon: "🎯",
      properties: [
        { name: "Email", type: "text" },
        { name: "Status", type: "select", options: ["New", "Contacted"] },
        { name: "Tags", type: "multi_select" },
        { name: "Value", type: "number" },
        { name: "Owner", type: "person" },
        { name: "Follow up", type: "date" },
        { name: "Hot", type: "checkbox" },
      ],
    });
    expect(properties.map((p: { name: string }) => p.name)).toEqual([
      "Tags",
      "Email",
      "Status",
      "Value",
      "Owner",
      "Follow up",
      "Hot",
    ]);

    const added = await call("add_database_rows", {
      database_id: database.id,
      rows: [
        {
          title: "Acme",
          values: {
            email: "jane@acme.com",
            Status: "contacted",
            Tags: "SaaS, Warm",
            Value: "$5,000",
            Owner: ["Member Two"],
            "Follow up": "2026-11-01",
            Hot: "yes",
          },
          markdown: "Met at the conference.",
        },
        { title: "Globex", values: { Status: "Qualified" } },
      ],
    });
    expect(added.added).toBe(2);

    const read = await call("get_database", { database_id: database.id });
    expect(read.rowCount).toBe(2);
    expect(read.rows[0]).toMatchObject({
      title: "Acme",
      values: {
        Email: "jane@acme.com",
        Status: "Contacted",
        Tags: ["SaaS", "Warm"],
        Value: 5000,
        Owner: ["Member Two"],
        "Follow up": "2026-11-01",
        Hot: true,
      },
    });
    // A new option name became a choice.
    expect(read.properties.find((p: { name: string }) => p.name === "Status").options).toEqual(["New", "Contacted", "Qualified"]);
    expect(pageText(added.rows[0].id)).toContain("Met at the conference.");

    const updated = await call("update_database_row", { row_id: added.rows[1].id, values: { Status: null, Hot: true } });
    expect(updated.values).toEqual({ Hot: true });
    expect(events).toContainEqual({ type: "database", pageId: database.id });
  });

  it("rejects a whole batch when one row is wrong", async () => {
    const { database } = await call("create_database", { title: "Strict", properties: [{ name: "Score", type: "number" }] });
    await expect(
      call("add_database_rows", { database_id: database.id, rows: [{ title: "ok" }, { title: "bad", values: { Nope: 1 } }] }),
    ).rejects.toThrow(/row 2: no property "Nope"/);
    expect((await call("get_database", { database_id: database.id })).rowCount).toBe(0);
  });
});


describe("database types, views and queries", () => {
  async function tasks() {
    const { database } = await call("create_database", {
      title: "Tasks",
      properties: [
        { name: "Status", type: "status" },
        { name: "Area", type: "select", options: [{ name: "Web", color: "purple" }, "Mobile"] },
        { name: "Due", type: "date" },
        { name: "Link", type: "url" },
        { name: "Created", type: "created_time" },
      ],
    });
    await call("add_database_rows", {
      database_id: database.id,
      rows: [
        { title: "Ship app", values: { Status: "In progress", Area: "Mobile", Due: "2026-11-02", Link: "https://example.com" } },
        { title: "Write post", values: { Status: "Not started", Area: "Web", Due: "2026-11-10" } },
        { title: "Old thing", values: { Status: "Done", Area: "Web", Due: "2026-10-01" } },
        { title: "No date", values: { Status: "Done" } },
      ],
    });
    return database.id as string;
  }

  it("makes a status with grouped default options and read-only created times", async () => {
    const id = await tasks();
    const read = await call("get_database", { database_id: id });
    const status = read.properties.find((p: { name: string }) => p.name === "Status");
    expect(status.groups).toEqual({ todo: ["Not started"], in_progress: ["In progress"], complete: ["Done"] });
    expect(read.properties.find((p: { name: string }) => p.name === "Created").readOnly).toBe(true);
    expect(read.rows[0].values.Created).toMatch(/^\d{4}-\d\d-\d\dT/);
    await expect(call("update_database_row", { row_id: read.rows[0].id, values: { Created: "2020-01-01" } })).rejects.toThrow(
      /filled in automatically/,
    );
  });

  it("queries by option name, date and sort, with the same logic as a view", async () => {
    const id = await tasks();
    const open = await call("query_database", {
      database_id: id,
      filters: [
        { property: "Status", op: "is_not", value: "Done" },
        { property: "Due", op: "on_or_after", value: "2026-11-01" },
      ],
      sorts: [{ property: "Due", direction: "desc" }],
    });
    expect(open.matched).toBe(2);
    expect(open.rows.map((r: { title: string }) => r.title)).toEqual(["Write post", "Ship app"]);

    const web = await call("query_database", { database_id: id, filters: [{ property: "Area", op: "is", value: "web" }] });
    expect(web.rows.map((r: { title: string }) => r.title)).toEqual(["Write post", "Old thing"]);
    const undated = await call("query_database", { database_id: id, filters: [{ property: "Due", op: "is_empty" }] });
    expect(undated.rows.map((r: { title: string }) => r.title)).toEqual(["No date"]);
    expect((await call("query_database", { database_id: id, limit: 1 })).rows).toHaveLength(1);
  });

  it("matches any of several options, and any filter with filter_match", async () => {
    const id = await tasks();
    const titles = (r: Record<string, unknown>) => (r.rows as { title: string }[]).map((x) => x.title);
    const either = await call("query_database", { database_id: id, filters: [{ property: "Status", op: "is", value: ["In progress", "Not started"] }] });
    expect(titles(either)).toEqual(["Ship app", "Write post"]);
    const any = await call("query_database", {
      database_id: id,
      filter_match: "any",
      filters: [
        { property: "Area", op: "is", value: "Mobile" },
        { property: "Due", op: "before", value: "2026-10-15" },
      ],
    });
    expect(titles(any)).toEqual(["Ship app", "Old thing"]);
    const starts = await call("query_database", { database_id: id, filters: [{ property: "Name", op: "starts_with", value: "wr" }] });
    expect(titles(starts)).toEqual(["Write post"]);
    await call("create_database_view", {
      database_id: id,
      name: "Either",
      type: "table",
      filter_match: "any",
      filters: [{ property: "Status", op: "is", value: ["Done"] }],
    });
    const view = (await call("get_database", { database_id: id })).views.find((v: { name: string }) => v.name === "Either");
    expect(view.filterMatch).toBe("any");
    expect(view.filters[0].value).toEqual(["Done"]);
  });

  it("explains a filter that doesn't fit", async () => {
    const id = await tasks();
    await expect(call("query_database", { database_id: id, filters: [{ property: "Due", op: "contains", value: "x" }] })).rejects.toThrow(
      /doesn't apply to date property "Due". Use one of: is, before/,
    );
    await expect(call("query_database", { database_id: id, filters: [{ property: "Area", op: "is", value: "Mars" }] })).rejects.toThrow(
      /no option "Mars" on "Area". Options: Web, Mobile/,
    );
  });

  it("creates views with filters by name and runs them through query_database", async () => {
    const id = await tasks();
    const board = await call("create_database_view", { database_id: id, name: "By status", type: "board", group_by: "Status" });
    expect(board.view).toMatchObject({ name: "By status", type: "board", groupBy: "Status" });
    const cal = await call("create_database_view", { database_id: id, type: "calendar", date_property: "Due" });
    expect(cal.view).toMatchObject({ name: "Calendar", type: "calendar", dateProperty: "Due" });
    const open = await call("create_database_view", {
      database_id: id,
      name: "Open",
      type: "table",
      filters: [{ property: "Status", op: "is_not", value: "Done" }],
      sorts: [{ property: "Name", direction: "asc" }],
      hidden_properties: ["Link"],
    });
    expect(open.view.filters).toEqual([{ property: "Status", op: "is_not", value: "Done" }]);
    expect(open.view.hiddenProperties).toEqual(["Link"]);

    const viaView = await call("query_database", { database_id: id, view: "open" });
    expect(viaView.rows.map((r: { title: string }) => r.title)).toEqual(["Ship app", "Write post"]);

    const read = await call("get_database", { database_id: id });
    expect(read.views.map((v: { name: string }) => v.name)).toEqual(["Table", "By status", "Calendar", "Open"]);

    const changed = await call("update_database_view", { database_id: id, view: "Open", name: "Active", filters: [] });
    expect(changed.view).toMatchObject({ name: "Active", filters: [] });
    await expect(call("delete_database_view", { database_id: id, view: "Active" })).resolves.toMatchObject({ deleted: "Active" });
  });

  it("nests and / or groups in an advanced filter, sums a board's columns and wraps table columns", async () => {
    const id = await tasks();
    const titles = (r: Record<string, any>) => (r.rows as { title: string }[]).map((x) => x.title).sort(); // eslint-disable-line @typescript-eslint/no-explicit-any
    const all = titles(await call("query_database", { database_id: id }));
    const done = titles(await call("query_database", { database_id: id, filters: [{ property: "Status", op: "is", value: "Done" }] }));
    const either = {
      match: "any",
      filters: [
        { property: "Status", op: "is", value: "Done" },
        { match: "all", filters: [{ property: "Status", op: "is_not", value: "Done" }, { property: "Name", op: "contains", value: "ship" }] },
      ],
    };
    const made = await call("create_database_view", { database_id: id, name: "Mixed", type: "table", advanced_filter: either, wrap: { Name: true } });
    expect(made.view).toMatchObject({ advancedFilter: either, wrap: { Name: true } });
    const mixed = titles(await call("query_database", { database_id: id, view: "Mixed" }));
    expect(mixed).toEqual([...done, "Ship app"].sort());
    expect(mixed.length).toBeLessThan(all.length);
    // Filters given in the query replace the view's.
    expect(titles(await call("query_database", { database_id: id, view: "Mixed", filters: [] }))).toEqual(all);
    const deep = { match: "all", filters: [{ match: "all", filters: [{ match: "all", filters: [{ match: "all", filters: [] }] }] }] };
    await expect(call("query_database", { database_id: id, advanced_filter: deep })).rejects.toThrow(/at most 3 deep/);

    const board = await call("create_database_view", { database_id: id, name: "B", type: "board", group_by: "Status", column_calculation: { property: "Name", calculation: "not_empty" } });
    expect(board.view.columnCalculation).toEqual({ property: "Name", calculation: "not_empty" });
    const read = await call("query_database", { database_id: id, view: "B" });
    for (const g of read.groups) expect(g.calculations).toEqual({ Name: { not_empty: g.count } });
    await expect(call("update_database_view", { database_id: id, view: "B", column_calculation: { property: "Name", calculation: "sum" } })).rejects.toThrow(/doesn't apply/);
    await expect(call("update_database_view", { database_id: id, view: "B", wrap: { Name: true } })).rejects.toThrow(/table views/);
  });

  it("makes a chart, and reports the numbers it draws", async () => {
    const id = await tasks();
    const made = await call("create_database_view", { database_id: id, type: "chart", group_by: "Due", chart: { kind: "line", split_by: "Status", smooth: true } });
    expect(made.view).toMatchObject({ name: "Chart", type: "chart", groupBy: "Due", groupSettings: { date_by: "month" }, chart: { kind: "line", y: null, split_by: "Status", smooth: true, legend: true } });
    const read = await call("query_database", { database_id: id, view: "Chart" });
    expect(read.chart).toMatchObject({ kind: "line", measures: "count of rows", total: 4 });
    expect(read.chart.groups.map((g: { name: string; value: number }) => [g.name, g.value])).toEqual([["October 2026", 1], ["November 2026", 2], ["No Due", 1]]);
    for (const g of read.chart.groups) expect(Object.values(g.series as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(g.value);
    // Settings merge; what a chart can't do is refused by name.
    const changed = await call("update_database_view", { database_id: id, view: "Chart", chart: { kind: "donut", y: { property: "Name", calculation: "percent_empty" } } });
    expect(changed.view.chart).toMatchObject({ kind: "donut", y: { property: "Name", calculation: "percent_empty" }, smooth: true });
    await expect(call("update_database_view", { database_id: id, view: "Chart", chart: { y: { property: "Due", calculation: "latest_date" } } })).rejects.toThrow(/can't measure/);
    await expect(call("update_database_view", { database_id: id, view: "Chart", chart: { type: "pie" } })).rejects.toThrow(/unknown chart settings: type/);
    await expect(call("update_database_view", { database_id: id, view: "Chart", group_by: null })).rejects.toThrow(/always groups/);
    // Without group_by it picks the status.
    expect((await call("create_database_view", { database_id: id, name: "C2", type: "chart" })).view.groupBy).toBe("Status");
  });

  it("describes and formats properties, and edits many rows at once", async () => {
    const id = await tasks();
    const { property } = await call("add_database_property", { database_id: id, name: "Points", type: "number", description: "1 to 8", number_format: "percent" });
    expect(property).toMatchObject({ description: "1 to 8", number_format: "percent" });
    const cost = await call("add_database_property", { database_id: id, name: "Cost", type: "formula", formula: { expression: 'prop("Points") * 100' }, number_format: "dollar" });
    expect(cost.property.number_format).toBe("dollar");
    const euro = await call("update_database_property", { database_id: id, property: "Cost", number_format: "euro", description: "What it takes" });
    expect(euro.property).toMatchObject({ number_format: "euro", description: "What it takes", formula: { expression: 'prop("Points") * 100' } });
    await expect(call("update_database_property", { database_id: id, property: "Due", number_format: "euro" })).rejects.toThrow(/applies to numbers, formulas and rollups/);

    const rows = (await call("query_database", { database_id: id })).rows as { id: string }[];
    const done = await call("update_database_rows", { database_id: id, row_ids: rows.map((r) => r.id), values: { Status: "Done", Points: 2 } });
    expect(done.updated).toBe(rows.length);
    for (const r of (await call("query_database", { database_id: id })).rows) expect(r.values).toMatchObject({ Status: "Done", Points: 2 });
    await expect(call("update_database_rows", { database_id: id, row_ids: [id], values: { Points: 3 } })).rejects.toThrow(/isn't a row of this database/);
    await expect(call("update_database_rows", { database_id: id, row_ids: [rows[0]!.id], values: {} })).rejects.toThrow(/empty/);
  });

  it("freezes and duplicates columns, and splits a board into sub-groups", async () => {
    const id = await tasks();
    const copy = await call("duplicate_database_property", { database_id: id, property: "Due", name: "Old due" });
    expect(copy.property).toMatchObject({ name: "Old due", type: "date" });
    for (const r of (await call("query_database", { database_id: id })).rows) expect(r.values["Old due"]).toEqual(r.values.Due);
    const table = await call("create_database_view", { database_id: id, name: "T", type: "table", freeze_up_to: "Due" });
    expect(table.view.freezeUpTo).toBe("Due");
    expect((await call("update_database_view", { database_id: id, view: "T", freeze_up_to: null })).view.freezeUpTo).toBeUndefined();

    const board = await call("create_database_view", { database_id: id, name: "S", type: "board", group_by: "Status", sub_group_by: "Due", sub_group_settings: { date_by: "month" } });
    expect(board.view).toMatchObject({ groupBy: "Status", subGroupBy: "Due", subGroupSettings: { date_by: "month" } });
    const read = await call("query_database", { database_id: id, view: "S" });
    expect(read.subGroups.map((g: { name: string; count: number }) => [g.name, g.count])).toEqual([["No Due", 1], ["October 2026", 1], ["November 2026", 2]]);
    for (const g of read.subGroups) expect(Object.values(g.columns as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(g.count);
    await expect(call("update_database_view", { database_id: id, view: "S", sub_group_by: "Status" })).rejects.toThrow(/already "Status"/);
  });

  it("turns on sub-items and reads rows under their parents", async () => {
    const id = await tasks();
    const on = await call("update_database", { database_id: id, sub_items: true });
    expect(on.subItems).toEqual({ parent: "Parent item", children: "Sub-item" });
    await call("add_database_rows", { database_id: id, rows: [{ title: "Icon", values: { "Parent item": "Ship app", Area: "Web" } }, { title: "Screens", values: { "Parent item": "Ship app" } }] });
    expect((await call("get_database", { database_id: id })).subItems).toBeTruthy();
    await call("create_database_view", { database_id: id, name: "Tree", type: "table", sorts: [{ property: "Name", direction: "asc" }] });
    const order = async () => (await call("query_database", { database_id: id, view: "Tree" })).rows.map((r: { title: string }) => r.title);
    const rows = await order();
    expect(rows.slice(rows.indexOf("Ship app"), rows.indexOf("Ship app") + 3)).toEqual(["Ship app", "Icon", "Screens"]);
    const parents = await call("update_database_view", { database_id: id, view: "Tree", sub_items: { show: "parents" } });
    expect(parents.view.subItems).toEqual({ show: "parents", filter: "both" });
    expect(await order()).toEqual(rows.filter((t: string) => t !== "Icon" && t !== "Screens"));
    await expect(call("update_database_view", { database_id: id, view: "Tree", sub_items: { show: "tree" } })).rejects.toThrow(/must be one of/);
    await expect(call("update_database", { database_id: id })).rejects.toThrow(/give sub_items/);
    const made = await call("create_database", { title: "Plans", sub_items: true });
    expect(made.subItems.parent).toBe("Parent item");
    expect((await call("update_database", { database_id: id, sub_items: false })).subItems).toBeNull();
  });

  it("turns on dependencies and reports the rows a date moved", async () => {
    const id = await tasks();
    const on = await call("update_database", { database_id: id, dependencies: { avoid_weekends: false } });
    expect(on.dependencies).toEqual({ blocked_by: "Blocked by", blocking: "Blocking", shift: "overlap", avoid_weekends: false });
    const add = async (title: string, values: object) => (await call("add_database_rows", { database_id: id, rows: [{ title, values }] })).rows[0].id as string;
    const first = await add("First", { Due: "2026-12-07" });
    const second = await add("Second", { Due: "2026-12-08", "Blocked by": ["First"] });
    const moved = await call("update_database_row", { row_id: first, values: { Due: "2026-12-10" } });
    expect(moved.shifted).toEqual([{ id: second, title: "Second", Due: "2026-12-11" }]);
    expect((await call("get_database", { database_id: id })).dependencies).toBeTruthy();
    await expect(call("update_database", { database_id: id, dependencies: { gap: 1 } })).rejects.toThrow(/unknown dependencies settings/);
    expect((await call("update_database", { database_id: id, dependencies: false })).dependencies).toBeNull();
  });

  it("builds a dashboard of views, and changes its layout", async () => {
    const id = await tasks();
    const other = (await call("create_database", { title: "Clients of a dashboard" })).database.id as string;
    const made = await call("create_database_view", {
      database_id: id,
      name: "Overview",
      type: "dashboard",
      filters: [{ property: "Area", op: "is", value: "Web" }],
      dashboard: {
        rows: [
          { height: 200, widgets: [{ type: "chart", name: "Total", width: 1, settings: { chart: { kind: "number" } } }, { type: "board", name: "By status", width: 3, settings: { group_by: "Status" } }] },
          { widgets: [{ database: other, name: "Clients" }] },
        ],
      },
    });
    const { rows } = made.view.dashboard;
    expect(rows.map((r: { height: number; widgets: { name: string; type: string; width: number }[] }) => [r.height, r.widgets.map((w) => [w.name, w.type, w.width])])).toEqual([
      [200, [["Total", "chart", 0.25], ["By status", "board", 0.75]]],
      [320, [["Clients", "table", 1]]],
    ]);
    expect(rows[1].widgets[0].database_id).toBe(other);
    const board = rows[0].widgets[1].linked_view as string;
    await call("update_database_view", { database_id: id, linked_view: board, view: "By status", name: "Stages" });
    const less = await call("update_database_view", { database_id: id, view: "Overview", dashboard: { rows: [{ widgets: [{ linked_view: board }] }] } });
    expect(less.view.dashboard.rows).toMatchObject([{ widgets: [{ linked_view: board, name: "Stages" }] }]);
    expect((await call("query_database", { database_id: id, view: "Overview" })).dashboard.rows).toHaveLength(1);
    const layout = (widgets: object[]) => call("update_database_view", { database_id: id, view: "Overview", dashboard: { rows: [{ widgets }] } });
    await expect(layout([{ type: "dashboard" }])).rejects.toThrow(/can't hold another/);
    await expect(layout([{ linked_view: "nope" }])).rejects.toThrow(/no widget/);
    await expect(layout([{ filters: [] }])).rejects.toThrow(/unknown widget settings/);
    await expect(layout([{}, {}, {}, {}, {}])).rejects.toThrow(/up to 4/);
    await expect(call("update_database_view", { database_id: id, view: "Overview", type: "table" })).rejects.toThrow(/dashboard holds other views/);
  });

  it("groups a board by any property, with its group settings, and reports its columns", async () => {
    const id = await tasks();
    const made = await call("create_database_view", {
      database_id: id,
      name: "By month",
      type: "board",
      group_by: "Due",
      group_settings: { date_by: "month", hidden_groups: ["October 2026"] },
    });
    expect(made.view).toMatchObject({
      type: "board",
      groupBy: "Due",
      groupSettings: { date_by: "month", sort: "manual", hide_empty: false, hiddenGroupCount: 1 },
    });
    const q = await call("query_database", { database_id: id, view: "By month" });
    expect(q.groups).toEqual([
      { name: "No Due", count: 1 },
      { name: "October 2026", count: 1, hidden: true },
      { name: "November 2026", count: 2 },
    ]);
    // A board keeps its "No <property>" column to drop cards into, even when it's empty.
    const byArea = await call("create_database_view", { database_id: id, name: "By area", type: "board", group_by: "Area" });
    expect(byArea.view.groupBy).toBe("Area");
    const areas = await call("query_database", { database_id: id, view: "By area" });
    expect(areas.groups.map((g: { name: string; count: number }) => [g.name, g.count])).toEqual([
      ["No Area", 1],
      ["Web", 2],
      ["Mobile", 1],
    ]);
    const filled = await call("query_database", { database_id: id, view: "By area", filters: [{ property: "Area", op: "is_not_empty" }] });
    expect(filled.groups[0]).toEqual({ name: "No Area", count: 0 });

    const regrouped = await call("update_database_view", { database_id: id, view: "By area", group_by: "Link", group_settings: { hide_empty: true } });
    expect(regrouped.view).toMatchObject({ groupBy: "Link", groupSettings: { text_by: "exact", hide_empty: true } });
    await expect(call("update_database_view", { database_id: id, view: "By area", group_by: null })).rejects.toThrow(/always groups/);
    await expect(call("update_database_view", { database_id: id, view: "By area", calculations: { Name: "count" } })).rejects.toThrow(
      /calculations are for table views/,
    );
  });

  it("switches a view's layout and names a misspelled setting", async () => {
    const id = await tasks();
    const table = await call("create_database_view", { database_id: id, name: "Work", type: "table", filters: [{ property: "Area", op: "is_not_empty" }] });
    expect(table.view.type).toBe("table");
    // Layout: the same view, its filters kept, now a board with columns to group by.
    const board = await call("update_database_view", { database_id: id, view: "Work", type: "board", group_settings: { color_columns: false } });
    expect(board.view).toMatchObject({ type: "board", filters: [{ property: "Area" }], groupSettings: { color_columns: false } });
    expect(board.view.groupBy).toBeTruthy();
    await expect(call("update_database_view", { database_id: id, view: "Work", type: "kanban" })).rejects.toThrow(/unknown layout/);
    await expect(call("update_database_view", { database_id: id, view: "Work", hidden: ["Area"] })).rejects.toThrow(
      /unknown setting "hidden".*hidden_properties/,
    );
  });

  it("groups a table by a choice property and ungroups it", async () => {
    const id = await tasks();
    const grouped = await call("create_database_view", { database_id: id, name: "By area", type: "table", group_by: "Area" });
    expect(grouped.view).toMatchObject({ type: "table", groupBy: "Area" });
    const flat = await call("update_database_view", { database_id: id, view: "By area", group_by: null });
    expect(flat.view.groupBy).toBeUndefined();
    await expect(call("create_database_view", { database_id: id, type: "calendar", group_by: "Area" })).rejects.toThrow(/doesn't group/);
  });

  it("groups a table by date month, hides and orders groups by name, and reports calculations", async () => {
    const id = await tasks();
    const made = await call("create_database_view", {
      database_id: id,
      name: "By month",
      type: "table",
      group_by: "Due",
      group_settings: { date_by: "month", hidden_groups: ["October 2026"] },
      calculations: { Name: "count", Due: "latest_date" },
    });
    expect(made.view).toMatchObject({
      groupBy: "Due",
      groupSettings: { date_by: "month", sort: "manual", hide_empty: false, hiddenGroupCount: 1 },
      calculations: { Name: "count", Due: "latest_date" },
    });
    const q = await call("query_database", { database_id: id, view: "By month" });
    expect(q.groups).toEqual([
      { name: "No Due", count: 1, calculations: { Name: { count: 1 }, Due: { latest_date: null } } },
      { name: "October 2026", count: 1, hidden: true, calculations: { Name: { count: 1 }, Due: { latest_date: "2026-10-01" } } },
      { name: "November 2026", count: 2, calculations: { Name: { count: 2 }, Due: { latest_date: "2026-11-10" } } },
    ]);
    expect(q.calculations).toEqual({ Name: { count: 4 }, Due: { latest_date: "2026-11-10" } });

    const reordered = await call("update_database_view", {
      database_id: id,
      view: "By month",
      group_settings: { group_order: ["November 2026", "No Due"] },
      calculations: { Due: null },
    });
    expect(reordered.view.calculations).toEqual({ Name: "count" });
    const again = await call("query_database", { database_id: id, view: "By month" });
    expect(again.groups.map((g: { name: string }) => g.name)).toEqual(["November 2026", "No Due", "October 2026"]);

    await expect(call("update_database_view", { database_id: id, view: "By month", group_settings: { hidden_groups: ["Mars"] } })).rejects.toThrow(
      /no group "Mars". Groups: November 2026, No Due, October 2026/,
    );
    await expect(call("update_database_view", { database_id: id, view: "By month", calculations: { Area: "sum" } })).rejects.toThrow(
      /"sum" doesn't apply to select property "Area"/,
    );
    const byStatus = await call("update_database_view", {
      database_id: id,
      view: "By month",
      group_by: "Status",
      group_settings: { status_by: "group" },
    });
    expect(byStatus.view.groupSettings).toMatchObject({ status_by: "group" });
    const statusGroups = await call("query_database", { database_id: id, view: "By month" });
    expect(statusGroups.groups.map((g: { name: string; count: number }) => [g.name, g.count])).toEqual([
      ["To-do", 1],
      ["In progress", 1],
      ["Complete", 2],
    ]);
  });

  it("creates gallery and list views with card settings", async () => {
    const id = await tasks();
    const gallery = await call("create_database_view", {
      database_id: id,
      type: "gallery",
      card_preview: "none",
      card_size: "large",
      hidden_properties: ["Link"],
    });
    expect(gallery.view).toMatchObject({ name: "Gallery", type: "gallery", cardPreview: "none", cardSize: "large", hiddenProperties: ["Link"] });
    const changed = await call("update_database_view", { database_id: id, view: "Gallery", card_preview: "cover" });
    expect(changed.view).toMatchObject({ cardPreview: "cover", cardSize: "large" });
    const list = await call("create_database_view", { database_id: id, type: "list" });
    expect(list.view).toMatchObject({ name: "List", type: "list" });
    expect(list.view.cardPreview).toBeUndefined();
    await expect(call("update_database_view", { database_id: id, view: "Gallery", card_size: "huge" })).rejects.toThrow(/card_size/);
  });

  it("a calendar or board with nothing to use creates the property it needs", async () => {
    const { database } = await call("create_database", { title: "Bare", properties: [{ name: "Note", type: "text" }] });
    await call("create_database_view", { database_id: database.id, type: "calendar" });
    await call("create_database_view", { database_id: database.id, type: "board" });
    const read = await call("get_database", { database_id: database.id });
    expect(read.properties.map((p: { name: string; type: string }) => [p.name, p.type])).toEqual([
      ["Note", "text"],
      ["Date", "date"],
      ["Status", "status"],
    ]);
  });

  it("edits properties: rename, recolor, add options, and replace them keeping values", async () => {
    const id = await tasks();
    const renamed = await call("update_database_property", { database_id: id, property: "Area", name: "Project" });
    expect(renamed.property).toMatchObject({ name: "Project", options: ["Web", "Mobile"] });
    await call("update_database_property", { database_id: id, property: "Project", add_options: ["Ops", { name: "Web", color: "red" }] });
    const kept = await call("update_database_property", { database_id: id, property: "Project", options: ["Web", "Ops"] });
    expect(kept.property.options).toEqual(["Web", "Ops"]);
    const rows = (await call("get_database", { database_id: id })).rows;
    // "Web" kept its id, so its rows still have it; "Mobile" was removed and cleared.
    expect(rows.find((r: { title: string }) => r.title === "Write post").values.Project).toBe("Web");
    expect(rows.find((r: { title: string }) => r.title === "Ship app").values.Project).toBeUndefined();
    // Text-like conversion: select -> text keeps the names.
    await call("update_database_property", { database_id: id, property: "Project", type: "text" });
    const after = (await call("get_database", { database_id: id })).rows;
    expect(after.find((r: { title: string }) => r.title === "Old thing").values.Project).toBe("Web");
  });

  it("can delete a property, which the built-in assistant is not given", async () => {
    const id = await tasks();
    await call("delete_database_property", { database_id: id, property: "Link" });
    const read = await call("get_database", { database_id: id });
    expect(read.properties.map((p: { name: string }) => p.name)).not.toContain("Link");
  });
});

describe("CSV", () => {
  it("makes a database of a file, then adds a second file's rows to it", async () => {
    const made = await call("import_csv", { title: "Trips", csv: "Place,Cost,When,Zip\nLisbon,120,2026-05-01,00901\nPorto,80,2026-05-04,00902\n" });
    expect(made.rowsAdded).toBe(2);
    expect(made.titleProperty).toBe("Place");
    const types = made.properties.map((p: { name: string; type: string }) => [p.name, p.type]);
    expect(types).toEqual([["Cost", "number"], ["When", "date"], ["Zip", "text"]]);

    const id = made.database.id;
    const more = await call("import_csv", { database_id: id, csv: "City;Price;When\nFaro;n/a;2026-06-01\n", columns: { City: "title", Price: "Cost" } });
    expect(more).toMatchObject({ rowsAdded: 1, newProperties: [], leftEmpty: [{ column: "Price", count: 1, example: "n/a" }] });
    const { rows } = await call("query_database", { database_id: id });
    expect(rows.map((r: { title: string }) => r.title).sort()).toEqual(["Faro", "Lisbon", "Porto"]);
  });

  it("says what a wrong column name or type could be", async () => {
    await expect(call("import_csv", { csv: "A,B\n1,2\n", columns: { C: "text" } })).rejects.toThrow(/It has: A, B/);
    await expect(call("import_csv", { csv: "A,B\n1,2\n", columns: { B: "money" } })).rejects.toThrow(/Types: text, number/);
  });
});

describe("date ranges and timelines", () => {
  async function plan() {
    const { database } = await call("create_database", {
      title: "Launch plan",
      properties: [
        { name: "When", type: "date" },
        { name: "Owner", type: "text" },
      ],
    });
    await call("add_database_rows", {
      database_id: database.id,
      rows: [
        { title: "Design", values: { When: { start: "2026-10-01", end: "2026-10-05" } } },
        { title: "Build", values: { When: "2026-10-06 → 2026-10-20" } },
        { title: "Launch day", values: { When: "2026-10-21" } },
        { title: "Someday" },
      ],
    });
    return database.id as string;
  }
  const titles = (r: Record<string, unknown>) => (r.rows as { title: string }[]).map((x) => x.title);

  it("stores a range's end beside its start, reads it back as {start, end} and edits it", async () => {
    const id = await plan();
    const read = await call("get_database", { database_id: id });
    const row = (t: string) => read.rows.find((r: { title: string }) => r.title === t);
    expect(row("Design").values.When).toEqual({ start: "2026-10-01", end: "2026-10-05" });
    expect(row("Build").values.When).toEqual({ start: "2026-10-06", end: "2026-10-20" });
    expect(row("Launch day").values.When).toBe("2026-10-21");

    // The start stays in the old column, so a build from before ranges still reads it.
    const stored = db.prepare("SELECT value, end_value FROM db_values WHERE page_id = ?").all(row("Design").id) as { value: string; end_value: string }[];
    expect(stored).toEqual([{ value: '"2026-10-01"', end_value: "2026-10-05" }]);
    expect(pageText(row("Design").id)).toContain("2026-10-01 → 2026-10-05");

    const moved = await call("update_database_row", { row_id: row("Launch day").id, values: { When: { start: "2026-10-21", end: "2026-10-22" } } });
    expect(moved.values.When).toEqual({ start: "2026-10-21", end: "2026-10-22" });
    const single = await call("update_database_row", { row_id: row("Design").id, values: { When: { start: "2026-10-02", end: null } } });
    expect(single.values.When).toBe("2026-10-02");
    expect(db.prepare("SELECT end_value FROM db_values WHERE page_id = ?").get(row("Design").id)).toEqual({ end_value: null });
    await expect(call("update_database_row", { row_id: row("Build").id, values: { When: { start: "2026-10-20", end: "2026-10-06" } } })).rejects.toThrow(
      /can't end \(2026-10-06\) before it starts/,
    );
  });

  it("filters, sorts and groups a range by its start", async () => {
    const id = await plan();
    const after = await call("query_database", { database_id: id, filters: [{ property: "When", op: "on_or_after", value: "2026-10-03" }] });
    expect(titles(after)).toEqual(["Build", "Launch day"]); // Design starts on Oct 1, though it ends on Oct 5
    const sorted = await call("query_database", { database_id: id, sorts: [{ property: "When", direction: "desc" }] });
    expect(titles(sorted)).toEqual(["Launch day", "Build", "Design", "Someday"]);
    await call("create_database_view", { database_id: id, name: "By day", type: "table", group_by: "When", group_settings: { date_by: "day" } });
    const grouped = await call("query_database", { database_id: id, view: "By day" });
    expect(grouped.groups.map((g: { name: string }) => g.name)).toContain("Oct 6, 2026");
  });

  it("puts rows on a map by a place", async () => {
    const { database } = await call("create_database", { title: "Trips", properties: [{ name: "Notes", type: "text" }] });
    const id = database?.id ?? (await call("list_pages", {})).pages.find((p: { title: string }) => p.title === "Trips").id;
    // A map without a place property makes one.
    const made = await call("create_database_view", { database_id: id, type: "map" });
    expect(made.view).toMatchObject({ name: "Map", type: "map", placeProperty: "Place" });
    const tower = { name: "Eiffel Tower", address: "Paris, France", lat: 48.85826, lon: 2.294501 };
    await call("add_database_rows", { database_id: id, rows: [{ title: "See it", values: { Place: tower } }, { title: "Later", values: { Place: "Somewhere, Spain" } }] });
    const near = await call("query_database", { database_id: id, filters: [{ property: "Place", op: "contains", value: "france" }] });
    expect(near.rows).toHaveLength(1);
    expect(near.rows[0].values.Place).toEqual(tower);
    const all = await call("query_database", { database_id: id });
    expect(all.rows[1].values.Place).toEqual({ name: "Somewhere", address: "Spain", lat: null, lon: null });
    await expect(call("add_database_rows", { database_id: id, rows: [{ title: "x", values: { Place: { name: "x", lat: 200, lon: 1 } } }] })).rejects.toThrow(/is a place/);
    await expect(call("update_database_view", { database_id: id, view: "Map", place_property: "Notes" })).rejects.toThrow(/map puts rows/);
    // As text it keeps its words, and back again it has no point.
    await call("update_database_property", { database_id: id, property: "Place", type: "text" });
    expect((await call("query_database", { database_id: id })).rows[0].values.Place).toBe("Eiffel Tower, Paris, France");
  });

  it("makes a feed, with or without who wrote each post", async () => {
    const id = await plan();
    const made = await call("create_database_view", { database_id: id, type: "feed", show_author: false });
    expect(made.view).toMatchObject({ name: "Feed", type: "feed", showAuthor: false });
    expect((await call("update_database_view", { database_id: id, view: "Feed", show_author: true })).view.showAuthor).not.toBe(false);
    await expect(call("create_database_view", { database_id: id, type: "table", show_author: false })).rejects.toThrow(/for feed views/);
  });

  it("shows a calendar as a week without weekends, and colors rows by rules", async () => {
    const id = await plan();
    const rule = { property: "When", op: "before", value: "today", color: "red" };
    const made = await call("create_database_view", { database_id: id, name: "Week", type: "calendar", date_property: "When", calendar_show: "week", show_weekends: false, color_rules: [rule] });
    expect(made.view).toMatchObject({ calendarShow: "week", showWeekends: false, colorRules: [{ ...rule, applyTo: "row" }] });
    const changed = await call("update_database_view", { database_id: id, view: "Week", show_weekends: true });
    expect(changed.view).toMatchObject({ calendarShow: "week", showWeekends: true, colorRules: [rule] });
    expect((await call("update_database_view", { database_id: id, view: "Week", color_rules: [] })).view.colorRules).toBeUndefined();
    await expect(call("update_database_view", { database_id: id, view: "Week", color_rules: [{ ...rule, color: "teal" }] })).rejects.toThrow(/color must be one of/);
    await expect(call("update_database_view", { database_id: id, view: "Week", color_rules: [{ ...rule, op: "gt" }] })).rejects.toThrow(/doesn't apply/);
    await expect(call("create_database_view", { database_id: id, type: "table", calendar_show: "week" })).rejects.toThrow(/for calendar views/);

    // A deleted property takes its colors along.
    await call("update_database_view", { database_id: id, view: "Week", color_rules: [rule, { property: "Name", op: "contains", value: "x", color: "blue" }] });
    await call("delete_database_property", { database_id: id, property: "When" });
    expect((await call("get_database", { database_id: id })).views.find((v: { name: string }) => v.name === "Week").colorRules).toHaveLength(1);
  });

  it("makes and changes a timeline view by its date property", async () => {
    const id = await plan();
    const made = await call("create_database_view", { database_id: id, name: "Roadmap", type: "timeline", date_property: "When", timeline_zoom: "month" });
    expect(made.view).toMatchObject({ name: "Roadmap", type: "timeline", dateProperty: "When", timelineZoom: "month", showTable: true });
    const changed = await call("update_database_view", { database_id: id, view: "Roadmap", timeline_zoom: "day", show_table: false });
    expect(changed.view).toMatchObject({ timelineZoom: "day", showTable: false });
    await expect(call("update_database_view", { database_id: id, view: "Roadmap", timeline_zoom: "decade" })).rejects.toThrow(/day, week, month/);
    await expect(call("update_database_view", { database_id: id, view: "Roadmap", date_property: "Owner" })).rejects.toThrow(/a timeline places rows by a date/);
    await expect(call("create_database_view", { database_id: id, type: "table", timeline_zoom: "week" })).rejects.toThrow(/for timeline views/);

    // Switching a table to a timeline picks the date; a database with none gets one.
    const table = (await call("get_database", { database_id: id })).views[0];
    const switched = await call("update_database_view", { database_id: id, view: table.id, type: "timeline" });
    expect(switched.view).toMatchObject({ type: "timeline", dateProperty: "When", timelineZoom: "week" });
    const { database } = await call("create_database", { title: "Dateless" });
    const fresh = await call("create_database_view", { database_id: database.id, type: "timeline" });
    expect(fresh.view).toMatchObject({ name: "Timeline", dateProperty: "Date" });
  });
});

describe("title column name and number formats", () => {
  it("names the title column, uses that name in queries and views, and shows number formats", async () => {
    const made = await call("create_database", {
      title: "Job applications",
      title_property: "Company",
      properties: [
        { name: "Salary", type: "number", number_format: "euro" },
        { name: "Score", type: "number" },
      ],
    });
    expect(made.titleProperty).toBe("Company");
    expect(made.properties.find((p: { name: string }) => p.name === "Salary").number_format).toBe("euro");
    const id = made.database.id as string;
    await call("add_database_rows", {
      database_id: id,
      rows: [
        { title: "Acme", values: { Salary: "€86,000", Score: "25%" } },
        { title: "Globex", values: { Salary: 120000 } },
      ],
    });
    const read = await call("get_database", { database_id: id });
    expect(read.titleProperty).toBe("Company");
    expect(read.rows.find((r: { title: string }) => r.title === "Acme").values).toEqual({ Salary: 86000, Score: 0.25 });

    // Filters and sorts accept the title column by its name, "Name" or "title".
    const byCompany = await call("query_database", { database_id: id, filters: [{ property: "Company", op: "contains", value: "glo" }] });
    expect(byCompany.rows.map((r: { title: string }) => r.title)).toEqual(["Globex"]);
    const sorted = await call("query_database", { database_id: id, sorts: [{ property: "Name", direction: "desc" }] });
    expect(sorted.rows.map((r: { title: string }) => r.title)).toEqual(["Globex", "Acme"]);
    const view = await call("create_database_view", { database_id: id, name: "By company", type: "table", sorts: [{ property: "company" }] });
    expect(view.view.sorts).toEqual([{ property: "Company", direction: "asc" }]);
    const rich = await call("query_database", { database_id: id, filters: [{ property: "Salary", op: "gt", value: "€100,000" }] });
    expect(rich.rows.map((r: { title: string }) => r.title)).toEqual(["Globex"]);

    // The title column can be renamed, but not retyped; a number's format can change.
    const renamed = await call("update_database_property", { database_id: id, property: "Company", name: "Employer" });
    expect(renamed.property).toMatchObject({ name: "Employer", titleColumn: true });
    await expect(call("update_database_property", { database_id: id, property: "Employer", type: "number" })).rejects.toThrow(/only be renamed/);
    const dollars = await call("update_database_property", { database_id: id, property: "Salary", number_format: "dollar" });
    expect(dollars.property.number_format).toBe("dollar");
    await expect(call("update_database_property", { database_id: id, property: "Employer", number_format: "euro" })).rejects.toThrow(/only be renamed/);
    await expect(call("add_database_property", { database_id: id, name: "Notes", type: "text", number_format: "euro" })).rejects.toThrow(/only applies to number/);
    // it can't be deleted or hidden, and the refusal says why.
    await expect(call("delete_database_property", { database_id: id, property: "Employer" })).rejects.toThrow(/title column.*can't be deleted/);
    await expect(call("update_database_view", { database_id: id, view: "By company", hidden_properties: ["Employer"] })).rejects.toThrow(/title column.*can't be hidden/);
    const hidden = await call("update_database_view", { database_id: id, view: "By company", hidden_properties: ["Score"] });
    expect(hidden.view.hiddenProperties).toEqual(["Score"]);
    const search = await call("search_pages", { query: "Acme" });
    expect(search.results.find((r: { title: string }) => r.title === "Acme").snippet).toContain("$86,000");
  });
});

describe("relations and rollups", () => {
  async function workspace() {
    const { database: projects } = await call("create_database", {
      title: `Projects ${nextId}`,
      properties: [{ name: "Budget", type: "number" }],
    });
    await call("add_database_rows", {
      database_id: projects.id,
      rows: [{ title: "Website", values: { Budget: 100 } }, { title: "App", values: { Budget: 50 } }],
    });
    const { database: work } = await call("create_database", {
      title: `Work ${nextId}`,
      properties: [
        { name: "Points", type: "number" },
        { name: "Done", type: "checkbox" },
        { name: "Project", type: "relation", relation: { database: projects.title, two_way: true, synced_property_name: "Work" } },
      ],
    });
    return { projects, work };
  }

  it("creates a two-way relation by database name and describes both sides", async () => {
    const { projects, work } = await workspace();
    const read = await call("get_database", { database_id: work.id });
    const project = read.properties.find((p: { name: string }) => p.name === "Project");
    expect(project).toMatchObject({ type: "relation", relation: { database: projects.title, twoWay: true, syncedProperty: "Work" } });
    const other = await call("get_database", { database_id: projects.id });
    expect(other.properties.find((p: { name: string }) => p.name === "Work")).toMatchObject({
      type: "relation",
      relation: { database: work.title, twoWay: true, syncedProperty: "Project" },
    });
    await expect(call("add_database_property", { database_id: work.id, name: "X", type: "relation" })).rejects.toThrow(/needs "relation"/);
    await expect(
      call("add_database_property", { database_id: work.id, name: "X", type: "relation", relation: { database: "Nowhere" } }),
    ).rejects.toThrow(/no database "Nowhere"/);
  });

  it("sets links by row title or id, adds and removes, and reads titles back", async () => {
    const { projects, work } = await workspace();
    const { rows } = await call("add_database_rows", {
      database_id: work.id,
      rows: [
        { title: "Copy", values: { Project: ["website"], Points: 3 } },
        { title: "Design", values: { Project: "Website", Points: 5 } },
        { title: "Build", values: { Project: ["App", "Website"], Points: 8, Done: true } },
      ],
    });
    const read = await call("get_database", { database_id: work.id });
    expect(read.rows.map((r: { values: { Project: string[] } }) => r.values.Project)).toEqual([["Website"], ["Website"], ["App", "Website"]]);
    const site = (await call("get_database", { database_id: projects.id })).rows.find((r: { title: string }) => r.title === "Website");
    expect(site.values.Work).toEqual(["Copy", "Design", "Build"]); // the mirror column

    const added = await call("update_database_row", { row_id: rows[0].id, values: { Project: { add: ["App"], remove: ["Website"] } } });
    expect(added.values.Project).toEqual(["App"]);
    const byId = await call("update_database_row", { row_id: rows[0].id, values: { Project: [site.id] } });
    expect(byId.values.Project).toEqual(["Website"]);
    const cleared = await call("update_database_row", { row_id: rows[0].id, values: { Project: null } });
    expect(cleared.values.Project).toBeUndefined();

    await expect(call("update_database_row", { row_id: rows[0].id, values: { Project: ["Mars"] } })).rejects.toThrow(/no row "Mars" in "Projects/);
    const dup = await call("add_database_rows", { database_id: projects.id, rows: [{ title: "Website" }] });
    expect(dup.added).toBe(1);
    await expect(call("update_database_row", { row_id: rows[0].id, values: { Project: ["Website"] } })).rejects.toThrow(/several rows .* named "Website"; use an id/);
    await expect(call("update_database_row", { row_id: rows[0].id, values: { Project: [dup.rows[0].id] } })).resolves.toBeTruthy();
  });

  it("queries on relations and rollups", async () => {
    const { projects, work } = await workspace();
    await call("add_database_rows", {
      database_id: work.id,
      rows: [
        { title: "Copy", values: { Project: ["Website"], Points: 3 } },
        { title: "Design", values: { Project: ["Website"], Points: 5, Done: true } },
        { title: "Loose", values: { Points: 1 } },
      ],
    });
    const mine = (filters: unknown[]) =>
      call("query_database", { database_id: work.id, filters }).then((r) => ({ titles: r.rows.map((x: { title: string }) => x.title) }));
    expect((await mine([{ property: "Project", op: "contains", value: "Website" }])).titles).toEqual(["Copy", "Design"]);
    expect((await mine([{ property: "Project", op: "does_not_contain", value: "Website" }])).titles).toEqual(["Loose"]);
    expect((await mine([{ property: "Project", op: "is_empty" }])).titles).toEqual(["Loose"]);
    expect((await mine([{ property: "Project", op: "is_not_empty" }])).titles).toEqual(["Copy", "Design"]);
    await expect(mine([{ property: "Project", op: "is", value: "Website" }])).rejects.toThrow(/Use one of: contains, does_not_contain/);

    const total = await call("add_database_property", {
      database_id: projects.id,
      name: "Total points",
      type: "rollup",
      rollup: { relation: "Work", property: "Points", function: "sum" },
    });
    expect(total.property).toMatchObject({ type: "rollup", readOnly: true, rollup: { relation: "Work", property: "Points", function: "sum", result: "number" } });
    await call("add_database_property", { database_id: projects.id, name: "Share done", type: "rollup", rollup: { relation: "Work", property: "Done", function: "percent_checked" } });
    await call("add_database_property", { database_id: projects.id, name: "Titles", type: "rollup", rollup: { relation: "Work", property: "Name", function: "show_original" } });
    const read = await call("get_database", { database_id: projects.id });
    const website = read.rows.find((r: { title: string }) => r.title === "Website");
    expect(website.values).toMatchObject({ "Total points": 8, "Share done": 50, Titles: ["Copy", "Design"] });
    expect(read.rows.find((r: { title: string }) => r.title === "App").values["Total points"]).toBe(0);

    const big = await call("query_database", {
      database_id: projects.id,
      filters: [{ property: "Total points", op: "gt", value: 5 }],
    });
    expect(big.rows.map((r: { title: string }) => r.title)).toEqual(["Website"]);
    const sorted = await call("query_database", { database_id: projects.id, sorts: [{ property: "Total points", direction: "desc" }] });
    expect(sorted.rows.map((r: { title: string }) => r.title)).toEqual(["Website", "App"]);
    const named = await call("query_database", { database_id: projects.id, filters: [{ property: "Titles", op: "contains", value: "design" }] });
    expect(named.rows.map((r: { title: string }) => r.title)).toEqual(["Website"]);
    const view = await call("create_database_view", {
      database_id: work.id,
      name: "On Website",
      type: "table",
      filters: [{ property: "Project", op: "contains", value: "Website" }],
    });
    expect(view.view.filters).toEqual([{ property: "Project", op: "contains", value: "Website" }]);
    expect((await call("query_database", { database_id: work.id, view: "On Website" })).matched).toBe(2);

    await expect(call("update_database_row", { row_id: website.id, values: { "Total points": 1 } })).rejects.toThrow(/filled in automatically/);
    await expect(
      call("add_database_property", { database_id: projects.id, name: "Bad", type: "rollup", rollup: { relation: "Work", property: "Points", function: "earliest_date" } }),
    ).rejects.toThrow(/can't be used on a number property. Use one of/);
    await expect(
      call("add_database_property", { database_id: projects.id, name: "Bad", type: "rollup", rollup: { relation: "Budget", property: "Points", function: "sum" } }),
    ).rejects.toThrow(/isn't a relation property/);
  });

  it("edits rollups and relations, and rejects converting them", async () => {
    const { projects, work } = await workspace();
    await call("add_database_property", { database_id: projects.id, name: "Points", type: "rollup", rollup: { relation: "Work", property: "Points", function: "sum" } });
    const max = await call("update_database_property", { database_id: projects.id, property: "Points", rollup: { function: "max" } });
    expect(max.property.rollup).toMatchObject({ function: "max", property: "Points", relation: "Work" });
    await expect(call("update_database_property", { database_id: projects.id, property: "Points", type: "number" })).rejects.toThrow(/can't be converted/);
    await expect(call("update_database_property", { database_id: projects.id, property: "Budget", rollup: { function: "sum" } })).rejects.toThrow(/not a rollup/);
    const oneWay = await call("update_database_property", { database_id: work.id, property: "Project", relation: { two_way: false } });
    expect(oneWay.property.relation.twoWay).toBe(false);
    const again = await call("update_database_property", { database_id: work.id, property: "Project", relation: { two_way: true, synced_property_name: "Items" } });
    expect(again.property.relation).toMatchObject({ twoWay: true, syncedProperty: "Items" });
    await call("delete_database_property", { database_id: work.id, property: "Project" });
    const left = (await call("get_database", { database_id: projects.id })).properties.find((p: { name: string }) => p.name === "Items");
    expect(left.relation.twoWay).toBe(false);
  });

  it("keeps private rows out of reach of other members", async () => {
    const { database: secret } = await call("create_database", { title: `Secret ${nextId}`, private: true });
    const row = (await call("add_database_rows", { database_id: secret.id, rows: [{ title: "Hidden plan" }] })).rows[0];
    const { database: shared } = await call("create_database", { title: `Shared ${nextId}` });
    await call("add_database_property", { database_id: shared.id, name: "Plan", type: "relation", relation: { database: secret.title } });
    const task = (await call("add_database_rows", { database_id: shared.id, rows: [{ title: "Task", values: { Plan: ["Hidden plan"] } }] })).rows[0];
    const seen = await call("get_database", { database_id: shared.id }, member);
    expect(seen.rows[0].values.Plan).toBeUndefined();
    expect(JSON.stringify(seen)).not.toContain("Hidden plan");
    const plan = seen.properties.find((p: { name: string }) => p.name === "Plan");
    expect(plan.relation).toEqual({ database: "(not available)", twoWay: false }); // not even the database's id

    await expect(call("update_database_row", { row_id: task.id, values: { Plan: ["Hidden plan"] } }, member)).rejects.toThrow(/no row "Hidden plan"/);
    await expect(call("update_database_row", { row_id: task.id, values: { Plan: [row.id] } }, member)).rejects.toThrow(/no row/);
    await expect(call("add_database_property", { database_id: shared.id, name: "Again", type: "relation", relation: { database: secret.title } }, member)).rejects.toThrow(/no database/);
  });
});

describe("images", () => {
  // A 1×1 PNG.
  const PNG = Uint8Array.from(
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"),
  );

  /** A page whose saved body is a heading and an image of a workspace file. */
  function pageWithImage(opts: { data?: Uint8Array; name?: string; private?: boolean } = {}) {
    const page = createPage({ userId: owner.id, title: `Diagrams ${stamp}`, private: opts.private });
    const file = saveFile({ id: randomUUID(), pageId: page.id, userId: owner.id, name: opts.name ?? "flow.png", data: opts.data ?? PNG });
    const doc = new Y.Doc();
    const block = (el: Y.XmlElement) => {
      const c = new Y.XmlElement("blockContainer");
      c.insert(0, [el]);
      return c;
    };
    const heading = new Y.XmlElement("heading");
    heading.insert(0, [new Y.XmlText("Architecture")]);
    const image = new Y.XmlElement("image");
    image.setAttribute("url", file.url);
    image.setAttribute("caption", "System diagram");
    const external = new Y.XmlElement("image");
    external.setAttribute("url", "https://example.com/cat.png");
    const group = new Y.XmlElement("blockGroup");
    group.insert(0, [block(heading), block(image), block(external)]);
    doc.getXmlFragment(FRAGMENT).insert(0, [group]);
    storeDoc(docName(page.id), Y.encodeStateAsUpdate(doc), doc);
    return { page, fileId: file.id, url: file.url };
  }

  async function view(file: string, user?: User) {
    const { result } = await rpc("tools/call", { name: "view_image", arguments: { file } }, user);
    return result as { content: { type: string; text?: string; data?: string; mimeType?: string }[]; structuredContent?: any; isError?: boolean }; // eslint-disable-line @typescript-eslint/no-explicit-any
  }

  it("lists a page's workspace images in get_page", async () => {
    const { page, fileId, url } = pageWithImage();
    const got = await call("get_page", { page_id: page.id });
    expect(got.images).toEqual([{ fileId, caption: "System diagram", section: "Architecture" }]);
    expect(got.markdown).toContain(`![System diagram](${url})`);
    expect(got.markdown).toContain("![](https://example.com/cat.png)");
  });

  it("returns the image as an image block, by id or URL", async () => {
    const { page, fileId, url } = pageWithImage();
    for (const ref of [fileId, url, `https://kv.test${url}`]) {
      const r = await view(ref);
      expect(r.isError, ref).toBeFalsy();
      expect(r.content[1]).toEqual({ type: "image", data: Buffer.from(PNG).toString("base64"), mimeType: "image/png" });
      expect(r.structuredContent).toMatchObject({ fileId, name: "flow.png", mimeType: "image/png", page: { id: page.id } });
    }
  });

  it("refuses images the caller can't open, and pages locked from AI or archived", async () => {
    const priv = pageWithImage({ private: true });
    expect((await view(priv.fileId, member)).content[0]!.text).toMatch(/image not found/);
    expect((await view(randomUUID())).content[0]!.text).toMatch(/image not found/);
    expect((await view("not-a-file")).isError).toBe(true);

    const locked = pageWithImage();
    updatePage(locked.page.id, owner.id, { aiLocked: true });
    expect((await view(locked.fileId)).content[0]!.text).toMatch(/locked from AI/);
    expect((await call("get_page", { page_id: locked.page.id })).images).toBeUndefined();

    const archived = pageWithImage();
    archivePage(archived.page.id, owner.id);
    expect((await view(archived.fileId)).content[0]!.text).toMatch(/image not found/);
  });

  it("only views PNG, JPEG, GIF and WebP under the size limit", async () => {
    const svg = pageWithImage({ name: "logo.svg", data: new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>") });
    expect((await view(svg.fileId)).content[0]!.text).toMatch(/isn't a PNG, JPEG, GIF or WebP/);
    // Named .png but not one: the bytes decide.
    const fake = pageWithImage({ name: "fake.png", data: new TextEncoder().encode("hello") });
    expect((await view(fake.fileId)).isError).toBe(true);
    const big = new Uint8Array(4 * 1024 * 1024);
    big.set(PNG.subarray(0, 8));
    const large = pageWithImage({ name: "huge.png", data: big });
    expect((await view(large.fileId)).content[0]!.text).toMatch(/too large to view/);
  });

  const PNG_B64 = Buffer.from(PNG).toString("base64");

  it("round-trips an image an agent writes, including one on a database row", async () => {
    const created = await call("create_page", {
      title: `Shots ${stamp}`,
      markdown: `## Architecture\n\n![Board](data:image/png;base64,${PNG_B64})\n\nDone`,
    });
    const got = await call("get_page", { page_id: created.page.id });
    expect(got.markdown).toMatch(/## Architecture\n\n!\[Board\]\(\/api\/files\/[0-9a-f-]{36}\)\n\nDone/);
    expect(got.images).toEqual([{ fileId: expect.any(String), caption: "Board", section: "Architecture" }]);
    const seen = await view(got.images[0].fileId);
    expect(seen.isError).toBeFalsy();
    expect(seen.content[1]).toMatchObject({ type: "image", mimeType: "image/png", data: PNG_B64 });

    const { database } = await call("create_database", { title: `Pics ${stamp}` });
    const row = (await call("add_database_rows", {
      database_id: database.id,
      rows: [{ title: "One", markdown: `![Row shot](data:image/png;base64,${PNG_B64})` }],
    })).rows[0];
    const body = await call("get_page", { page_id: row.id });
    expect(body.markdown).toContain("![Row shot](/api/files/");
    expect(body.images[0].caption).toBe("Row shot");
  });

  it("keeps the rest of the page when a picture can't be fetched", async () => {
    const created = await call("create_page", {
      title: `Mixed ${stamp}`,
      markdown: [
        "Keep",
        `![Ok](data:image/png;base64,${PNG_B64})`,
        "![Local](http://127.0.0.1/secret.png)",
        "![Meta](http://169.254.169.254/latest/meta-data)",
        "```",
        "![x](http://127.0.0.1/a.png)",
        "```",
        "Still here",
      ].join("\n"),
    });
    const got = await call("get_page", { page_id: created.page.id });
    expect(got.markdown).toContain("Keep");
    expect(got.markdown).toContain("Still here");
    expect(got.markdown).toContain("Image not loaded: Local (http://127.0.0.1/secret.png)");
    expect(got.markdown).toContain("Image not loaded: Meta (http://169.254.169.254/latest/meta-data)");
    expect(got.markdown).toContain("![x](http://127.0.0.1/a.png)");
    expect(got.markdown).toMatch(/!\[Ok\]\(\/api\/files\//);
    expect(got.images).toHaveLength(1);

    await call("append_to_page", { page_id: created.page.id, markdown: "![Plus](http://10.0.0.8/a.png)" });
    const appended = await call("get_page", { page_id: created.page.id });
    expect(appended.markdown).toContain("Image not loaded: Plus (http://10.0.0.8/a.png)");
    expect(appended.markdown).toContain("Still here");

    await call("replace_page_content", { page_id: created.page.id, markdown: "Gone\n![Next](http://192.168.1.9/a.png)" });
    const replaced = await call("get_page", { page_id: created.page.id });
    expect(replaced.markdown).toBe("Gone\nImage not loaded: Next (http://192.168.1.9/a.png)");
    expect(replaced.images).toBeUndefined();
  });

  it("copies an image the caller can read, and refuses one they can't", async () => {
    const src = pageWithImage();
    const made = await call("create_page", { title: `Copy ${stamp}`, markdown: `![pic](${src.url})` });
    const got = await call("get_page", { page_id: made.page.id });
    expect(got.images).toHaveLength(1);
    expect(got.images[0].fileId).not.toBe(src.fileId);
    expect(got.markdown).toContain(`![pic](/api/files/${got.images[0].fileId})`);
    expect((await view(got.images[0].fileId)).content[1]).toMatchObject({ type: "image", mimeType: "image/png" });

    const priv = pageWithImage({ private: true });
    const borrowed = await call("create_page", { title: `Borrow ${stamp}`, markdown: `![stolen](${priv.url})` }, member);
    const hidden = await call("get_page", { page_id: borrowed.page.id }, member);
    expect(hidden.markdown).toContain(`Image not loaded: stolen (${priv.url})`);
    expect(hidden.images).toBeUndefined();
    expect((await view(priv.fileId, member)).content[0]!.text).toMatch(/image not found/);
  });

  it("writes an image into a page that is already open", async () => {
    const live = createPage({ userId: owner.id, title: `Live ${stamp}`, markdown: "Old" });
    clearPendingImport(live.id, owner.id);
    await call("replace_page_content", { page_id: live.id, markdown: `See\n![Shot](data:image/png;base64,${PNG_B64})` });
    expect(docToMarkdown(docs.get(live.id)!)).toMatch(/^See\n\n!\[Shot\]\(\/api\/files\/[0-9a-f-]{36}\)$/);
    const blocks = docs.get(live.id)!.getXmlFragment(FRAGMENT).toArray();
    expect(blocks.length).toBeGreaterThan(0);
  });
});

describe("formulas", () => {
  async function tasks() {
    const { database } = await call("create_database", {
      title: `Sprint ${nextId}`,
      title_property: "Task",
      properties: [
        // A formula listed before the columns it reads, and one that reads another formula.
        { name: "Label", type: "formula", formula: { expression: 'prop("Task") + " · " + format(prop("Double"))' } },
        { name: "Double", type: "formula", formula: { expression: 'prop("Points") * 2' } },
        { name: "Points", type: "number" },
        { name: "Done", type: "checkbox" },
        { name: "Due", type: "date" },
        { name: "Tags", type: "multi_select", options: ["web", "ios"] },
      ],
    });
    await call("add_database_rows", {
      database_id: database.id,
      rows: [
        { title: "Copy", values: { Points: 3, Due: "2026-03-01", Tags: ["web"] } },
        { title: "Design", values: { Points: 5, Done: true, Due: "2026-02-01", Tags: ["web", "ios"] } },
        { title: "Loose", values: {} },
      ],
    });
    return database;
  }

  it("adds formulas, describes their result type and returns computed values", async () => {
    const database = await tasks();
    const flag = await call("add_database_property", { database_id: database.id, name: "Flag", type: "formula", formula: { expression: 'if(prop("Done"), "✅", "")' } });
    expect(flag.property).toMatchObject({ type: "formula", readOnly: true, formula: { expression: 'if(prop("Done"), "✅", "")', result: "text" } });
    await call("add_database_property", { database_id: database.id, name: "Big", type: "formula", formula: { expression: 'prop("Points") > 4' } });
    await call("add_database_property", { database_id: database.id, name: "Next", type: "formula", formula: { expression: 'dateAdd(prop("Due"), 1, "months")' } });
    await call("add_database_property", { database_id: database.id, name: "Tag count", type: "formula", formula: { expression: 'prop("Tags").length()' } });
    const read = await call("get_database", { database_id: database.id });
    const kinds = Object.fromEntries(read.properties.filter((p: { type: string }) => p.type === "formula").map((p: { name: string; formula: { result: string } }) => [p.name, p.formula.result]));
    expect(kinds).toEqual({ Label: "text", Double: "number", Flag: "text", Big: "checkbox", Next: "date", "Tag count": "number" });
    const row = (t: string) => read.rows.find((r: { title: string }) => r.title === t).values;
    expect(row("Design")).toMatchObject({ Double: 10, Label: "Design · 10", Flag: "✅", Big: true, Next: "2026-03-01", "Tag count": 2 });
    expect(row("Copy").Double).toBe(6);
    // Unchecked and empty results are left out, as stored values are.
    expect(row("Copy").Big).toBeUndefined();
    expect(row("Copy").Flag).toBeUndefined();
    expect(row("Loose").Double).toBeUndefined();
    expect(row("Loose").Label).toBe("Loose · ");
  });

  it("filters, sorts and groups by a formula as its result type", async () => {
    const database = await tasks();
    const titles = (r: Record<string, any>) => (r.rows as { title: string }[]).map((x) => x.title); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(titles(await call("query_database", { database_id: database.id, filters: [{ property: "Double", op: "gt", value: 7 }] }))).toEqual(["Design"]);
    expect(titles(await call("query_database", { database_id: database.id, sorts: [{ property: "Double", direction: "desc" }] }))).toEqual(["Design", "Copy", "Loose"]);
    expect(titles(await call("query_database", { database_id: database.id, filters: [{ property: "Label", op: "starts_with", value: "co" }] }))).toEqual(["Copy"]);
    await expect(call("query_database", { database_id: database.id, filters: [{ property: "Double", op: "contains", value: "1" }] })).rejects.toThrow(
      /formula \(number\) property "Double". Use one of: eq/,
    );
    await call("create_database_view", { database_id: database.id, name: "By double", type: "board", group_by: "Double" });
    const grouped = await call("query_database", { database_id: database.id, view: "By double" });
    expect(grouped.groups.map((g: { name: string; count?: number }) => g.name)).toEqual(expect.arrayContaining(["No Double", "0 to 10", "10 to 20"]));
  });

  it("refuses bad formulas with the reason, and can't be written", async () => {
    const database = await tasks();
    const add = (expression: string) => call("add_database_property", { database_id: database.id, name: "Bad", type: "formula", formula: { expression } });
    await expect(add('prop("Nope") + 1')).rejects.toThrow(/formula error: There's no property named "Nope"/);
    await expect(add('prop("Points") *')).rejects.toThrow(/ends too soon/);
    await expect(add('if(prop("Done"), 1, "x")')).rejects.toThrow(/same type/);
    await expect(call("add_database_property", { database_id: database.id, name: "Bad", type: "formula" })).rejects.toThrow(/needs "formula"/);
    await expect(call("add_database_property", { database_id: database.id, name: "Bad", type: "text", formula: { expression: "1" } })).rejects.toThrow(/only applies to formula/);
    const row = (await call("query_database", { database_id: database.id })).rows[0];
    await expect(call("update_database_row", { row_id: row.id, values: { Double: 4 } })).rejects.toThrow(/filled in automatically/);
    await expect(call("update_database_property", { database_id: database.id, property: "Double", formula: { expression: 'prop("Label")' } })).rejects.toThrow(
      /reading itself/,
    );
  });

  it("edits a formula, follows renames, and turns a column into a formula", async () => {
    const database = await tasks();
    const triple = await call("update_database_property", { database_id: database.id, property: "Double", formula: { expression: 'prop("Points") * 3' } });
    expect(triple.property.formula).toMatchObject({ expression: 'prop("Points") * 3', result: "number" });
    await call("update_database_property", { database_id: database.id, property: "Points", name: "Story points" });
    await call("update_database_property", { database_id: database.id, property: "Task", name: "Item" });
    const read = await call("get_database", { database_id: database.id });
    const formula = (name: string) => read.properties.find((p: { name: string }) => p.name === name).formula;
    expect(formula("Double").expression).toBe('prop("Story points") * 3');
    expect(formula("Label").expression).toBe('prop("Item") + " · " + format(prop("Double"))');
    expect(read.rows.find((r: { title: string }) => r.title === "Design").values).toMatchObject({ Double: 15, Label: "Design · 15" });

    // A deleted property leaves the formula reporting why it can't run.
    await call("delete_database_property", { database_id: database.id, property: "Story points" });
    const after = await call("get_database", { database_id: database.id });
    expect(after.properties.find((p: { name: string }) => p.name === "Double").formula.error).toMatch(/no property named "Story points"/);

    const converted = await call("update_database_property", { database_id: database.id, property: "Done", type: "formula", formula: { expression: 'prop("Item").length()' } });
    expect(converted.property).toMatchObject({ type: "formula", formula: { result: "number" } });
    const rows = (await call("get_database", { database_id: database.id })).rows;
    expect(rows.find((r: { title: string }) => r.title === "Design").values.Done).toBe(6);
  });
});
