import { useEffect, useState, useSyncExternalStore } from "react";

// ── Update ready ─────────────────────────────────────────────────────────────
// An open app keeps running the client it loaded, so after a push to main it
// would stay on the old build until someone quits and reopens it. The server
// stamps each page with its build (<meta name="kv-client">) and reports the
// build it serves now in /api/health; when the two differ, the app offers a
// restart. Checked every few minutes, whenever the window comes back, when the
// network does, right away when a lazy chunk of the old build is gone, and on
// demand from "Check for updates".

const LOADED = document.querySelector<HTMLMetaElement>('meta[name="kv-client"]')?.content;
const ENABLED = !!LOADED && LOADED !== "null";
const EVERY_MS = 3 * 60_000;
const MIN_GAP_MS = 20_000;

/** The newer build the server has, once one is seen. */
let ready: string | null = null;
let lastCheck = 0;
const listeners = new Set<() => void>();
const setReady = (build: string) => {
  if (ready) return;
  ready = build;
  listeners.forEach((l) => l());
};

export type UpdateCheck = "current" | "ready" | "offline" | "dev";

/** Ask the server which build it serves now. */
export async function checkForUpdate(): Promise<UpdateCheck> {
  if (!ENABLED) return "dev";
  if (ready) return "ready";
  lastCheck = Date.now();
  try {
    const res = await fetch("/api/health", { cache: "no-store" });
    const { client } = (await res.json()) as { client?: string | null };
    if (client && client !== LOADED) setReady(client);
    return ready ? "ready" : "current";
  } catch {
    return "offline";
  }
}

const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const useReadyBuild = () => useSyncExternalStore(subscribe, () => ready);

/** The newer build the server has, or null while this one is current (always null in dev). Runs the background checks: use it once, in the app shell. */
export function useUpdateReady(): string | null {
  const build = useReadyBuild();
  useEffect(() => {
    if (!ENABLED) return;
    // Background checks: offline or mid-restart is fine, the next one will tell.
    const check = () => {
      if (document.visibilityState === "visible" && Date.now() - lastCheck >= MIN_GAP_MS) void checkForUpdate();
    };
    // An asset of this build that the new server no longer has (a lazy screen).
    const onPreloadError = () => setReady("unknown");
    const timer = setInterval(check, EVERY_MS);
    addEventListener("focus", check);
    addEventListener("online", check);
    addEventListener("vite:preloadError", onPreloadError);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      removeEventListener("focus", check);
      removeEventListener("online", check);
      removeEventListener("vite:preloadError", onPreloadError);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  return build;
}

/** State for a "Check for updates" button: idle, checking, or the last answer (which fades after a few seconds unless it's "ready"). */
export function useUpdateCheck(): { state: UpdateCheck | "idle" | "checking"; check: () => void } {
  const [state, setState] = useState<UpdateCheck | "idle" | "checking">(() => (ready ? "ready" : "idle"));
  const build = useReadyBuild();
  useEffect(() => {
    if (build) setState("ready");
  }, [build]);
  useEffect(() => {
    if (state !== "current" && state !== "offline" && state !== "dev") return;
    const t = setTimeout(() => setState("idle"), 4000);
    return () => clearTimeout(t);
  }, [state]);
  const check = () => {
    if (state === "ready") return location.reload();
    if (state === "checking") return;
    setState("checking");
    // Long enough to read as a check, even when the server answers at once.
    void Promise.all([checkForUpdate(), new Promise((r) => setTimeout(r, 500))]).then(([r]) => setState(r));
  };
  return { state, check };
}
