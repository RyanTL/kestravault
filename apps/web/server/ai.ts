import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { query, type Options, type SDKMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { type AttachmentData, base64, textFileBlock } from "./attachments.ts";
import { type WorkspaceTools, runAssistantTool, workspaceToolOptions } from "./ai-tools.ts";
import { DATA_DIR, getSetting } from "./db.ts";
import { TOOLS_GUIDE } from "./prompts.ts";
import { skillsGuide } from "./skills.ts";
import { grokPlanEndpoint, hasGrokPlan } from "./grok-plan.ts";
import {
  type Endpoint,
  generateWith,
  KEY_PROVIDERS,
  keyEndpoint,
  listModels,
  modelLabel,
  type KeyProvider,
} from "./openai-compat.ts";

// ── Claude on your subscription ──────────────────────────────────────────────
// The AI runs through the Claude Agent SDK, which is Claude Code's engine. On a
// desktop it reuses the `claude /login` session; on a headless server you give
// it a long-lived subscription token instead:
//
//     claude setup-token        # on any machine where you're logged in to Pro/Max
//
// and paste the printed token into Settings → AI → Models (or set
// CLAUDE_CODE_OAUTH_TOKEN). Usage then counts against your Claude plan, not a
// pay-as-you-go API key. An ANTHROPIC_API_KEY is still accepted as a fallback.
//
// ChatGPT (OpenAI) and Grok (xAI) can be connected too, with API keys — see
// openai-compat.ts — and Grok also with a SuperGrok plan sign-in, which wins
// over a key so the plan is used before any API bill (grok-plan.ts). Their
// model ids carry a prefix ("openai:…", "xai:…");
// Claude's stay bare ("sonnet") so saved preferences keep working.
//
// Every call is a stateless text generation with every built-in tool disabled
// — the model can't touch the server's filesystem or shell. The chat can also
// hand Claude the workspace's own page tools (ai-tools.ts), which act as the
// person chatting; other providers stay text-only.

export type AiProvider = "claude" | KeyProvider;
export type AiModel = string;
export interface AiModelInfo {
  id: AiModel;
  label: string;
  provider: AiProvider;
  /** Reasoning-effort levels the model takes, lowest first; absent when it has none to pick. */
  efforts?: AiEffort[];
}
/** How hard Claude thinks before answering (the Agent SDK's `effort`). */
export type AiEffort = "low" | "medium" | "high" | "xhigh" | "max";
export const AI_EFFORTS: AiEffort[] = ["low", "medium", "high", "xhigh", "max"];
export const asEffort = (v: unknown): AiEffort | undefined =>
  AI_EFFORTS.includes(v as AiEffort) ? (v as AiEffort) : undefined;
/** Used until Claude Code says which model each alias is (and if it can't be asked). */
const CLAUDE_MODELS: AiModelInfo[] = [
  { id: "sonnet", label: "Claude Sonnet", provider: "claude", efforts: ["low", "medium", "high", "max"] },
  { id: "opus", label: "Claude Opus", provider: "claude", efforts: ["low", "medium", "high", "max"] },
  { id: "haiku", label: "Claude Haiku", provider: "claude" },
];

// The aliases ("sonnet") follow Anthropic's newest models, so which version
// each one is, and the effort levels it takes, come from Claude Code itself.
// Asking costs no tokens: it only starts the engine. Cached for an hour.
let claudeCatalog: { at: number; models: AiModelInfo[] } | null = null;
let claudeAsking: Promise<AiModelInfo[]> | null = null;
const CATALOG_MS = 60 * 60_000;

/**
 * The model's name with its version, as Claude Code reports it: "Opus 5.5" as
 * the display name (newer engines) or leading the description ("Opus 4.8 ·
 * Best for…", older ones) → "Claude Opus 5.5". Falls back to the static label.
 */
export function claudeLabel(info: { displayName?: string; description?: string }, fallback: string): string {
  const versioned = (name: string | undefined) => !!name && /\d/.test(name) && name.length < 40;
  const fromDescription = info.description?.split("·")[0]?.trim();
  const name = versioned(info.displayName) ? info.displayName : versioned(fromDescription) ? fromDescription : undefined;
  return name ? `Claude ${name.trim()}` : fallback;
}

async function claudeModels(): Promise<AiModelInfo[]> {
  if (process.env.KV_AI_MOCK === "1") return CLAUDE_MODELS;
  if (claudeCatalog && Date.now() - claudeCatalog.at < CATALOG_MS) return claudeCatalog.models;
  claudeAsking ??= (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    // A prompt that never sends anything: we only want the engine's model list.
    // eslint-disable-next-line require-yield
    async function* idle(): AsyncIterable<SDKUserMessage> {
      await new Promise((r) => controller.signal.addEventListener("abort", r, { once: true }));
    }
    try {
      const q = query({
        prompt: idle(),
        options: {
          pathToClaudeCodeExecutable: claudeExecutable(),
          tools: [],
          settingSources: [],
          cwd: CLAUDE_HOME,
          env: childEnv(),
          abortController: controller,
        },
      });
      const found = await q.supportedModels();
      const models = CLAUDE_MODELS.map((m) => {
        const info = found.find((f) => f.value === m.id);
        if (!info) return m;
        const efforts = (info.supportedEffortLevels ?? []).filter((e): e is AiEffort => AI_EFFORTS.includes(e));
        return { ...m, label: claudeLabel(info, m.label), efforts: efforts.length ? efforts : undefined };
      });
      claudeCatalog = { at: Date.now(), models };
      return models;
    } catch {
      // Offline or signed out: names without versions, and ask again in a few minutes, not on every message.
      const models = claudeCatalog?.models ?? CLAUDE_MODELS;
      claudeCatalog = { at: Date.now() - CATALOG_MS + 5 * 60_000, models };
      return models;
    } finally {
      clearTimeout(timer);
      controller.abort();
      claudeAsking = null;
    }
  })();
  return claudeAsking;
}

