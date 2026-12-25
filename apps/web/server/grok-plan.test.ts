import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSetting, setSetting } from "./db.ts";
import {
  compareVersions,
  emailFromIdToken,
  grokLoginState,
  grokPlanEndpoint,
  grokPlanToken,
  grokSignOut,
  planHeaders,
  RELOGIN,
  startGrokLogin,
} from "./grok-plan.ts";
import { generateWith } from "./openai-compat.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const idToken = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;

/** Routes fetch by URL; the version pointer answers with nothing. */
function mockFetch(routes: Record<string, (init: RequestInit) => Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      const route = Object.entries(routes).find(([k]) => url.startsWith(k));
      return route ? route[1](init) : new Response("", { status: 404 });
    }),
  );
  return calls;
}

beforeEach(() => grokSignOut());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Grok plan helpers", () => {
  it("compares CLI versions numerically", () => {
    expect(compareVersions("1.0.62", "1.0.9")).toBeGreaterThan(0);
    expect(compareVersions("1.1.0", "1.0.99")).toBeGreaterThan(0);
    expect(compareVersions("1.0.62-beta", "1.0.62")).toBe(0);
  });

  it("reads the email from an id_token, and nothing from junk", () => {
    expect(emailFromIdToken(idToken({ email: "ryan@example.com" }))).toBe("ryan@example.com");
    expect(emailFromIdToken("not-a-jwt")).toBeUndefined();
    expect(emailFromIdToken(undefined)).toBeUndefined();
  });

  it("routes chat to a model only when one is given", () => {
    expect(planHeaders()["x-grok-model-override"]).toBeUndefined();
    expect(planHeaders("grok-4.7")["x-grok-model-override"]).toBe("grok-4.7");
  });
});

describe("Sign in with Grok", () => {
  it("shows a code, waits for approval, then saves the sign-in", async () => {
    vi.useFakeTimers();
    let polls = 0;
    mockFetch({
      "https://auth.x.ai/oauth2/device/code": () =>
        json({
          device_code: "dev",
          user_code: "ABCD-1234",
          verification_uri: "https://accounts.x.ai/oauth2/device",
          verification_uri_complete: "https://accounts.x.ai/oauth2/device?user_code=ABCD-1234",
          expires_in: 1800,
          interval: 1,
        }),
      "https://auth.x.ai/oauth2/token": () =>
        ++polls < 2
          ? json({ error: "authorization_pending" }, 400)
          : json({
              access_token: "at-1",
              refresh_token: "rt-1",
              expires_in: 3600,
              id_token: idToken({ email: "ryan@example.com" }),
            }),
    });

    const started = await startGrokLogin();
    expect(started.pending?.code).toBe("ABCD-1234");
    expect(started.signedIn).toBe(false);

    await vi.advanceTimersByTimeAsync(2500);
    expect(grokLoginState()).toMatchObject({ signedIn: true, account: "ryan@example.com", pending: undefined });
    expect(await grokPlanToken()).toBe("at-1");
  });

  it("reports a declined sign-in", async () => {
    vi.useFakeTimers();
    mockFetch({
      "https://auth.x.ai/oauth2/device/code": () =>
        json({ device_code: "dev", user_code: "C", verification_uri: "u", expires_in: 600, interval: 1 }),
      "https://auth.x.ai/oauth2/token": () => json({ error: "access_denied" }, 400),
    });
    await startGrokLogin();
    await vi.advanceTimersByTimeAsync(1500);
    expect(grokLoginState()).toMatchObject({ signedIn: false, error: "The sign-in was declined on xAI." });
  });

  it("renews a token that's about to expire", async () => {
    setSetting("xai_oauth", JSON.stringify({ access: "old", refresh: "rt", expires: Date.now() + 60_000 }));
    const calls = mockFetch({
      "https://auth.x.ai/oauth2/token": () => json({ access_token: "new", expires_in: 3600 }),
    });
    expect(await grokPlanToken()).toBe("new");
    expect(String(calls.find((c) => c.url.includes("/oauth2/token"))?.init.body)).toContain("grant_type=refresh_token");
    expect(JSON.parse(getSetting("xai_oauth")!)).toMatchObject({ access: "new", refresh: "rt" });
  });

  it("forgets a revoked sign-in", async () => {
    setSetting("xai_oauth", JSON.stringify({ access: "old", refresh: "rt", expires: Date.now() - 1 }));
    mockFetch({ "https://auth.x.ai/oauth2/token": () => json({ error: "invalid_grant" }, 400) });
    await expect(grokPlanToken()).rejects.toThrow(RELOGIN);
    expect(grokLoginState().signedIn).toBe(false);
  });

  it("chats over the Responses API with the plan's headers", async () => {
    setSetting("xai_oauth", JSON.stringify({ access: "at", refresh: "rt", expires: Date.now() + 3_600_000 }));
    const sse = 'data: {"type":"response.output_text.delta","delta":"Hi"}\n\ndata: {"type":"response.completed"}\n\n';
    const calls = mockFetch({
      "https://cli-chat-proxy.grok.com/v1/responses": () => new Response(sse, { status: 200 }),
    });
    const ep = (await grokPlanEndpoint())!;
    const deltas: string[] = [];
    const out = await generateWith(ep, "grok-4.7", {
      system: "Be brief.",
      messages: [{ role: "user", content: "hello" }],
      signal: new AbortController().signal,
      onDelta: (d) => deltas.push(d),
    });
    expect(out).toBe("Hi");
    const call = calls.find((c) => c.url.endsWith("/responses"))!;
    const headers = call.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer at");
    expect(headers["x-grok-model-override"]).toBe("grok-4.7");
    expect(JSON.parse(String(call.init.body))).toMatchObject({ model: "grok-4.7", instructions: "Be brief.", store: false });
  });

  it("explains a plan xAI won't serve", async () => {
    setSetting("xai_oauth", JSON.stringify({ access: "at", refresh: "rt", expires: Date.now() + 3_600_000 }));
    mockFetch({ "https://cli-chat-proxy.grok.com/v1/responses": () => new Response("{}", { status: 403 }) });
    const ep = (await grokPlanEndpoint())!;
    await expect(
      generateWith(ep, "grok-4.7", { system: "", messages: [], signal: new AbortController().signal, onDelta: () => {} }),
    ).rejects.toThrow(/didn't allow this Grok plan/);
  });
});
