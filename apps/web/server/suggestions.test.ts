import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { asAgent } from "./activity.ts";
import { createUser, type User } from "./auth.ts";
import { deleteComment, inboxComments, listComments, resolveComment } from "./comments.ts";
import { appendMarkdown } from "./markdown.ts";
import { handleMcp, type McpContext } from "./mcp.ts";
import { FRAGMENT, createPage, docName, getPage, loadDoc, pageText, storeDoc, wordsFor } from "./pages.ts";
import { applyMarkdown } from "./suggest-diff.ts";
import { settleSuggestion, startSuggestion, syncSuggestions } from "./suggestions.ts";
import { duplicateWithContents } from "./duplicate.ts";
import { fragmentToMarkdown } from "../shared/docmarkdown.ts";
import { hasSuggestions, resolveSuggestions, suggestionWords, suggestionsIn } from "../shared/suggestions.ts";

const words = wordsFor();
const bodyOf = (markdown: string) => {
  const fragment = new Y.Doc().getXmlFragment(FRAGMENT);
  appendMarkdown(fragment, markdown);
  return fragment;
};
const md = (f: Y.XmlFragment) => fragmentToMarkdown(f, words);
const copy = (f: Y.XmlFragment) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(f.doc!));
  return doc.getXmlFragment(FRAGMENT);
};
const said = (f: Y.XmlFragment) => suggestionsIn(f).map((s) => suggestionWords(s.changes));
/** Suggest `to` over `from`: the page reads the same until it's accepted, and either way comes out exact. */
function suggest(from: string, to: string) {
  const f = bodyOf(from);
  const before = f.toJSON();
  const was = md(f);
  const ids = applyMarkdown(f, to, words, { suggest: true });
  expect(md(f)).toBe(was);
  const yes = copy(f);
  expect([...resolveSuggestions(yes, null, true)].sort()).toEqual([...ids].sort());
  expect(md(yes)).toBe(md(bodyOf(to)));
  expect(hasSuggestions(yes)).toBe(false);
  const no = copy(f);
  resolveSuggestions(no, null, false);
  expect(no.toJSON()).toBe(before);
  return { f, ids, said: said(f) };
}

