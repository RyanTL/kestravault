import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { readSkillMd, skillSlug, writeSkillMd } from "../shared/skill.ts";
import { runAssistantTool } from "./ai-tools.ts";
import { revertReply } from "./ai-changes.ts";
import { createUser, type User } from "./auth.ts";
import { createDatabase } from "./databases.ts";
import { duplicateWithContents } from "./duplicate.ts";
import { saveFile } from "./files.ts";
import { handleMcp, runTool, type McpContext } from "./mcp.ts";
import { FRAGMENT, archivePage, createPage, getPage, pageText, updatePage } from "./pages.ts";
import { findSkill, getSkill, listSkills, setSkill, skillDownload, skillFor, skillsGuide } from "./skills.ts";
import { createThread, getThread, startReply, threadHistory } from "./threads.ts";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const user = (name: string): User => createUser({ email: `${name}${stamp}@t.local`, name, password: "password1", role: "member" });
const ana = user("ana");
const ben = user("ben");
const docs = new Map<string, Y.Doc>();
const ctx = (who: User, via = "Kestra AI"): McpContext => ({
  user: who,
  origin: "https://kv.test",
  via,
  broadcast: () => {},
  editDoc: async (id, _user, edit) => {
    const doc = docs.get(id) ?? new Y.Doc();
    docs.set(id, doc);
    edit(doc.getXmlFragment(FRAGMENT));
  },
});
const skill = (who: User, title: string, over: Partial<Parameters<typeof createPage>[0]> = {}) => {
  const page = createPage({ userId: who.id, title, markdown: `Steps of ${title}.`, description: `Use for ${title}.`, ...over });
  updatePage(page.id, who.id, { skill: true });
  return page;
};
const call = async (name: string, args: Record<string, unknown>, c: McpContext) => {
  const out = await runTool(name, args, c);
  return out.ok ? (out.result as Record<string, any>) : { error: out.error }; // eslint-disable-line @typescript-eslint/no-explicit-any
};

describe("SKILL.md", () => {
  it("round-trips a skill", () => {
    const text = writeSkillMd({ title: "Weekly update: é", description: 'Write "the" update.\nOn Fridays.', body: "1. Look\n2. Write" });
    expect(text).toContain("name: weekly-update-e\n");
    expect(readSkillMd(text)).toEqual({ title: "Weekly update: é", description: 'Write "the" update. On Fridays.', body: "1. Look\n2. Write" });
  });
  it("reads what others write", () => {
    expect(readSkillMd("---\r\nname: pdf-tools\r\ndescription: >\r\n  Fill and\r\n  merge PDFs.\r\nlicense: MIT\r\n---\r\nDo it.")).toEqual({ title: "Pdf tools", description: "Fill and merge PDFs.", body: "Do it." });
    expect(readSkillMd("---\nname: 'it''s'\ndescription: plain: text\n---\n")).toEqual({ title: "It's", description: "plain: text", body: "" });
    expect(readSkillMd("Just notes", "my-notes")).toEqual({ title: "My notes", description: "", body: "Just notes" });
    expect(skillSlug("  日報 / Daily!  ")).toBe("日報-daily");
    expect(skillSlug("!!!")).toBe("skill");
  });
});