const KEY_ENV: Record<KeyProvider, string> = { openai: "OPENAI_API_KEY", xai: "XAI_API_KEY" };
export const keySetting = (p: KeyProvider) => `${p}_api_key`;
export const isKeyProvider = (p: unknown): p is KeyProvider => typeof p === "string" && p in KEY_PROVIDERS;
export const keyFromEnv = (p: KeyProvider) => !!process.env[KEY_ENV[p]];

/** The API key for ChatGPT or Grok: the one saved in Settings, else the env var. */
export function providerKey(p: KeyProvider): string | undefined {
  return getSetting(keySetting(p)) ?? (process.env[KEY_ENV[p]] || undefined);
}

/** Where a provider's requests go: Grok's plan sign-in first, else the API key. */
async function providerEndpoint(p: KeyProvider): Promise<Endpoint | undefined> {
  if (p === "xai" && hasGrokPlan()) return grokPlanEndpoint();
  const key = providerKey(p);
  return key ? keyEndpoint(p, key) : undefined;
}

/**
 * Every model the server can use right now. Claude is listed when it has
 * credentials — or when nothing else is connected, since `claude /login` on
 * the host may still work.
 */
export async function aiModels(): Promise<AiModelInfo[]> {
  const out: AiModelInfo[] = [];
  for (const p of ["openai", "xai"] as const) {
    const ep = await providerEndpoint(p).catch(() => undefined);
    if (!ep) continue;
    const ids = await listModels(p, ep).catch(() => [] as string[]);
    out.push(...ids.map((id) => ({ id: `${p}:${id}`, label: modelLabel(id), provider: p })));
  }
  return aiAuth().mode !== "cli" || !out.length ? [...(await claudeModels()), ...out] : out;
}

/** The requested model if it's usable, else the first one that is. */
async function resolveModel(requested: string | undefined): Promise<AiModelInfo> {
  const models = await aiModels();
  return models.find((m) => m.id === requested) ?? models[0] ?? CLAUDE_MODELS[0]!;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  /** Images, PDFs and text files the user added (chat threads only). */
  attachments?: AttachmentData[];
  /** What an earlier reply did in the workspace (ai-memory.ts), shown to a model that has the workspace tools. */
  actions?: string;
}

const CLAUDE_HOME = join(DATA_DIR, "claude-home");
mkdirSync(CLAUDE_HOME, { recursive: true });

export function aiAuth(): { mode: "subscription" | "api" | "cli"; token?: string } {
  const token = getSetting("claude_oauth_token") ?? process.env.CLAUDE_CODE_OAUTH_TOKEN;
  if (token) return { mode: "subscription", token };
  if (process.env.ANTHROPIC_API_KEY) return { mode: "api" };
  return { mode: "cli" }; // fall back to whatever `claude /login` left in HOME
}

