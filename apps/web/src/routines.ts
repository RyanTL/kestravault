import { useEffect, useSyncExternalStore } from "react";
import { api, CHATS_CHANGED, type Routine, type RoutineInput, type ThreadMessage } from "./api";
import { announceDone } from "./aiWatch";
import { inNativeShell } from "./nativeShell";

// ── Routines ─────────────────────────────────────────────────────────────────
// What Kestra AI does on a schedule (server/routines.ts). One list for the
// whole app: the Routines screen, the form, the card under a reply that set one
// up, and the toast when one finishes.

export const ROUTINES_PATH = "/routines";
/** The tab strip stores page ids; the Routines screen gets this one. */
export const ROUTINES_TAB = "routines";
/** Fired on window when a routine was changed, started or ended (store.ts, from the live channel). */
export const ROUTINES_CHANGED = "kv-routines-changed";

/** Fired on window to open a routine's form. detail: its id, or null for a new one. */
export const EDIT_ROUTINE = "kv-edit-routine";
export const editRoutine = (id: string | null) => dispatchEvent(new CustomEvent<string | null>(EDIT_ROUTINE, { detail: id }));

/** Fired on window to ask something in a new chat. detail: the question. */
export const ASK_IN_CHAT = "kv-ask-in-chat";
/** way in: you say what and when, and it sets it up. */
export const askForRoutine = () => dispatchEvent(new CustomEvent<string>(ASK_IN_CHAT, { detail: "Help me set up a routine" }));

let routines: Routine[] | null = null;
/** The chat on screen: a routine ending there needs no toast. */
let shown: string | null = null;
export const showingChat = (threadId: string | null) => void (shown = threadId);

const listeners = new Set<() => void>();
const put = (next: Routine[] | null) => {
  routines = next;
  for (const fn of [...listeners]) fn();
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const useRoutines = () => useSyncExternalStore(subscribe, () => routines);
export const routineOfThread = (threadId: string) => routines?.find((r) => r.threadId === threadId);

const over = (status: string) => status === "done" || status === "error";

export async function loadRoutines(): Promise<void> {
  const got = await api.get<{ routines: Routine[] }>("/api/routines").catch(() => null); // offline: the ones we had
  if (!got) return;
  const before = routines;
  put(got.routines);
  if (!before) return;
  const ended = new Set(before.flatMap((r) => r.runs.filter((x) => over(x.status)).map((x) => x.id)));
  for (const r of got.routines) {
    const run = r.runs[0];
    if (!run || !over(run.status) || ended.has(run.id) || !run.threadId) continue;
    dispatchEvent(new Event(CHATS_CHANGED));
    if (run.threadId !== shown && !inNativeShell()) void announce(r.name, run.threadId);
  }
}

async function announce(title: string, threadId: string): Promise<void> {
  const got = await api.get<{ messages: ThreadMessage[] }>(`/api/ai/threads/${threadId}`).catch(() => null);
  const m = got?.messages.at(-1);
  if (m) announceDone({ threadId, messageId: m.id, status: m.status, changes: m.changes ?? null, background: true, title });
}

/** Keeps the list current, and tells the server which time zone "8:00" is in. */
export function useRoutinesSync(): void {
  useEffect(() => {
    const load = () => void loadRoutines();
    load();
    addEventListener(ROUTINES_CHANGED, load);
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    void api.put("/api/account/time-zone", { timeZone: zone }).catch(() => {});
    return () => removeEventListener(ROUTINES_CHANGED, load);
  }, []);
}

export async function saveRoutine(id: string | null, input: RoutineInput): Promise<Routine> {
  const { routine } = id
    ? await api.patch<{ routine: Routine }>(`/api/routines/${id}`, input)
    : await api.post<{ routine: Routine }>("/api/routines", input);
  await loadRoutines();
  return routine;
}

export async function deleteRoutine(id: string): Promise<void> {
  await api.del(`/api/routines/${id}`);
  await loadRoutines();
}

export async function runRoutine(id: string): Promise<void> {
  await api.post(`/api/routines/${id}/run`, {});
  await loadRoutines();
}

/** "Today at 8:00 AM", "Tomorrow at 8:00 AM", "Mon, Dec 28 at 8:00 AM", on this device's clock. */
export function whenText(at: number): string {
  const d = new Date(at);
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(d) - midnight(new Date())) / 86_400_000);
  const day =
    days === 0
      ? "Today"
      : days === 1
        ? "Tomorrow"
        : days === -1
          ? "Yesterday"
          : d.toLocaleDateString("en-US", {
              weekday: "short",
              month: "short",
              day: "numeric",
              ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
            });
  return `${day} at ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
}