describe("skills", () => {
  it("are on for whoever made them, and off for others until they turn them on", () => {
    const shared = skill(ana, "Shared one");
    const own = skill(ana, "Own one", { private: true });
    expect(getSkill(ana.id, shared.id)).toMatchObject({ enabled: true, auto: true, connected: true, slug: "shared-one" });
    expect(getSkill(ben.id, shared.id)).toMatchObject({ enabled: false });
    expect(getSkill(ben.id, own.id)).toBeUndefined();
    expect(() => setSkill(ben.id, own.id, { enabled: true })).toThrow("not found");
    expect(findSkill(ben.id, "shared-one")).toBeUndefined();
    setSkill(ben.id, shared.id, { enabled: true, auto: false });
    expect(findSkill(ben.id, "/shared-one")?.id).toBe(shared.id);
    expect(getSkill(ana.id, shared.id)).toMatchObject({ enabled: true, auto: true });
    expect(skillsGuide(ben.id)).toBe("");
    expect(skillsGuide(ana.id)).toContain(`- Shared one (id ${shared.id}): Use for Shared one.`);
    expect(() => setSkill(ana.id, shared.id, { enabled: "yes" })).toThrow("true or false");
  });

  it("can be the rows of a database", () => {
    const db = createDatabase({ userId: ana.id, title: "Team skills" });
    const row = createPage({ userId: ana.id, parentId: db.id, title: "Row skill", markdown: "Do the row." });
    expect(getSkill(ana.id, row.id)).toBeUndefined();
    updatePage(db.id, ana.id, { skill: true });
    expect(getSkill(ana.id, row.id)).toMatchObject({ enabled: true, databaseId: db.id });
    expect(listSkills(ana.id).some((s) => s.id === db.id)).toBe(false);
    expect(getPage(duplicateWithContents(db.id, ana.id).id)!.is_skill).toBe(1);
  });

  it("aren't read when locked from AI, archived or no longer a skill", () => {
    const page = skill(ana, "Hidden one");
    expect(skillFor(ana.id, page.id)?.block).toContain("Steps of Hidden one.");
    updatePage(page.id, ana.id, { aiLocked: true });
    expect(getSkill(ana.id, page.id)).toMatchObject({ hidden: "locked" });
    expect(skillFor(ana.id, page.id)).toBeUndefined();
    expect(findSkill(ana.id, "Hidden one")).toBeUndefined();
    updatePage(page.id, ana.id, { aiLocked: false, skill: false });
    expect(skillFor(ana.id, page.id)).toBeUndefined();
    updatePage(page.id, ana.id, { skill: true });
    archivePage(page.id, ana.id);
    expect(skillFor(ana.id, page.id)).toBeUndefined();
    expect(getSkill(ana.id, page.id)).toBeUndefined();
  });

  it("carry their files, in the prompt and in the download", () => {
    const file = randomUUID();
    const pic = randomUUID();
    const page = skill(ana, "With files", { markdown: `See [the template](/api/files/${file}) and @[Home](/p/${randomUUID()}).\n\n![Chart](/api/files/${pic})` });
    saveFile({ id: file, pageId: page.id, userId: ana.id, name: "my template.md", data: new TextEncoder().encode("Dear {name}") });
    saveFile({ id: pic, pageId: page.id, userId: ana.id, name: "chart.png", data: new Uint8Array([1, 2]) });
    saveFile({ id: randomUUID(), pageId: page.id, userId: ana.id, name: "removed.txt", data: new Uint8Array([1]) });
    const { block } = skillFor(ana.id, page.id)!;
    expect(block).toContain('<file name="my template.md">\nDear {name}\n</file>');
    expect(block).toContain(`chart.png (image/png, file id ${pic})`);
    expect(block).not.toContain("removed.txt");
    const out = skillDownload(ana.id, page.id, "https://kv.test");
    expect(out.name).toBe("with-files");
    expect(out.files).toEqual([{ id: file, path: "files/my-template.md" }, { id: pic, path: "files/chart.png" }]);
    expect(out.markdown).toContain("[the template](files/my-template.md) and [Home](https://kv.test/p/");
    expect(out.markdown).toContain("![Chart](files/chart.png)");
    expect(() => skillDownload(ben.id, skill(ana, "Mine", { private: true }).id, "")).toThrow("not found");
  });
});

describe("in the chat", () => {
  it("run ahead of the message, as the page reads at the time", async () => {
    const page = skill(ana, "Chat skill");
    const thread = createThread(ana.id);
    let seen = "";
    const generate = async (req: { messages: { content: string }[] }) => ((seen = req.messages.at(-1)!.content), "ok");
    const run = (content: string) => startReply({ userId: ana.id, threadId: thread.id, content, skill: { id: page.id, title: "Chat skill" }, system: "", generate });
    expect(run("").userMessage).toMatchObject({ content: "", skill: { id: page.id, title: "Chat skill" } });
    await expect.poll(() => getThread(ana.id, thread.id)!.messages.at(-1)!.status).toBe("done");
    expect(seen).toBe(`<skill name="Chat skill" page="${page.id}">\nSteps of Chat skill.\n</skill>\n\nRun this skill.`);
    expect(getThread(ana.id, thread.id)!.thread.title).toBe("Chat skill");
    expect(getSkill(ana.id, page.id)!.uses).toBe(1);
    updatePage(page.id, ana.id, { aiLocked: true });
    expect(threadHistory(thread.id, ana.id)[0]!.content).toContain("can no longer read");
  });
});