// Variables that would silently reroute the subscription path to another
// endpoint or billing account.
const REROUTE_ENV = [
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_CUSTOM_HEADERS",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
];

function childEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  const auth = aiAuth();
  for (const k of REROUTE_ENV) delete env[k];
  if (auth.mode === "subscription") {
    delete env.ANTHROPIC_API_KEY; // never bill the API when a plan token is set
    env.CLAUDE_CODE_OAUTH_TOKEN = auth.token;
  }
  // Only use the server's own HOME when no explicit credentials are configured,
  // so `claude /login` on the host keeps working in dev.
  if (auth.mode !== "cli") env.HOME = CLAUDE_HOME;
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  return env;
}

// The desktop app doesn't ship the Agent SDK's own copy of Claude Code (over
// 200 MB); it sets KV_CLAUDE_PATH to this computer's install ("" when it found
// none) and the AI runs that. Unset, as on a server, the SDK uses its bundled
// binary. Checked per request, so installing Claude Code needs no restart.
function claudeExecutable(): string | undefined {
  const configured = process.env.KV_CLAUDE_PATH;
  if (configured === undefined) return undefined;
  const home = homedir();
  const found = [
    configured,
    join(home, ".local/bin/claude"),
    join(home, ".claude/local/claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
  ].find((p) => p && existsSync(p));
  if (!found) throw new Error(NO_CLAUDE_CODE);
  return found;
}

const NO_CLAUDE_CODE =
  "Claude Code isn't installed on this computer. Install it from claude.com/claude-code, run `claude /login` in a terminal, then try again.";

/** One turn of the transcript, an earlier reply's actions right after its text. */
const turnText = (m: ChatMessage) =>
  `${m.role === "user" ? "User" : "Assistant"}: ${[m.content, m.actions].filter(Boolean).join("\n\n")}`;

export function composePrompt(messages: ChatMessage[]): string {
  if (messages.length === 1 && messages[0]?.role === "user") return messages[0].content;
  const transcript = messages.map(turnText).join("\n\n");
  return `Continue this conversation. Reply only as the assistant's next turn.\n\n${transcript}\n\nAssistant:`;
}

type ContentBlock = Exclude<SDKUserMessage["message"]["content"], string>[number];

function attachmentBlock(a: AttachmentData): ContentBlock {
  if (a.kind === "image")
    return {
      type: "image",
      source: { type: "base64", media_type: a.mime as "image/png", data: base64(a.data) },
    };
  if (a.kind === "pdf")
    return { type: "document", title: a.name, source: { type: "base64", media_type: "application/pdf", data: base64(a.data) } };
  return { type: "text", text: textFileBlock(a) };
}

/**
 * The same transcript as composePrompt, as content blocks with each turn's
 * files right after its text, so Claude sees images and PDFs. Only used when
 * the conversation has files: plain text keeps the simpler string prompt.
 */
export function composeBlocks(messages: ChatMessage[]): ContentBlock[] {
  const single = messages.length === 1 && messages[0]?.role === "user";
  const blocks: ContentBlock[] = single
    ? []
    : [{ type: "text", text: "Continue this conversation. Reply only as the assistant's next turn." }];
  for (const m of messages) {
    const text = single ? m.content : turnText(m);
    if (text.trim()) blocks.push({ type: "text", text });
    for (const a of m.attachments ?? []) blocks.push(attachmentBlock(a));
  }
  if (!single) blocks.push({ type: "text", text: "Assistant:" });
  return blocks;
}

async function* userTurn(content: ContentBlock[]): AsyncIterable<SDKUserMessage> {
  yield { type: "user", message: { role: "user", content }, parent_tool_use_id: null };
}

export interface GenerateRequest {
  system: string;
  messages: ChatMessage[];
  model?: AiModel;
  /** Claude only, and only for models that list it in `efforts`; others ignore it. */
  effort?: AiEffort;
  signal: AbortSignal;
  onDelta: (text: string) => void;
  /** Let Claude search, read and edit the workspace as this user. Other providers ignore it (text only). */
  workspace?: WorkspaceTools;
  /** Claude only: stop once the work would have cost this much at API prices, in dollars. */
  maxSpend?: number;
  /** What the answer took, when the provider says. */
  onUsage?: (usage: { tokens: number; cost: number | null }) => void;
}

export async function generate(req: GenerateRequest): Promise<string> {
  if (process.env.KV_AI_MOCK === "1") return mockGenerate(req);
  const model = await resolveModel(req.model);
  if (model.provider === "claude")
    return generateClaude({ ...req, model: model.id, effort: req.effort && model.efforts?.includes(req.effort) ? req.effort : undefined });
  const ep = await providerEndpoint(model.provider);
  if (!ep) throw new Error("That AI provider isn't connected. Connect it in Settings → AI → Models.");
  // A reply that only used tools has no text to send to a model that sees text only.
  const messages = req.messages.filter((m) => m.content.trim() || m.attachments?.length);
  return generateWith(ep, model.id.slice(model.provider.length + 1), { ...req, messages });
}

async function generateClaude(req: GenerateRequest): Promise<string> {
  const controller = new AbortController();
  req.signal.addEventListener("abort", () => controller.abort(), { once: true });
  let stderr = "";
  let out = "";
  let afterTool = false; // text after a tool call starts a new paragraph
  const options: Options = {
    pathToClaudeCodeExecutable: claudeExecutable(),
    model: req.model ?? "sonnet",
    ...(req.effort ? { effort: req.effort } : {}),
    systemPrompt: req.workspace ? [req.system, TOOLS_GUIDE, skillsGuide(req.workspace.ctx.user.id)].filter(Boolean).join("\n\n") : req.system,
    tools: [], // text only — no Bash/Read/Write/etc. on the server
    disallowedTools: ["Bash", "Edit", "Write", "Read", "WebFetch", "WebSearch", "Glob", "Grep"],
    maxTurns: 2,
    settingSources: [],
    includePartialMessages: true,
    cwd: CLAUDE_HOME,
    abortController: controller,
    env: childEnv(),
    stderr: (d) => {
      stderr += d;
    },
    // The workspace's page tools and nothing else; see ai-tools.ts.
    ...(req.workspace ? workspaceToolOptions(req.workspace) : {}),
    ...(req.maxSpend ? { maxBudgetUsd: req.maxSpend } : {}),
  };

  const hasFiles = req.messages.some((m) => m.attachments?.length);
  const prompt = hasFiles ? userTurn(composeBlocks(req.messages)) : composePrompt(req.messages);
  for await (const msg of query({ prompt, options }) as AsyncIterable<SDKMessage>) {
    if (msg.type === "stream_event") {
      const ev = msg.event;
      if (ev.type === "content_block_start" && ev.content_block.type === "tool_use") afterTool = true;
      else if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
        const text = afterTool && out && !out.endsWith("\n\n") ? `\n\n${ev.delta.text}` : ev.delta.text;
        afterTool = false;
        out += text;
        req.onDelta(text);
      }
    } else if (msg.type === "assistant" && msg.error) {
      throw new Error(explainError(String(msg.error), stderr));
    } else if (msg.type === "result") {
      const u = msg.usage;
      const tokens = (u?.input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0) + (u?.output_tokens ?? 0);
      req.onUsage?.({ tokens, cost: msg.total_cost_usd ?? null });
      if (msg.subtype !== "success") {
        if (!out) throw new Error(explainError(("result" in msg && String(msg.result)) || msg.subtype, stderr));
      } else if (!out && msg.result) {
        out = msg.result;
        req.onDelta(msg.result);
      }
    }
  }
  return out;
}

