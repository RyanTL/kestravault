import { arch, platform } from "node:os";
import { getSetting, setSetting } from "./db.ts";
import type { Endpoint } from "./openai-compat.ts";

// ── Grok on your SuperGrok / X Premium plan ──────────────────────────────────
// Signs in the way xAI's Grok CLI does: an OAuth 2.0 device code. The owner
// opens accounts.x.ai on any device and enters a short code, so it works on a
// headless server. Chat then goes through the endpoint the Grok CLI uses and
// counts against the plan instead of an API bill.
//
// This isn't an API xAI documents for other apps. It may refuse some plans
// (403) or change without notice; an xAI API key keeps working either way.

const ISSUER = "https://auth.x.ai";
const DEVICE_CODE_URL = `${ISSUER}/oauth2/device/code`;
const TOKEN_URL = `${ISSUER}/oauth2/token`;
const CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828"; // the Grok CLI's public client
const SCOPE = "openid profile email offline_access grok-cli:access api:access";
export const GROK_PLAN_BASE = "https://cli-chat-proxy.grok.com/v1";

const SETTING = "xai_oauth";
const REFRESH_EARLY_MS = 5 * 60_000;
export const RELOGIN = "Your Grok sign-in expired. Sign in again in Settings → AI → Models.";

interface PlanCredentials {
  access: string;
  refresh: string;
  /** Epoch ms when `access` expires. */
  expires: number;
  email?: string;
}

function saved(): PlanCredentials | undefined {
  const raw = getSetting(SETTING);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as PlanCredentials;
  } catch {
    return undefined;
  }
}

function save(c: PlanCredentials | null) {
  setSetting(SETTING, c && JSON.stringify(c));
}

export const hasGrokPlan = () => !!saved();

// ── Client version ───────────────────────────────────────────────────────────
// The endpoint turns away Grok CLI versions it no longer admits, so send the
// current one from xAI's release pointer, checked at most once a day.

const VERSION_URL = "https://x.ai/cli/stable";
const VERSION_RE = /^\d+\.\d+\.\d+(-[\w.]+)?$/;
const version = { value: "1.0.62", checkedAt: 0 };

/** Compares "X.Y.Z" versions numerically; a suffix doesn't count. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split("-")[0]!.split(".").map(Number);
  const pb = b.split("-")[0]!.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

function clientVersion(): string {
  if (Date.now() - version.checkedAt > 24 * 60 * 60_000) {
    version.checkedAt = Date.now();
    void fetch(VERSION_URL, { signal: AbortSignal.timeout(5_000) })
      .then((r) => (r.ok ? r.text() : ""))
      .then((t) => {
        const v = t.trim();
        if (VERSION_RE.test(v) && compareVersions(v, version.value) > 0) version.value = v;
      })
      .catch(() => {});
  }
  return version.value;
}

/** The identity headers the Grok CLI sends; `model` routes a chat request. */
export function planHeaders(model?: string): Record<string, string> {
  const v = clientVersion();
  const os = platform() === "darwin" ? "macos" : platform() === "win32" ? "windows" : platform();
  const cpu = arch() === "arm64" ? "aarch64" : arch() === "x64" ? "x86_64" : arch();
  return {
    "User-Agent": `grok-shell/${v} (${os}; ${cpu})`,
    "x-grok-client-identifier": "grok-shell",
    "x-grok-client-version": v,
    "x-grok-client-mode": "interactive",
    "X-XAI-Token-Auth": "xai-grok-cli",
    "x-authenticateresponse": "authenticate-response",
    ...(model ? { "x-grok-model-override": model } : {}),
  };
}

// ── Tokens ───────────────────────────────────────────────────────────────────

async function postForm(url: string, form: Record<string, string>, signal?: AbortSignal) {
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      "x-grok-client-version": clientVersion(),
      "x-grok-client-surface": "cli",
    },
    body: new URLSearchParams(form),
    signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
  });
}

/** The email in an id_token, for showing who's signed in. Display only, so it isn't verified. */
export function emailFromIdToken(idToken: unknown): string | undefined {
  if (typeof idToken !== "string") return undefined;
  try {
    const payload = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString()) as { email?: unknown };
    return typeof payload.email === "string" ? payload.email : undefined;
  } catch {
    return undefined;
  }
}

function credentialsFrom(body: Record<string, unknown>, previous?: PlanCredentials): PlanCredentials {
  const access = typeof body.access_token === "string" ? body.access_token : "";
  const refresh = typeof body.refresh_token === "string" ? body.refresh_token : previous?.refresh;
  if (!access || !refresh) throw new Error("xAI's sign-in didn't return a usable token. Try signing in again.");
  const expiresIn = Number(body.expires_in) || 3600;
  return {
    access,
    refresh,
    expires: Date.now() + expiresIn * 1000,
    email: emailFromIdToken(body.id_token) ?? previous?.email,
  };
}

