import type { ChatMessage, GenerateRequest } from "./ai.ts";
import { base64, textFileBlock } from "./attachments.ts";

// ── ChatGPT (OpenAI) and Grok (xAI) over their HTTP APIs ─────────────────────
// These run on an API key the owner pastes in Settings (or OPENAI_API_KEY /
// XAI_API_KEY). Grok can also run on a SuperGrok plan sign-in (grok-plan.ts),
// which speaks the same Responses API at a different address. Models are
// listed live from each endpoint's /models so new releases show up without a
// code change.

export type KeyProvider = "openai" | "xai";

interface ProviderSpec {
  name: string;
  base: string;
  keyPrefix: string;
  /** Text models worth offering in a model picker. */
  keep: (id: string) => boolean;
}

export const KEY_PROVIDERS: Record<KeyProvider, ProviderSpec> = {
  openai: {
    name: "OpenAI",
    base: "https://api.openai.com/v1",
    keyPrefix: "sk-",
    keep: (id) =>
      /^(gpt-|o\d)/.test(id) &&
      !/(audio|realtime|transcribe|tts|image|search|embed|moderation|instruct|codex|oss|-\d{4}-\d{2}-\d{2}$|-\d{4}$)/.test(id),
  },
  xai: {
    name: "xAI",
    base: "https://api.x.ai/v1",
    keyPrefix: "xai-",
    keep: (id) => /^grok/.test(id) && !/(image|imagine|video|vision|embed)/.test(id),
  },
};

/** Where requests go and how they authenticate. */
export interface Endpoint {
  name: string;
  base: string;
  token: string;
  /** Extra headers; `model` is set on chat requests. */
  headers?: (model?: string) => Record<string, string>;
  /** OpenAI's newest models need the Responses API; xAI's public API uses Chat Completions. */
  api: "responses" | "chat";
  /** A plan sign-in rather than an API key, which changes the error advice. */
  plan?: boolean;
}

export function keyEndpoint(provider: KeyProvider, key: string): Endpoint {
  const { name, base } = KEY_PROVIDERS[provider];
  return { name, base, token: key, api: provider === "openai" ? "responses" : "chat" };
}

const MAX_MODELS = 6;

/** "gpt-6.1-sol" → "GPT-6.1 Sol", "grok-4.7" → "Grok 4.7". */
export function modelLabel(id: string): string {
  // "grok-4-1-fast" is version 4.1: a lone digit after a number is its minor version.
  const words = id.split("-").reduce<string[]>((out, w) => {
    const prev = out.at(-1);
    if (prev && /^\d+(\.\d+)?$/.test(prev) && !prev.includes(".") && /^\d$/.test(w)) out[out.length - 1] = `${prev}.${w}`;
    else out.push(w);
    return out;
  }, []);
  if (words[0] === "gpt" && words[1]) return ["GPT-" + words[1], ...words.slice(2).map(cap)].join(" ");
  return words.map(cap).join(" ");
}
const cap = (w: string) => (/^o\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1));

/** Newest text models first, capped so the picker stays short. */
export function pickModels(provider: KeyProvider, data: { id: string; created?: number }[]): string[] {
  return data
    .filter((m) => typeof m.id === "string" && KEY_PROVIDERS[provider].keep(m.id))
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
    .slice(0, MAX_MODELS)
    .map((m) => m.id);
}

// Keyed by endpoint: a Grok plan's base and token differ from a key's, and the
// token changes on every renewal, which is a cheap re-list.
const cache = new Map<string, { at: number; ids: string[] }>();
const CACHE_MS = 10 * 60_000;

/** The endpoint's chat models, or throws with a readable reason (bad key, offline…). */
export async function listModels(provider: KeyProvider, ep: Endpoint, fresh = false): Promise<string[]> {
  const cacheKey = `${ep.base} ${ep.token}`;
  const hit = cache.get(cacheKey);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.ids;
  const res = await fetch(`${ep.base}/models`, {
    headers: { ...ep.headers?.(), Authorization: `Bearer ${ep.token}` },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    throw new Error(`Couldn't reach ${ep.name}. Check the server's internet connection.`);
  });
  if (!res.ok) throw new Error(await explainHttp(ep, res));
  const body = (await res.json()) as { data?: { id: string; created?: number }[] };
  const ids = pickModels(provider, body.data ?? []);
  for (const [k, v] of cache) if (k.startsWith(`${ep.base} `) || Date.now() - v.at > CACHE_MS) cache.delete(k);
  cache.set(cacheKey, { at: Date.now(), ids });
  return ids;
}

