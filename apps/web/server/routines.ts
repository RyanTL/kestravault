import { randomUUID } from "node:crypto";
import { db } from "./db.ts";
import { cleanSchedule, nextRun, scheduleText, validZone, wallClock, type Schedule } from "../shared/routine.ts";

// ── Routines ─────────────────────────────────────────────────────────────────
// routines: something Kestra AI does for one person on a schedule.
// This is what they are and who has which; running them is routine-runner.ts.
// A routine works as its person, with the chat's tools and limits, and answers
// in a chat of its own, so they can read back, reply to it and undo.

/** More than anyone needs, and few enough that a mistake can't drain the plan. */
export const MAX_ROUTINES = 25;
const MAX_PROMPT = 10_000;
const RUNS_KEPT = 50;
/** After this many failures in a row it pauses itself. */
export const MAX_FAILURES = 5;

export type RunStatus = "running" | "done" | "error" | "stopped" | "missed";

export interface RoutineRow {
  id: string;
  user_id: string;
  name: string;
  prompt: string;
  schedule: string;
  time_zone: string;
  paused: number;
  /** Why it paused itself. */
  pause_reason: string | null;
  next_run_at: number | null;
  thread_id: string | null;
  model: string | null;
  via: string | null;
  created_at: number;
  updated_at: number;
}

export interface RunRow {
  id: string;
  routine_id: string;
  thread_id: string | null;
  message_id: string | null;
  status: RunStatus;
  error: string | null;
  /** What it says in the Inbox. */
  summary: string | null;
  due_at: number;
  started_at: number;
  finished_at: number | null;
  tokens: number | null;
  cost: number | null;
}

export interface RoutineRunDto {
  id: string;
  status: RunStatus;
  error: string | null;
  at: number;
  finishedAt: number | null;
  threadId: string | null;
  tokens: number | null;
  /** What it would cost at API prices, in dollars: the plan's own price isn't per run. */
  cost: number | null;
}

export interface RoutineDto {
  id: string;
  name: string;
  prompt: string;
  schedule: Schedule;
  when: string;
  timeZone: string;
  paused: boolean;
  pauseReason: string | null;
  nextRunAt: number | null;
  threadId: string | null;
  model: string | null;
  /** The newest runs first. */
  runs: RoutineRunDto[];
}

// ── A person's time zone ─────────────────────────────────────────────────────

/** Remember where this person is, as their app last said. True when that's somewhere new. */
export function noteTimeZone(userId: string, zone: unknown): boolean {
  const z = validZone(zone);
  return !!z && Number(db.prepare("UPDATE users SET time_zone = ? WHERE id = ? AND time_zone IS NOT ?").run(z, userId, z).changes) > 0;
}

