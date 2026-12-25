import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { GenerateRequest } from "./ai.ts";
import { composeBlocks } from "./ai.ts";
import { attachmentKind, attachmentsMeta, readAttachment, saveAttachment } from "./attachments.ts";
import { createUser } from "./auth.ts";
import { apiTurn } from "./openai-compat.ts";
import { createThread, deleteThread, getThread, settled, startReply } from "./threads.ts";

const stamp = randomUUID().slice(0, 8);
const alice = createUser({ email: `aa${stamp}@t.local`, name: "Alice", password: "password1", role: "owner" });
const bob = createUser({ email: `ab${stamp}@t.local`, name: "Bob", password: "password1", role: "member" });

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const text = (s: string) => new TextEncoder().encode(s);

describe("chat attachments", () => {
  it("accepts images, PDFs and text files by extension, and nothing else", () => {
    expect(attachmentKind("shot.PNG")).toEqual({ kind: "image", mime: "image/png" });
    expect(attachmentKind("doc.pdf")?.kind).toBe("pdf");
    expect(attachmentKind("notes.md")?.kind).toBe("text");
    expect(attachmentKind("app.tsx")?.kind).toBe("text");
    expect(attachmentKind("page.svg")).toBeNull();
    expect(attachmentKind("photo.heic")).toBeNull();
    expect(attachmentKind("evil.html", "image/png")?.kind).toBe("text"); // the extension wins
    expect(attachmentKind("blob", "image/webp")?.kind).toBe("image");
    expect(() => saveAttachment({ id: randomUUID(), userId: alice.id, name: "a.zip", data: text("x") })).toThrow(
      /images/,
    );
  });

  it("only the uploader can read or send an attachment", () => {
    const a = saveAttachment({ id: randomUUID(), userId: alice.id, name: "shot.png", data: PNG });
    expect(readAttachment(a.id, alice.id)?.data).toEqual(PNG);
    expect(readAttachment(a.id, bob.id)).toBeNull();
    expect(attachmentsMeta(bob.id, [a.id])).toEqual([]);
    expect(attachmentsMeta(alice.id, [a.id, a.id, randomUUID()])).toHaveLength(1);
  });

  it("hands the model each message's files, and removes them with the thread", async () => {
    const img = saveAttachment({ id: randomUUID(), userId: alice.id, name: "shot.png", data: PNG });
    const note = saveAttachment({ id: randomUUID(), userId: alice.id, name: "notes.txt", data: text("hello") });
    const t = createThread(alice.id);
    let seen: GenerateRequest | undefined;
    const generate = async (r: GenerateRequest) => {
      seen = r;
      return "ok";
    };
    startReply({ userId: alice.id, threadId: t.id, content: "", attachments: [img, note], system: "", generate });
    await settled(t.id);
    const files = seen!.messages[0]!.attachments!;
    expect(files.map((f) => [f.name, f.kind])).toEqual([
      ["shot.png", "image"],
      ["notes.txt", "text"],
    ]);
    const got = getThread(alice.id, t.id)!;
    expect(got.thread.title).toBe("shot.png, notes.txt");
    expect(got.messages[0]!.attachments.map((a) => a.id)).toEqual([img.id, note.id]);

    deleteThread(alice.id, t.id);
    expect(readAttachment(img.id, alice.id)).toBeNull();
  });

  it("turns files into content for Claude, OpenAI and xAI", () => {
    const img = { id: "1", name: "s.png", mime: "image/png", size: 7, kind: "image" as const, data: PNG };
    const pdf = { id: "2", name: "r.pdf", mime: "application/pdf", size: 3, kind: "pdf" as const, data: text("%PD") };
    const txt = { id: "3", name: "n.txt", mime: "text/plain", size: 2, kind: "text" as const, data: text("hi") };
    const msg = { role: "user" as const, content: "What's this?", attachments: [img, pdf, txt] };

    const blocks = composeBlocks([msg]);
    expect(blocks.map((b) => b.type)).toEqual(["text", "image", "document", "text"]);
    expect(blocks[3]).toEqual({ type: "text", text: '<file name="n.txt">\nhi\n</file>' });

    const responses = apiTurn(msg, "responses").content as { type: string }[];
    expect(responses.map((p) => p.type)).toEqual(["input_text", "input_image", "input_file", "input_text"]);
    const chat = apiTurn(msg, "chat").content as { type: string; image_url?: { url: string } }[];
    expect(chat.map((p) => p.type)).toEqual(["text", "image_url", "text", "text"]);
    expect(chat[1]!.image_url!.url.startsWith("data:image/png;base64,")).toBe(true);
    expect(apiTurn({ role: "assistant", content: "x" }, "chat")).toEqual({ role: "assistant", content: "x" });
  });
});