describe("a rewrite as suggestions", () => {
  it("changes only the words that differ", () => {
    expect(suggest("The quick brown fox jumps over the dog", "The quick red fox jumps over the lazy dog").said).toEqual(["Replace: “brown” with: “red”\nAdd: “lazy ”"]);
    expect(suggest("Keep **this** as it is\n\nSecond", "Keep this as it is\n\nSecond").said).toEqual(["No bold: “this”"]);
    expect(suggest("One two three four", "One **two** three four").said).toEqual(["Bold: “two”"]);
  });

  it("adds, deletes and turns lines", () => {
    expect(suggest("# Plan\n\n- one\n- two\n\nEnd", "# Plan\n\n- one\n- two\n- three\n- four\n\nEnd").said).toEqual(["Add: “three”\nAdd: “four”"]);
    expect(suggest("First\n\nSecond\n\nThird", "First\n\nThird").said).toEqual(["Delete: “Second”"]);
    expect(suggest("Goals\n\nText", "## Goals\n\nText").said).toEqual(["Turn into Heading 2: “Goals”"]);
    expect(suggest("- [ ] ship it", "- [x] ship it").said).toEqual(["Turn into Checked: “ship it”"]);
    expect(suggest("First\n\nLast", "New top\n\nFirst\n\nLast").said).toEqual(["Add: “New top”"]);
  });

  it("goes into nested lines, toggles and columns", () => {
    suggest("- a\n  - deep one\n  - deep two\n- b", "- a\n  - deep one changed\n  - deep two\n  - deep three\n- b");
    suggest("<toggle>\nMore\n\nInside text here\n</toggle>", "<toggle>\nMore\n\nInside text there\n\nAnd more\n</toggle>");
    suggest("- a\n- b", "- a\n  - nested\n- b");
    suggest("<columns>\n<column>\nLeft side\n</column>\n<column>\nRight side\n</column>\n</columns>", "<columns>\n<column>\nLeft side\n</column>\n<column>\nRight hand side\n</column>\n</columns>");
  });

  it("takes tables, code and dividers whole", () => {
    expect(suggest("Intro\n\n| a | b |\n| --- | --- |\n| 1 | 2 |", "Intro\n\n| a | b |\n| --- | --- |\n| 1 | 3 |").said).toEqual(["Delete: table\nAdd: table"]);
    expect(suggest("Intro\n\nOutro", "Intro\n\n---\n\n```\ncode\n```\n\nOutro").said).toEqual(["Add: divider\nAdd: code block"]);
  });

  it("keeps mentions, equations and links", () => {
    suggest("Due @[December 1, 2026](date:2026-12-01) at noon", "Due @[December 2, 2026](date:2026-12-02) at noon");
    suggest("So $x^2$ grows", "So $x^3$ grows fast");
    suggest("See [the site](https://a.com) now", "See [the site](https://b.com) now");
    suggest("One\\\ntwo lines", "One\\\ntwo longer\\\nlines");
  });

  it("a rewrite from end to end", () => {
    suggest(
      "# Trip\n\nWe leave Monday.\n\n- tent\n- stove\n\n> Bring water\n\nThe end",
      "# Trip to the lake\n\nWe leave on Tuesday morning.\n\n## Packing\n\n- tent\n- gas stove\n- [ ] map\n\nSee you there!",
    );
  });

  it("for real, leaves what others suggested on other lines", () => {
    const f = bodyOf("First line here\n\nSecond line here\n\nThird");
    applyMarkdown(f, "First line there\n\nSecond line here\n\nThird", words, { suggest: true });
    applyMarkdown(f, "First line here\n\nSecond line changed\n\nFourth", words, { suggest: false });
    expect(md(f)).toBe("First line here\n\nSecond line changed\n\nFourth");
    expect(said(f)).toEqual(["Replace: “here” with: “there”"]);
    // In the same line too, where they don't touch.
    applyMarkdown(f, "My first line here\n\nSecond line changed\n\nFourth", words, { suggest: false });
    resolveSuggestions(f, null, true);
    expect(md(f)).toBe("My first line there\n\nSecond line changed\n\nFourth");
  });
});

describe("line breaks", () => {
  const flag = (f: Y.XmlFragment, i: number, value: object) => ((f.get(0) as Y.XmlElement).get(i) as Y.XmlElement).setAttribute("suggest", JSON.stringify(value));
  it("a split line joins again when it's rejected", () => {
    const f = bodyOf("Hello\n\nworld\n\nend");
    flag(f, 1, { add: "x" });
    expect(said(f)).toEqual(["Add: line break"]);
    expect(md(f)).toBe("Helloworld\n\nend");
    resolveSuggestions(f, new Set(["x"]), true);
    expect(md(f)).toBe("Hello\n\nworld\n\nend");
  });
  it("two joined lines are one when it's accepted, and what's nested stays", () => {
    const f = bodyOf("- a\n- b\n  - c\n- d");
    flag(f, 1, { del: "x" });
    expect(md(f)).toBe("- a\n- b\n  - c\n- d");
    resolveSuggestions(f, null, true);
    expect(md(f)).toBe("- ab\n- c\n- d");
  });
  it("never leaves the page without a line", () => {
    const f = bodyOf("Only");
    applyMarkdown(f, "", words, { suggest: true });
    resolveSuggestions(f, null, true);
    expect(f.toJSON()).toMatch(/<blockgroup><blockcontainer id="[^"]+"><paragraph><\/paragraph><\/blockcontainer><\/blockgroup>/i);
  });
});

// ── With the workspace ──

