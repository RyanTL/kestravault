import { describe, expect, it } from "vitest";
import { modelLabel, pickModels, sseData } from "./openai-compat.ts";

describe("model lists from OpenAI and xAI", () => {
  it("keeps chat models, newest first, and drops snapshots and non-text models", () => {
    const ids = pickModels("openai", [
      { id: "gpt-5.5", created: 10 },
      { id: "gpt-6.1-sol", created: 30 },
      { id: "gpt-6.1-sol-2026-10-01", created: 31 },
      { id: "gpt-realtime", created: 40 },
      { id: "gpt-image-2.5", created: 41 },
      { id: "text-embedding-3-large", created: 42 },
      { id: "whisper-1", created: 43 },
      { id: "o4-mini", created: 20 },
    ]);
    expect(ids).toEqual(["gpt-6.1-sol", "o4-mini", "gpt-5.5"]);
  });

  it("keeps Grok text models only", () => {
    const ids = pickModels("xai", [
      { id: "grok-4.7", created: 3 },
      { id: "grok-imagine-video-1.5", created: 4 },
      { id: "grok-4.3", created: 1 },
    ]);
    expect(ids).toEqual(["grok-4.7", "grok-4.3"]);
  });

  it("labels models the way the providers write them", () => {
    expect(modelLabel("gpt-6.1-sol")).toBe("GPT-6.1 Sol");
    expect(modelLabel("o4-mini")).toBe("o4 Mini");
    expect(modelLabel("grok-4.7")).toBe("Grok 4.7");
    expect(modelLabel("grok-4-1-fast")).toBe("Grok 4.1 Fast");
    expect(modelLabel("gpt-5-mini")).toBe("GPT-5 Mini");
    expect(modelLabel("grok-2-1212")).toBe("Grok 2 1212");
  });
});

describe("sseData", () => {
  it("yields each data payload, across chunk boundaries and CRLFs", async () => {
    const chunks = ['data: {"a":1}\r\n\r\nevent: x\ndata: {"b"', ':2}\n\ndata: [DONE]\n\n'];
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const s of chunks) c.enqueue(new TextEncoder().encode(s));
        c.close();
      },
    });
    const out: string[] = [];
    for await (const d of sseData(body)) out.push(d);
    expect(out).toEqual(['{"a":1}', '{"b":2}', "[DONE]"]);
  });
});