function explainError(raw: string, stderr: string): string {
  const all = `${raw}\n${stderr}`.toLowerCase();
  if (all.includes("executable not found") || all.includes("native binary not found")) return NO_CLAUDE_CODE;
  if (all.includes("authentication") || all.includes("login") || all.includes("oauth") || all.includes("401"))
    // In "cli" mode we rely on this computer's `claude /login`, which can expire.
    return aiAuth().mode === "cli"
      ? "Claude isn't connected: this computer's Claude Code login is missing or expired. Run `claude /login` in a terminal, or paste a long-lived token from `claude setup-token` in Settings → AI → Models."
      : "Claude isn't connected. An admin can paste a subscription token in Settings → AI → Models (run `claude setup-token`).";
  if (all.includes("rate") || all.includes("429") || all.includes("usage limit"))
    return "Your Claude plan's usage limit was reached. Try again later or switch to a smaller model.";
  return raw || "The AI request failed.";
}

/** Checks one provider's connection. Keys are checked by listing models, which costs nothing. */
export async function aiStatus(provider: AiProvider): Promise<{ connected: boolean; mode: string; detail?: string }> {
  if (process.env.KV_AI_MOCK === "1") return { connected: true, mode: "mock" };
  if (isKeyProvider(provider)) {
    const mode = provider === "xai" && hasGrokPlan() ? "plan" : "key";
    try {
      const ep = await providerEndpoint(provider);
      if (!ep)
        return {
          connected: false,
          mode,
          detail: provider === "xai" ? "Sign in with Grok or paste an API key." : "No API key saved yet.",
        };
      const ids = await listModels(provider, ep, true);
      return ids.length
        ? { connected: true, mode }
        : { connected: false, mode, detail: "Connected, but no chat models are available." };
    } catch (err) {
      return { connected: false, mode, detail: (err as Error).message };
    }
  }
  const auth = aiAuth();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    await generateClaude({
      system: "Reply with the single word: ok",
      messages: [{ role: "user", content: "ping" }],
      model: "haiku",
      signal: controller.signal,
      onDelta: () => {},
    });
    return { connected: true, mode: auth.mode };
  } catch (err) {
    return { connected: false, mode: auth.mode, detail: (err as Error).message };
  } finally {
    clearTimeout(timer);
  }
}

