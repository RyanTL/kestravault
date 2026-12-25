import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { GenerateRequest } from "./ai.ts";
import { createUser } from "./auth.ts";
import { db, setSetting } from "./db.ts";
import { createPage } from "./pages.ts";
import {
  createThread,
  deleteThread,
  getThread,
  importLegacyChats,
  listThreads,
  markInterrupted,
  renameThread,
  settled,
  startReply,
  stopReply,
  streamMessage,
  streamTarget,
  ThreadError,
  type Quote,
  type StreamEvent,
} from "./threads.ts";

const stamp = randomUUID().slice(0, 8);
const alice = createUser({ email: `a${stamp}@t.local`, name: "Alice", password: "password1", role: "owner" });
const bob = createUser({ email: `b${stamp}@t.local`, name: "Bob", password: "password1", role: "member" });

/** A model the test drives by hand: push() writes text, finish() ends the reply. */
function manualModel() {
  let req!: GenerateRequest;
  let finish!: (text?: string) => void;
  let fail!: (err: Error) => void;
  let started!: () => void;
  const ready = new Promise<void>((r) => (started = r));
  let out = "";
  const generate = (r: GenerateRequest) =>
    new Promise<string>((resolve, reject) => {
      req = r;
      finish = (text) => resolve(text ?? out);
      fail = reject;
      r.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      started();
    });
  return {
    generate,
    ready,
    get req() {
      return req;
    },
    push(t: string) {
      out += t;
      req.onDelta(t);
    },
    finish: (text?: string) => finish(text),
    fail: (err: Error) => fail(err),
  };
}

async function collect(it: AsyncGenerator<StreamEvent>): Promise<{ text: string; end?: StreamEvent }> {
  let text = "";
  for await (const ev of it) {
    if (ev.type === "delta") text += ev.text;
    if (ev.type === "end") return { text, end: ev };
  }
  return { text };
}

async function collect2(it: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const ev of it) out.push(ev);
  return out;
}

it("sends the text selected in a page ahead of the question, until the page is hidden from AI", async () => {
  const page = createPage({ title: "Plans", userId: alice.id, parentId: null });
  const t = createThread(alice.id);
  const ask = async (content: string, quote?: Quote) => {
    const model = manualModel();
    const sent = startReply({ userId: alice.id, threadId: t.id, content, quote, system: "", generate: model.generate });
    await model.ready;
    const seen = model.req.messages.map((m) => m.content);
    model.finish("ok");
    await settled(t.id);
    return { sent, seen };
  };
  const quote = { pageId: page.id, blockId: "b1", text: "Ship in March" };
  const first = await ask("Is this late?", quote);
  expect(first.sent.userMessage).toMatchObject({ content: "Is this late?", quote });
  expect(first.seen).toEqual([`<selection page="${page.id}" title="Plans">\nShip in March\n</selection>\n\nIs this late?`]);
  expect(listThreads(alice.id).find((x) => x.id === t.id)!.title).toBe("Is this late?");

  db.prepare("UPDATE pages SET ai_locked = 1 WHERE id = ?").run(page.id);
  const later = await ask("And now?");
  expect(later.seen[0]).not.toContain("March");
  expect(later.seen[0]).toContain("Is this late?");
  expect(later.seen.at(-1)).toBe("And now?");
});

describe("thread access", () => {
  it("only the owner can list, read, rename, stream, stop or delete a thread", () => {
    const t = createThread(alice.id, { title: "Mine" });
    expect(listThreads(alice.id).some((x) => x.id === t.id)).toBe(true);
    expect(listThreads(bob.id).some((x) => x.id === t.id)).toBe(false);
    expect(getThread(bob.id, t.id)).toBeUndefined();
    expect(renameThread(bob.id, t.id, "Hijacked")).toBe(false);
    expect(streamTarget(bob.id, t.id)).toBeUndefined();
    expect(stopReply(bob.id, t.id)).toBe(false);
    expect(deleteThread(bob.id, t.id)).toBe(false);
    expect(() => startReply({ userId: bob.id, threadId: t.id, content: "hi", system: "" })).toThrow(ThreadError);
    expect(getThread(alice.id, t.id)?.thread.title).toBe("Mine");
    expect(deleteThread(alice.id, t.id)).toBe(true);
    expect(getThread(alice.id, t.id)).toBeUndefined();
  });

  it("titles a thread from its first message and keeps the history server-side", async () => {
    const t = createThread(alice.id);
    const m = manualModel();
    startReply({ userId: alice.id, threadId: t.id, content: "  What is   Kestra?  ", system: "sys", generate: m.generate });
    await m.ready;
    expect(m.req.messages).toEqual([{ role: "user", content: "What is   Kestra?" }]);
    m.push("A workspace.");
    m.finish();
    await settled(t.id);
    const m2 = manualModel();
    startReply({ userId: alice.id, threadId: t.id, content: "More", system: "sys", generate: m2.generate });
    await m2.ready;
    expect(m2.req.messages).toEqual([
      { role: "user", content: "What is   Kestra?" },
      { role: "assistant", content: "A workspace." },
      { role: "user", content: "More" },
    ]);
    m2.finish();
    await settled(t.id);
    expect(getThread(alice.id, t.id)?.thread.title).toBe("What is Kestra?");
  });
});