const stamp = randomUUID().slice(0, 8);
const alice = createUser({ email: `a${stamp}@sg.local`, name: `Alice ${stamp}`, password: "password1", role: "owner" });
const bob = createUser({ email: `b${stamp}@sg.local`, name: `Bob ${stamp}`, password: "password1", role: "member" });
async function editDoc(pageId: string, user: User, edit: (fragment: Y.XmlFragment) => void) {
  const doc = new Y.Doc();
  const state = loadDoc(docName(pageId));
  if (state) Y.applyUpdate(doc, state);
  doc.transact(() => edit(doc.getXmlFragment(FRAGMENT)));
  storeDoc(docName(pageId), Y.encodeStateAsUpdate(doc), doc, user.id, { via: "Claude Code" });
  doc.destroy();
}
const ctx = (user: User): McpContext => ({ user, origin: "https://kv.test", broadcast: () => {}, editDoc });
async function mcp(name: string, args: Record<string, unknown>, user = alice) {
  const r = (await asAgent("Claude Code", () => handleMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, ctx(user)))) as {
    result: { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };
  };
  if (r.result.isError) throw new Error(r.result.content[0]!.text);
  return (r.result.structuredContent ?? JSON.parse(r.result.content[0]!.text)) as Record<string, unknown>;
}
const newPage = async (markdown: string) => {
  const p = createPage({ userId: alice.id, parentId: null, title: "Notes" });
  await editDoc(p.id, alice, (f) => void appendMarkdown(f, markdown));
  return p.id;
};
const threads = (id: string, user = alice) => listComments(id, user.id);
const text = (id: string) => pageText(id);
const live = (id: string) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, loadDoc(docName(id))!);
  return doc.getXmlFragment(FRAGMENT);
};

describe("agents", () => {
  it("suggest edits, which wait as threads and leave the page's text alone", async () => {
    const id = await newPage("The budget is due Friday.\n\nCall Max");
    const r = await mcp("suggest_edits", { page_id: id, edits: [{ old_text: "due Friday", new_text: "due Monday" }, { old_text: "\n\nCall Max", new_text: "" }], comment: "Friday is a holiday" });
    expect((r.suggestions as { change: string }[]).map((s) => s.change)).toEqual(["Replace: “Friday” with: “Monday”", "Delete: “Call Max”"]);
    expect(text(id)).toBe("The budget is due Friday.\n\nCall Max");
    const all = threads(id);
    expect(all[0]).toMatchObject({ userId: alice.id, via: "Claude Code", suggestion: { outcome: null, changes: [{ op: "replace", text: "Friday", to: "Monday" }] } });
    expect(all.find((c) => c.parentId)!.body).toBe("Friday is a holiday");
    expect(inboxComments(bob.id).find((i) => i.id === all[0]!.id)).toMatchObject({ suggestion: true, body: "Replace: “Friday” with: “Monday”" });
    expect((await mcp("get_page", { page_id: id })).open_comments).toBe(2);
    expect(JSON.stringify(await mcp("list_comments", { page_id: id }))).toContain('"suggested_edit":"waiting"');

    const [first, second] = (r.suggestions as { id: string }[]).map((s) => s.id) as [string, string];
    await mcp("resolve_suggestion", { page_id: id, suggestion_ids: [first], action: "accept" });
    await mcp("resolve_suggestion", { page_id: id, suggestion_ids: [second], action: "reject" });
    expect(text(id)).toBe("The budget is due Monday.\n\nCall Max");
    expect(hasSuggestions(live(id))).toBe(false);
    expect(threads(id).filter((c) => c.suggestion).map((c) => c.suggestion!.outcome)).toEqual(["accepted", "rejected"]);
    await expect(mcp("resolve_suggestion", { page_id: id, suggestion_ids: [first], action: "reject" })).rejects.toThrow("already accepted");
  });

  it("suggest a rewrite or an addition, and change the page around suggestions", async () => {
    const id = await newPage("One\n\nTwo words here");
    await mcp("replace_page_content", { page_id: id, markdown: "One\n\nTwo words there", suggest: true });
    await mcp("append_to_page", { page_id: id, markdown: "- three", suggest: true });
    expect(text(id)).toBe("One\n\nTwo words here");
    await mcp("replace_page_content", { page_id: id, markdown: "One and a half\n\nTwo words here" });
    expect(text(id)).toBe("One and a half\n\nTwo words here");
    expect(said(live(id))).toEqual(["Replace: “here” with: “there”", "Add: “three”"]);
  });

  it("are told why one can't be made, with nothing half done", async () => {
    const id = await newPage("One line\n\nOne line");
    const before = live(id).toJSON();
    await expect(mcp("suggest_edits", { page_id: id, edits: [{ old_text: "Nope", new_text: "x" }] })).rejects.toThrow("not on the page");
    await expect(mcp("suggest_edits", { page_id: id, edits: [{ old_text: "One line", new_text: "x" }] })).rejects.toThrow("more than once");
    await expect(mcp("replace_page_content", { page_id: id, markdown: "One line\n\nOne line", suggest: true })).rejects.toThrow("already reads like that");
    await expect(mcp("replace_page_content", { page_id: id, markdown: "Changed\n\n<columns>\n<column>\nA\n</column>\n<column>\nB\n</column>\n</columns>", suggest: true })).rejects.toThrow("Columns");
    expect(live(id).toJSON()).toBe(before);
    expect(threads(id)).toEqual([]);
  });

  it("can suggest on a page nobody has opened", async () => {
    const p = createPage({ userId: alice.id, parentId: null, title: "New", markdown: "Hello there" });
    await mcp("suggest_edits", { page_id: p.id, edits: [{ old_text: "Hello", new_text: "Goodbye" }] });
    expect(text(p.id)).toBe("Hello there");
    expect(threads(p.id)).toHaveLength(1);
  });
});