async function explainHttp(ep: Endpoint, res: Response): Promise<string> {
  const { name } = ep;
  if (ep.plan && res.status === 401) return "Your Grok sign-in expired. Sign in again in Settings → AI → Models.";
  if (ep.plan && res.status === 403)
    return "xAI didn't allow this Grok plan to be used outside its own apps. Some plans aren't allowed yet; an xAI API key works instead.";
  if (ep.plan && res.status === 429) return "Your Grok plan's usage limit was reached. Try again later.";
  if (res.status === 401 || res.status === 403)
    return `${name} rejected the API key. Paste a new one in Settings → AI → Models.`;
  if (res.status === 429) return `${name} says you're over your rate limit or out of credits. Try again later.`;
  const text = await res.text().catch(() => "");
  let detail = text;
  try {
    const j = JSON.parse(text) as { error?: { message?: string } | string };
    detail = (typeof j.error === "string" ? j.error : j.error?.message) ?? text;
  } catch {
    // not JSON — keep the raw text
  }
  return `${name} error (${res.status})${detail ? `: ${detail.slice(0, 300)}` : ""}`;
}

/** Yields each SSE `data:` payload from a streaming response. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value.replace(/\r\n/g, "\n");
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const event = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = event
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (data) yield data;
    }
  }
}

/** The fields we read from either API's stream events. */
interface StreamEvent {
  type?: string;
  delta?: string;
  message?: string;
  response?: { error?: { message?: string } };
  error?: { message?: string } | string;
  choices?: { delta?: { content?: string } }[];
}

/**
 * One turn in the API's own shape. A user turn with files becomes a list of
 * parts: images as data URLs, PDFs as files (Responses API only; Chat
 * Completions gets a note instead), text files inline.
 */
export function apiTurn(m: ChatMessage, api: Endpoint["api"]): { role: string; content: unknown } {
  const files = m.role === "user" ? (m.attachments ?? []) : [];
  if (!files.length) return { role: m.role, content: m.content };
  const responses = api === "responses";
  const text = (t: string) => (responses ? { type: "input_text", text: t } : { type: "text", text: t });
  const parts: unknown[] = m.content.trim() ? [text(m.content)] : [];
  for (const a of files) {
    const url = `data:${a.mime};base64,${base64(a.data)}`;
    if (a.kind === "image")
      parts.push(responses ? { type: "input_image", image_url: url } : { type: "image_url", image_url: { url } });
    else if (a.kind === "pdf")
      parts.push(
        responses
          ? { type: "input_file", filename: a.name, file_data: url }
          : text(`(Attached PDF "${a.name}" — this model can't read PDFs here; say so if it matters.)`),
      );
    else parts.push(text(textFileBlock(a)));
  }
  return { role: m.role, content: parts };
}

/** Streams a reply over the endpoint's API. */
export async function generateWith(ep: Endpoint, model: string, req: GenerateRequest): Promise<string> {
  const turns = req.messages.map((m) => apiTurn(m, ep.api));
  const responses = ep.api === "responses";
  const [path, payload] = responses
    ? ["/responses", { model, instructions: req.system, input: turns, stream: true, ...(ep.plan ? { store: false } : {}) }]
    : ["/chat/completions", { model, messages: [{ role: "system", content: req.system }, ...turns], stream: true }];

  const res = await fetch(ep.base + path, {
    method: "POST",
    headers: { ...ep.headers?.(model), Authorization: `Bearer ${ep.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: req.signal,
  });
  if (!res.ok || !res.body) throw new Error(await explainHttp(ep, res));

  let out = "";
  for await (const data of sseData(res.body)) {
    if (data === "[DONE]") break;
    let ev: StreamEvent;
    try {
      ev = JSON.parse(data) as StreamEvent;
    } catch {
      continue;
    }
    let delta: string | undefined;
    if (responses) {
      if (ev.type === "response.output_text.delta") delta = ev.delta;
      else if (ev.type === "error" || ev.type === "response.failed")
        throw new Error(ev.message ?? ev.response?.error?.message ?? `${ep.name} couldn't finish the reply.`);
    } else {
      if (ev.error) throw new Error(typeof ev.error === "string" ? ev.error : (ev.error.message ?? `${ep.name} error`));
      delta = ev.choices?.[0]?.delta?.content;
    }
    if (delta) {
      out += delta;
      req.onDelta(delta);
    }
  }
  return out;
}