describe("streaming replies", () => {
  it("resuming from an offset returns exactly the missing text", async () => {
    const t = createThread(alice.id);
    const m = manualModel();
    const { reply } = startReply({ userId: alice.id, threadId: t.id, content: "Hi", system: "", generate: m.generate });
    expect(reply.status).toBe("streaming");
    await m.ready;
    m.push("Hello, ");
    m.push("wörld 🌍");

    // A reader that saw the first 4 characters, then dropped, reconnects at 4.
    const resumed = collect(streamMessage(reply.id, 4));
    await Promise.resolve();
    m.push(" and more.");
    m.finish();
    const { text, end } = await resumed;
    const full = "Hello, wörld 🌍 and more.";
    expect(text).toBe(full.slice(4));
    expect(end).toMatchObject({ type: "end", status: "done", offset: full.length });

    // After the fact, the same offsets still work from the stored row.
    expect((await collect(streamMessage(reply.id, 7))).text).toBe(full.slice(7));
    expect((await collect(streamMessage(reply.id, full.length))).text).toBe("");
    expect(getThread(alice.id, t.id)?.messages.at(-1)).toMatchObject({ content: full, status: "done" });
  });

  it("saves the workspace tools a reply used and streams them to readers", async () => {
    const t = createThread(alice.id);
    const m = manualModel();
    const tools = { user: alice, origin: "http://localhost", broadcast: () => {}, editDoc: async () => {} };
    const { reply } = startReply({ userId: alice.id, threadId: t.id, content: "Hi", system: "", generate: m.generate, tools });
    await m.ready;
    expect(m.req.workspace?.ctx.user.id).toBe(alice.id);
    const reading = (async () => {
      const seen: StreamEvent[] = [];
      for await (const ev of streamMessage(reply.id, 0)) {
        seen.push(ev);
        if (ev.type === "end") break;
      }
      return seen;
    })();
    await Promise.resolve();
    m.req.workspace!.onTool({ tool: "search_pages", label: "Searched pages", ok: true });
    m.push("Found it.");
    m.finish();
    const seen = await reading;
    expect(seen.find((e) => e.type === "steps")).toMatchObject({ steps: [{ label: "Searched pages" }] });
    await settled(t.id);
    expect(getThread(alice.id, t.id)?.messages.at(-1)?.steps).toEqual([
      { tool: "search_pages", label: "Searched pages", ok: true },
    ]);
    // A reader that reconnects later gets the steps first.
    expect((await collect2(streamMessage(reply.id, 0)))[0]).toMatchObject({ type: "steps" });
  });

  it("gives a reply no tools unless the caller passes them", async () => {
    const t = createThread(alice.id);
    const m = manualModel();
    startReply({ userId: alice.id, threadId: t.id, content: "Hi", system: "", generate: m.generate });
    await m.ready;
    expect(m.req.workspace).toBeUndefined();
    m.finish("ok");
    await settled(t.id);
  });

  it("a reader going away doesn't stop the reply", async () => {
    const t = createThread(alice.id);
    const m = manualModel();
    const { reply } = startReply({ userId: alice.id, threadId: t.id, content: "Hi", system: "", generate: m.generate });
    await m.ready;
    const controller = new AbortController();
    const reader = collect(streamMessage(reply.id, 0, controller.signal));
    m.push("part one");
    await new Promise((r) => setTimeout(r, 5));
    controller.abort(); // the tab closed
    await reader;
    m.push(", part two");
    m.finish();
    await settled(t.id);
    expect(getThread(alice.id, t.id)?.messages.at(-1)).toMatchObject({ content: "part one, part two", status: "done" });
  });

  it("stop ends the reply and keeps what was written", async () => {
    const t = createThread(alice.id);
    const m = manualModel();
    const { reply } = startReply({ userId: alice.id, threadId: t.id, content: "Hi", system: "", generate: m.generate });
    await m.ready;
    m.push("Partial");
    const reader = collect(streamMessage(reply.id, 0));
    expect(() => startReply({ userId: alice.id, threadId: t.id, content: "again", system: "" })).toThrow(/still answering/);
    expect(stopReply(alice.id, t.id)).toBe(true);
    expect(m.req.signal.aborted).toBe(true);
    await settled(t.id);
    const { text, end } = await reader;
    expect(text).toBe("Partial");
    expect(end).toMatchObject({ status: "stopped" });
    expect(getThread(alice.id, t.id)?.thread.streaming).toBe(false);
  });

  it("records a provider error on the message", async () => {
    const t = createThread(alice.id);
    const m = manualModel();
    const { reply } = startReply({ userId: alice.id, threadId: t.id, content: "Hi", system: "", generate: m.generate });
    await m.ready;
    m.fail(new Error("Your Claude plan's usage limit was reached."));
    await settled(t.id);
    const { end } = await collect(streamMessage(reply.id, 0));
    expect(end).toMatchObject({ status: "error", error: "Your Claude plan's usage limit was reached." });
  });

  it("deleting a thread stops its reply", async () => {
    const t = createThread(alice.id);
    const m = manualModel();
    startReply({ userId: alice.id, threadId: t.id, content: "Hi", system: "", generate: m.generate });
    await m.ready;
    expect(deleteThread(alice.id, t.id)).toBe(true);
    expect(m.req.signal.aborted).toBe(true);
    await settled(t.id);
    expect(db.prepare("SELECT COUNT(*) AS n FROM ai_messages WHERE thread_id = ?").get(t.id)).toEqual({ n: 0 });
  });
});