describe("tools for agents", () => {
  it("list and read the ones that are on, and leave out what isn't shared with connected agents", async () => {
    const page = skill(ana, "Agent skill");
    const names = async (c: McpContext) => ((await call("list_skills", {}, c)).skills as { name: string }[]).map((s) => s.name);
    expect(await names(ctx(ana, "Claude Code"))).toContain("Agent skill");
    expect(await names(ctx(ben, "Claude Code"))).not.toContain("Agent skill");
    expect((await call("get_skill", { skill: "agent-skill" }, ctx(ana, "Claude Code"))).instructions).toContain("Steps of Agent skill.");
    expect((await call("get_skill", { skill: page.id }, ctx(ben))).error).toContain("No skill");
    setSkill(ana.id, page.id, { connected: false });
    expect(await names(ctx(ana, "Claude Code"))).not.toContain("Agent skill");
    expect((await call("get_skill", { skill: page.id }, ctx(ana, "Claude Code"))).error).toContain("No skill");
    expect(await names(ctx(ana))).toContain("Agent skill");
  });

  it("offer them as prompts", async () => {
    skill(ana, "Prompt skill");
    const rpc = async (method: string, params: object) =>
      ((await handleMcp({ jsonrpc: "2.0", id: 1, method, params }, ctx(ana, "Claude Code"))) as { result?: any; error?: { message: string } }); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect((await rpc("prompts/list", {})).result.prompts).toContainEqual(expect.objectContaining({ name: "prompt-skill", description: "Use for Prompt skill." }));
    const got = await rpc("prompts/get", { name: "prompt-skill", arguments: { request: "For Monday" } });
    expect(got.result.messages[0].content.text).toMatch(/Steps of Prompt skill\.[\s\S]*For Monday$/);
    expect((await rpc("prompts/get", { name: "nope" })).error!.message).toContain("Unknown prompt");
  });

  it("save_skill makes one, turns a page into one and changes it", async () => {
    const made = await call("save_skill", { name: "New one", description: "When new.", instructions: "Step 1", icon: "🧭" }, ctx(ana));
    expect(made).toMatchObject({ created: true, enabled: true, use_automatically: true });
    expect(getPage(made.page.id)).toMatchObject({ private_owner: ana.id, description: "When new.", is_skill: 1 });
    const page = createPage({ userId: ben.id, title: "A page of Ben's", markdown: "Old steps" });
    expect(await call("save_skill", { page_id: page.id, use_automatically: false }, ctx(ana))).toMatchObject({ enabled: true, use_automatically: false });
    expect(getSkill(ben.id, page.id)).toMatchObject({ enabled: true, auto: true });
    await call("save_skill", { page_id: page.id, instructions: "New steps" }, ctx(ana));
    expect(pageText(page.id)).toContain("New steps");
    expect((await call("save_skill", { name: "Empty" }, ctx(ana))).error).toContain("needs a name and instructions");
  });

  it("the chat's save_skill can be undone", async () => {
    const page = createPage({ userId: ana.id, title: "Notes", markdown: "Old" });
    const thread = createThread(ana.id);
    const c = ctx(ana);
    const { reply } = startReply({
      userId: ana.id,
      threadId: thread.id,
      content: "make it a skill",
      system: "",
      tools: c,
      generate: async (req) => {
        await runAssistantTool("save_skill", { page_id: page.id, description: "When noting.", instructions: "New" }, req.workspace!);
        await runAssistantTool("save_skill", { name: "Second", instructions: "x" }, req.workspace!);
        return "done";
      },
    });
    await expect.poll(() => getThread(ana.id, thread.id)!.messages.at(-1)!.status).toBe("done");
    const message = getThread(ana.id, thread.id)!.messages.at(-1)!;
    expect(message.steps.map((s) => s.label)).toEqual(["Updated the skill Notes", "Made the skill Second"]);
    expect(message.changes!.pages.map((p) => [p.title, p.created])).toEqual([["Notes", false], ["Second", true]]);
    await revertReply(ana.id, reply.id, "before", c);
    expect(getPage(page.id)).toMatchObject({ is_skill: 0, description: null });
    expect(pageText(page.id)).toBe("Old");
    expect(findSkill(ana.id, "Second")).toBeUndefined();
  });
});