/** Their time zone, or the server's until their app has said. */
export function timeZoneOf(userId: string): string {
  const row = db.prepare("SELECT time_zone FROM users WHERE id = ?").get(userId) as { time_zone: string | null } | undefined;
  return validZone(row?.time_zone) ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Now, on this person's clock: YYYY-MM-DDTHH:MM. */
export const clockOf = (userId: string, at = Date.now()): string => clockIn(timeZoneOf(userId), at);
export function clockIn(zone: string, at: number): string {
  const w = wallClock(at, zone);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${w.y}-${two(w.m)}-${two(w.d)}T${two(w.h)}:${two(w.min)}`;
}

// ── What there is ────────────────────────────────────────────────────────────

const toRun = (r: RunRow): RoutineRunDto => ({
  id: r.id,
  status: r.status,
  error: r.error,
  at: r.started_at,
  finishedAt: r.finished_at,
  threadId: r.thread_id,
  tokens: r.tokens,
  cost: r.cost,
});

function toRoutine(r: RoutineRow, runs = 10): RoutineDto {
  const schedule = JSON.parse(r.schedule) as Schedule;
  const rows = db.prepare("SELECT * FROM routine_runs WHERE routine_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?").all(r.id, runs) as unknown as RunRow[];
  return {
    id: r.id,
    name: r.name,
    prompt: r.prompt,
    schedule,
    when: scheduleText(schedule),
    timeZone: r.time_zone,
    paused: !!r.paused,
    pauseReason: r.pause_reason,
    nextRunAt: r.paused ? null : r.next_run_at,
    threadId: r.thread_id,
    model: r.model,
    runs: rows.map(toRun),
  };
}

export const routineRow = (id: string) => db.prepare("SELECT * FROM routines WHERE id = ?").get(id) as RoutineRow | undefined;

function owned(userId: string, id: string): RoutineRow {
  const row = routineRow(id);
  if (!row || row.user_id !== userId) throw new Error("Routine not found.");
  return row;
}

/** This person's routines, the next to run first, then the paused and finished ones. */
export function listRoutines(userId: string): RoutineDto[] {
  const rows = db.prepare("SELECT * FROM routines WHERE user_id = ? ORDER BY paused, next_run_at IS NULL, next_run_at, created_at").all(userId) as unknown as RoutineRow[];
  return rows.map((r) => toRoutine(r));
}

export const getRoutine = (userId: string, id: string): RoutineDto => toRoutine(owned(userId, id));

export interface RoutineInput {
  name?: unknown;
  prompt?: unknown;
  schedule?: unknown;
  timeZone?: unknown;
  paused?: unknown;
  model?: unknown;
}

const words = (v: unknown, what: string, max: number): string => {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) throw new Error(`A routine needs ${what}.`);
  if (s.length > max) throw new Error(`That's too long: ${max.toLocaleString("en-US")} characters at most.`);
  return s;
};

function zoneFrom(raw: unknown, otherwise: string): string {
  if (raw === undefined || raw === null || raw === "") return otherwise;
  const zone = validZone(raw);
  if (!zone) throw new Error(`Unknown time zone "${String(raw).slice(0, 60)}": use a name like "America/New_York".`);
  return zone;
}

/** When it runs next; a date that has passed is refused rather than never running. */
function comingRun(schedule: Schedule, zone: string): number {
  const next = nextRun(schedule, zone, Date.now());
  if (next === null) throw new Error("That time has passed. Pick a later one.");
  return next;
}

export function createRoutine(userId: string, input: RoutineInput, via: string | null = null): RoutineDto {
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM routines WHERE user_id = ?").get(userId) as { n: number };
  if (n >= MAX_ROUTINES) throw new Error(`You can have ${MAX_ROUTINES} routines. Delete one you don't need first.`);
  const name = words(input.name, "a name", 100);
  const prompt = words(input.prompt, "something to do", MAX_PROMPT);
  const schedule = cleanSchedule(input.schedule);
  const zone = zoneFrom(input.timeZone, timeZoneOf(userId));
  const next = comingRun(schedule, zone);
  const id = randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO routines (id, user_id, name, prompt, schedule, time_zone, paused, next_run_at, model, via, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, userId, name, prompt, JSON.stringify(schedule), zone, input.paused === true ? 1 : 0, next, typeof input.model === "string" && input.model ? input.model : null, via, now, now);
  return getRoutine(userId, id);
}

/** Change what's given. Turning it back on, or changing when, works out the next run from now. */
export function updateRoutine(userId: string, id: string, input: RoutineInput): RoutineDto {
  const row = owned(userId, id);
  const name = input.name === undefined ? row.name : words(input.name, "a name", 100);
  const prompt = input.prompt === undefined ? row.prompt : words(input.prompt, "something to do", MAX_PROMPT);
  const schedule = input.schedule === undefined ? (JSON.parse(row.schedule) as Schedule) : cleanSchedule(input.schedule);
  const zone = zoneFrom(input.timeZone, row.time_zone);
  const paused = typeof input.paused === "boolean" ? input.paused : !!row.paused;
  const moved = JSON.stringify(schedule) !== row.schedule || zone !== row.time_zone;
  let next = row.next_run_at;
  if (moved || (row.paused && !paused)) next = comingRun(schedule, zone);
  const model = input.model === undefined ? row.model : typeof input.model === "string" && input.model ? input.model : null;
  db.prepare(
    "UPDATE routines SET name = ?, prompt = ?, schedule = ?, time_zone = ?, paused = ?, pause_reason = ?, next_run_at = ?, model = ?, updated_at = ? WHERE id = ?",
  ).run(name, prompt, JSON.stringify(schedule), zone, paused ? 1 : 0, paused ? row.pause_reason : null, next, model, Date.now(), id);
  if (name !== row.name && row.thread_id) db.prepare("UPDATE ai_threads SET title = ? WHERE id = ? AND title = ?").run(name, row.thread_id, row.name);
  return getRoutine(userId, id);
}

/** Gone, with its record of runs. Its chat stays: what it wrote is the person's. */
export function deleteRoutine(userId: string, id: string): RoutineDto {
  const was = getRoutine(userId, id);
  db.prepare("DELETE FROM routines WHERE id = ?").run(id);
  return was;
}

// ── Its runs ─────────────────────────────────────────────────────────────────

/** Routines whose time has come, longest waiting first. */
export const dueRoutines = (now: number): RoutineRow[] =>
  db.prepare("SELECT * FROM routines WHERE paused = 0 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at").all(now) as unknown as RoutineRow[];

export function insertRun(routineId: string, run: { dueAt: number; status: RunStatus; threadId?: string; error?: string; at?: number }): string {
  const id = randomUUID();
  const now = run.at ?? Date.now();
  db.prepare("INSERT INTO routine_runs (id, routine_id, thread_id, status, error, due_at, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
    id,
    routineId,
    run.threadId ?? null,
    run.status,
    run.error ?? null,
    run.dueAt,
    now,
    run.status === "running" ? null : now,
  );
  db.prepare("DELETE FROM routine_runs WHERE routine_id = ? AND id NOT IN (SELECT id FROM routine_runs WHERE routine_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?)").run(routineId, routineId, RUNS_KEPT);
  return id;
}

export function finishRun(id: string, run: { status: RunStatus; error?: string | null; summary?: string | null; tokens?: number | null; cost?: number | null }): void {
  db.prepare("UPDATE routine_runs SET status = ?, error = ?, summary = ?, tokens = ?, cost = ?, finished_at = ? WHERE id = ?").run(
    run.status,
    run.error ?? null,
    run.summary ?? null,
    run.tokens ?? null,
    run.cost ?? null,
    Date.now(),
    id,
  );
  const row = db.prepare("SELECT routine_id FROM routine_runs WHERE id = ?").get(id) as { routine_id: string } | undefined;
  if (!row || run.status !== "error") return;
  const last = db.prepare("SELECT status FROM routine_runs WHERE routine_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?").all(row.routine_id, MAX_FAILURES) as { status: RunStatus }[];
  if (last.length === MAX_FAILURES && last.every((r) => r.status === "error"))
    db.prepare("UPDATE routines SET paused = 1, pause_reason = ? WHERE id = ?").run(`It failed ${MAX_FAILURES} times in a row. The last time: ${run.error ?? "unknown error"}`, row.routine_id);
}

/** Runs the server was in the middle of when it stopped. */
export function markInterruptedRuns(): number {
  return Number(db.prepare("UPDATE routine_runs SET status = 'error', error = 'The server restarted before it finished.', finished_at = ? WHERE status = 'running'").run(Date.now()).changes);
}

/** Finished runs, for the Inbox. */
export function inboxRuns(userId: string, limit = 30) {
  const rows = db
    .prepare(
      `SELECT r.*, t.name FROM routine_runs r JOIN routines t ON t.id = r.routine_id
       WHERE t.user_id = ? AND r.status IN ('done', 'error', 'missed') ORDER BY r.finished_at DESC LIMIT ?`,
    )
    .all(userId, limit) as unknown as (RunRow & { name: string })[];
  return rows.map((r) => ({
    kind: "routine" as const,
    id: r.id,
    routineId: r.routine_id,
    threadId: r.thread_id,
    messageId: r.message_id,
    title: r.name,
    status: r.status,
    body: r.status === "done" ? (r.summary ?? "") : (r.error ?? ""),
    createdAt: r.finished_at ?? r.started_at,
  }));
}