describe("startup", () => {
  it("marks replies left streaming by a previous process as interrupted", async () => {
    const t = createThread(alice.id);
    const now = Date.now();
    const id = randomUUID();
    db.prepare(
      "INSERT INTO ai_messages (id, thread_id, seq, role, content, status, created_at, updated_at) VALUES (?, ?, 1, 'assistant', 'half a', 'streaming', ?, ?)",
    ).run(id, t.id, now, now);
    // Before the sweep, readers already see it as interrupted rather than waiting forever.
    expect((await collect(streamMessage(id, 0))).end).toMatchObject({ status: "interrupted" });
    expect(markInterrupted()).toBeGreaterThanOrEqual(1);
    expect(db.prepare("SELECT status, content FROM ai_messages WHERE id = ?").get(id)).toEqual({
      status: "interrupted",
      content: "half a",
    });
  });

  it("leaves a reply that is still live alone", async () => {
    const t = createThread(alice.id);
    const m = manualModel();
    const { reply } = startReply({ userId: alice.id, threadId: t.id, content: "Hi", system: "", generate: m.generate });
    await m.ready;
    markInterrupted();
    expect(getThread(alice.id, t.id)?.messages.find((x) => x.id === reply.id)?.status).toBe("streaming");
    m.finish("ok");
    await settled(t.id);
    expect(getThread(alice.id, t.id)?.messages.find((x) => x.id === reply.id)).toMatchObject({ status: "done", content: "ok" });
  });

  it("imports chats saved by older builds once", () => {
    setSetting("ai_threads_imported", null);
    const id = randomUUID();
    db.prepare("INSERT INTO chats (id, user_id, title, messages, updated_at) VALUES (?, ?, ?, ?, ?)").run(
      id,
      bob.id,
      "Old chat",
      JSON.stringify([
        { role: "user", content: "q" },
        { role: "assistant", content: "a" },
      ]),
      1000,
    );
    expect(importLegacyChats()).toBeGreaterThanOrEqual(1);
    const got = getThread(bob.id, id);
    expect(got?.thread.title).toBe("Old chat");
    expect(got?.messages.map((m) => [m.role, m.content, m.status])).toEqual([
      ["user", "q", "done"],
      ["assistant", "a", "done"],
    ]);
    deleteThread(bob.id, id);
    expect(importLegacyChats()).toBe(0); // already imported: a deleted thread stays deleted
    expect(getThread(bob.id, id)).toBeUndefined();
  });
});