let refreshing: Promise<string> | null = null;

/** A current access token for the plan, refreshed when it's about to expire. */
export async function grokPlanToken(): Promise<string | undefined> {
  const c = saved();
  if (!c) return undefined;
  if (c.expires - Date.now() > REFRESH_EARLY_MS) return c.access;
  return (refreshing ??= refresh(c).finally(() => (refreshing = null)));
}

async function refresh(c: PlanCredentials): Promise<string> {
  let res: Response;
  try {
    res = await postForm(TOKEN_URL, { grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: c.refresh });
  } catch {
    if (c.expires > Date.now()) return c.access;
    throw new Error("Couldn't reach xAI to renew the Grok sign-in. Check the server's internet connection.");
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    // A revoked or expired refresh token can't recover; anything else may be a blip.
    if (body.error === "invalid_grant" || body.error === "invalid_client") {
      save(null);
      throw new Error(RELOGIN);
    }
    if (c.expires > Date.now()) return c.access;
    throw new Error(`Couldn't renew the Grok sign-in (${String(body.error ?? res.status)}). Try again shortly.`);
  }
  const next = credentialsFrom(body, c);
  save(next);
  return next.access;
}

export async function grokPlanEndpoint(): Promise<Endpoint | undefined> {
  const token = await grokPlanToken();
  return token ? { name: "Grok", base: GROK_PLAN_BASE, token, headers: planHeaders, api: "responses", plan: true } : undefined;
}

// ── Device-code sign-in ──────────────────────────────────────────────────────
// One sign-in at a time, held in memory: the browser polls for its state.

interface Pending {
  code: string;
  url: string;
  expiresAt: number;
  controller: AbortController;
}
let pending: Pending | null = null;
let lastError: string | null = null;

export interface GrokLoginState {
  signedIn: boolean;
  account?: string;
  pending?: { code: string; url: string; expiresAt: number };
  error?: string;
}

export function grokLoginState(): GrokLoginState {
  const c = saved();
  return {
    signedIn: !!c,
    account: c?.email,
    pending: pending ? { code: pending.code, url: pending.url, expiresAt: pending.expiresAt } : undefined,
    error: lastError ?? undefined,
  };
}

/** Asks xAI for a code, then waits in the background for the owner to approve it. */
export async function startGrokLogin(): Promise<GrokLoginState> {
  pending?.controller.abort();
  pending = null;
  lastError = null;

  const res = await postForm(DEVICE_CODE_URL, { client_id: CLIENT_ID, scope: SCOPE, referrer: "grok-build" }).catch(() => {
    throw new Error("Couldn't reach xAI. Check the server's internet connection.");
  });
  const device = (await res.json().catch(() => ({}))) as {
    device_code?: string;
    user_code?: string;
    verification_uri?: string;
    verification_uri_complete?: string;
    expires_in?: number;
    interval?: number;
    error?: string;
  };
  if (!res.ok || !device.device_code || !device.user_code)
    throw new Error(`xAI didn't start the sign-in (${device.error ?? res.status}). Try again shortly.`);

  const expiresAt = Date.now() + Math.max(60, device.expires_in ?? 600) * 1000;
  const mine: Pending = {
    code: device.user_code,
    url: device.verification_uri_complete ?? device.verification_uri ?? "https://accounts.x.ai/oauth2/device",
    expiresAt,
    controller: new AbortController(),
  };
  pending = mine;
  void poll(mine, device.device_code, Math.max(1, device.interval ?? 5))
    .then(save)
    .catch((err: Error) => {
      if (!mine.controller.signal.aborted) lastError = err.message;
    })
    .finally(() => {
      if (pending === mine) pending = null;
    });
  return grokLoginState();
}

async function poll(p: Pending, deviceCode: string, interval: number): Promise<PlanCredentials> {
  const { signal } = p.controller;
  for (;;) {
    await new Promise((r) => setTimeout(r, interval * 1000));
    if (signal.aborted) throw new Error("Sign-in cancelled.");
    if (Date.now() > p.expiresAt) throw new Error("The code expired before it was approved. Start the sign-in again.");

    const res = await postForm(
      TOKEN_URL,
      { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: deviceCode, client_id: CLIENT_ID },
      signal,
    ).catch(() => null);
    if (!res) continue; // offline for a moment; the code is still good
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return credentialsFrom(body);
    switch (body.error) {
      case "authorization_pending":
        continue;
      case "slow_down":
        interval += 5;
        continue;
      case "access_denied":
        throw new Error("The sign-in was declined on xAI.");
      case "expired_token":
        throw new Error("The code expired before it was approved. Start the sign-in again.");
      default:
        throw new Error(`xAI's sign-in failed (${String(body.error ?? res.status)}).`);
    }
  }
}

/** Cancels a sign-in in progress and forgets the saved one. */
export function grokSignOut() {
  pending?.controller.abort();
  pending = null;
  lastError = null;
  save(null);
}