describe("their threads", () => {
  it("follow the page: written, undone, redone, brought back", async () => {
    const id = await newPage("Some text");
    const s = randomUUID();
    startSuggestion(getPage(id)!, bob, s, null);
    expect(threads(id)).toHaveLength(1);
    const mark = (on: boolean) => editDoc(id, alice, (f) => {
      const t = ((f.get(0) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlElement;
      (t.get(0) as Y.XmlText).format(0, 4, { suggestDel: on ? { stringValue: s } : null });
    });
    await mark(true);
    expect(threads(id)[0]).toMatchObject({ userId: bob.id, body: "Delete: “Some”" }); // Bob's, whoever's edit saved it
    await mark(false);
    expect(threads(id)).toEqual([]);
    await mark(true);
    expect(threads(id)).toHaveLength(1);
    settleSuggestion(s, alice, "rejected");
    syncSuggestions(id, live(id), alice.id, undefined); // the page's text is still on its way
    expect(threads(id)[0]!.suggestion!.outcome).toBe("rejected");
    settleSuggestion(s, alice, null); // undone
    expect(threads(id)[0]).toMatchObject({ resolvedAt: null, suggestion: { outcome: null } });
  });

  it("aren't resolved or deleted like a comment", async () => {
    const id = await newPage("Some text");
    await mcp("suggest_edits", { page_id: id, edits: [{ old_text: "Some", new_text: "More" }] });
    const [c] = threads(id);
    expect(() => resolveComment(c!.id, alice, true)).toThrow("Accept or reject");
    expect(() => deleteComment(c!.id, alice)).toThrow("Reject the suggestion");
  });

  it("stay with the original when a page is duplicated", async () => {
    const id = await newPage("Some text");
    await mcp("suggest_edits", { page_id: id, edits: [{ old_text: "Some", new_text: "More" }] });
    const page = duplicateWithContents(id, alice.id);
    expect(hasSuggestions(live(page.id))).toBe(false);
    expect(text(page.id)).toBe("Some text");
  });
});
