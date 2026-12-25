import { db } from "./db.ts";
import { canAccess, getPage, type PageRow } from "./pages.ts";
import {
  TASK_STATUSES,
  createDatabase,
  createRow,
  insertProperty,
  isDatabase,
  listProperties,
  setRowValues,
  VALUE,
  type Property,
  type PropertyValue,
} from "./databases.ts";
import { dateEnd } from "../shared/dbdate.ts";

// ── Tasks ────────────────────────────────────────────────────────────────────
// task model: a task database is an ordinary database that names which
// of its properties are the Status, Assignee and Due date. My Tasks gathers the
// rows assigned to you from every task database you can see, and "New task"
// adds one to your default task database (creating "Tasks" the first time).

export interface TaskConfig {
  status: string;
  assignee: string;
  due: string;
}

export interface TaskDto {
  id: string;
  title: string;
  icon: string | null;
  databaseId: string;
  databaseTitle: string;
  databaseIcon: string | null;
  status: string | null;
  done: boolean;
  due: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface TaskDatabaseDto {
  id: string;
  title: string;
  icon: string | null;
}

/** Option names treats as the "Complete" group. */
const DONE = /^(done|complete|completed|closed|finished)$/i;

export function taskConfig(databaseId: string): TaskConfig | null {
  const row = db.prepare("SELECT tasks FROM databases WHERE page_id = ?").get(databaseId) as
    | { tasks: string | null }
    | undefined;
  return row?.tasks ? (JSON.parse(row.tasks) as TaskConfig) : null;
}

/** The configured properties that still exist with the right type. */
function taskProps(databaseId: string, config: TaskConfig) {
  const props = new Map(listProperties(databaseId).map((p) => [p.id, p]));
  const pick = (id: string, type: Property["type"]) => {
    const p = props.get(id);
    return p?.type === type ? p : undefined;
  };
  return { status: pick(config.status, "select"), assignee: pick(config.assignee, "person"), due: pick(config.due, "date") };
}

const doneOption = (status: Property) => status.options.find((o) => DONE.test(o.name)) ?? status.options.at(-1);
const todoOption = (status: Property) => status.options.find((o) => !DONE.test(o.name)) ?? status.options[0];

/** Task databases this user can see, oldest first (the first is the default). */
export function listTaskDatabases(userId: string): PageRow[] {
  const ids = db
    .prepare(
      `SELECT d.page_id AS id FROM databases d JOIN pages p ON p.id = d.page_id
       WHERE d.tasks IS NOT NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL ORDER BY d.created_at, p.created_at`,
    )
    .all() as { id: string }[];
  return ids.map((r) => getPage(r.id)).filter((p): p is PageRow => canAccess(p, userId));
}

export const toTaskDatabaseDto = (p: PageRow): TaskDatabaseDto => ({ id: p.id, title: p.title, icon: p.icon });

/** Tasks assigned to this user across every task database they can see. */
export function listMyTasks(userId: string, opts: { includeDone?: boolean } = {}): TaskDto[] {
  const out: TaskDto[] = [];
  for (const database of listTaskDatabases(userId)) {
    const { status, assignee, due } = taskProps(database.id, taskConfig(database.id)!);
    if (!assignee) continue;
    const rows = db
      .prepare(
        "SELECT id, title, icon, created_at, updated_at FROM pages WHERE parent_id = ? AND deleted_at IS NULL AND archived_at IS NULL",
      )
      .all(database.id) as { id: string; title: string; icon: string | null; created_at: number; updated_at: number }[];
    const values = new Map<string, Record<string, PropertyValue>>();
    for (const v of db
      .prepare(
        `SELECT v.page_id, v.property_id, ${VALUE("v.")} FROM db_values v JOIN pages p ON p.id = v.page_id
         WHERE p.parent_id = ? AND v.property_id IN (?, ?, ?)`,
      )
      .all(database.id, assignee.id, status?.id ?? "", due?.id ?? "") as {
      page_id: string;
      property_id: string;
      value: string;
    }[]) {
      const row = values.get(v.page_id) ?? {};
      row[v.property_id] = JSON.parse(v.value) as PropertyValue;
      values.set(v.page_id, row);
    }
    for (const r of rows) {
      const vals = values.get(r.id) ?? {};
      if (!(vals[assignee.id] as string[] | undefined)?.includes(userId)) continue;
      const option = status?.options.find((o) => o.id === vals[status.id]);
      const done = !!option && option.id === doneOption(status!)?.id;
      if (done && !opts.includeDone) continue;
      out.push({
        id: r.id,
        title: r.title,
        icon: r.icon,
        databaseId: database.id,
        databaseTitle: database.title,
        databaseIcon: database.icon,
        status: option?.name ?? null,
        done,
        // A range is due when it ends.
        due: due && typeof vals[due.id] === "string" ? dateEnd(vals[due.id] as string) : null,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      });
    }
  }
  return out;
}

/** Add a task assigned to this user, to the given task database or the default one. */
export function createTask(
  userId: string,
  input: { title?: unknown; databaseId?: unknown; due?: unknown },
): { page: PageRow; createdDatabase: boolean } {
  let databaseId = typeof input.databaseId === "string" ? input.databaseId : undefined;
  let createdDatabase = false;
  if (!databaseId) {
    databaseId = listTaskDatabases(userId)[0]?.id;
    if (!databaseId) {
      databaseId = createDatabase({ userId, title: "Tasks", icon: "✅", tasks: true }).id;
      createdDatabase = true;
    }
  }
  const config = taskConfig(databaseId);
  if (!config || !canAccess(getPage(databaseId), userId)) throw new Error("task database not found");
  const { status, assignee, due } = taskProps(databaseId, config);
  const values: Record<string, unknown> = {};
  if (assignee) values[assignee.id] = [userId];
  if (status && todoOption(status)) values[status.id] = todoOption(status)!.id;
  if (due && typeof input.due === "string" && input.due) values[due.id] = input.due;
  const page = createRow(databaseId, userId, { title: typeof input.title === "string" ? input.title : "", values });
  return { page, createdDatabase };
}

/** Check a task off (Status → Done) or reopen it (Status → the first open option). */
export function setTaskDone(rowId: string, userId: string, done: boolean): string {
  const row = getPage(rowId);
  const config = row?.parent_id ? taskConfig(row.parent_id) : null;
  if (!canAccess(row, userId) || !config) throw new Error("task not found");
  const { status } = taskProps(row.parent_id!, config);
  if (!status) throw new Error("this task database has no Status property");
  const option = done ? doneOption(status) : todoOption(status);
  setRowValues(rowId, userId, { [status.id]: option?.id ?? null });
  return row.parent_id!;
}

/**
 * Turn an existing database into a task database, reusing a Status select,
 * Assignee person and Due date property when it already has them.
 */
export function makeTaskDatabase(databaseId: string, userId: string): TaskConfig {
  const page = getPage(databaseId);
  if (!canAccess(page, userId) || !isDatabase(databaseId)) throw new Error("database not found");
  const existing = taskConfig(databaseId);
  if (existing) return existing;
  const props = listProperties(databaseId);
  const find = (type: Property["type"], name: RegExp) =>
    props.find((p) => p.type === type && name.test(p.name)) ?? props.find((p) => p.type === type);
  const config: TaskConfig = {
    status: (find("select", /status/i) ?? insertProperty(databaseId, { name: "Status", type: "select", options: TASK_STATUSES })).id,
    assignee: (find("person", /assign|owner|person/i) ?? insertProperty(databaseId, { name: "Assignee", type: "person" })).id,
    due: (find("date", /due|deadline|date/i) ?? insertProperty(databaseId, { name: "Due", type: "date" })).id,
  };
  db.prepare("UPDATE databases SET tasks = ? WHERE page_id = ?").run(JSON.stringify(config), databaseId);
  return config;
}