const mockHtml = (asked: string): string =>
  `\`\`\`html\n<!doctype html>\n<title>Counter</title>\n<style>button{height:36px;padding:0 14px;border:1px solid var(--kestra-border);border-radius:6px;background:var(--kestra-soft);color:inherit;font:inherit}</style>\n<p>${asked.split(": ").at(-1)!.replace(/[<>&]/g, "").slice(0, 200)}</p>\n<button id="add">Add one</button> <output id="n">0</output>\n<script>\nconst n = document.getElementById("n");\ndocument.getElementById("add").onclick = () => (n.value = +n.value + 1);\n</script>\n</html>\n\`\`\``;

// Dev/test only (KV_AI_MOCK=1): streams a canned answer so the editor flows can
// be exercised without a Claude connection. Never enabled by default.
async function mockGenerate(req: GenerateRequest): Promise<string> {
  req.onUsage?.({ tokens: 12_345, cost: 0.04 });
  const last = req.messages.at(-1)?.content ?? "";
  // With workspace tools, run one real search so the tool path can be tried too;
  // "edit <title>" (or "@Kestra AI edit <title>" in a comment) also adds a line to the first page found, to try undo.
  if (req.workspace) {
    const edit = /(?:^|@Kestra AI )edit\s+(.+)/i.exec(last.trim())?.[1];
    const found = await runAssistantTool("search_pages", { query: edit ?? (last.slice(0, 80) || "a") }, req.workspace);
    const first = found.ok ? (found.result as { results?: { id: string }[] }).results?.[0] : undefined;
    if (edit && first) {
      await new Promise((r) => setTimeout(r, 1500));
      await runAssistantTool("get_page", { page_id: first.id }, req.workspace);
      await new Promise((r) => setTimeout(r, 1500));
      await runAssistantTool("append_to_page", { page_id: first.id, markdown: "Added by Kestra AI (mock)." }, req.workspace);
    }
  }
  const selection = /<selection>\n([\s\S]*?)\n<\/selection>/.exec(last)?.[1];
  const files = req.messages.flatMap((m) => m.attachments ?? []);
  const text = /^(Make|Change) (this|the) block/m.test(last)
    ? mockHtml(last)
    : selection
    ? selection.toUpperCase()
    : files.length
      ? `I can see ${files.length} attachment${files.length === 1 ? "" : "s"}: ${files.map((f) => `${f.name} (${f.kind})`).join(", ")}.`
      : "## Draft from Kestra AI\n\n- First idea\n- Second idea\n- [ ] A task to follow up";
  let out = "";
  for (const chunk of text.match(/.{1,8}/gs) ?? []) {
    if (req.signal.aborted) break;
    await new Promise((r) => setTimeout(r, 15));
    out += chunk;
    req.onDelta(chunk);
  }
  return out;
}
