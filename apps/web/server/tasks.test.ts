import { describe, expect, it } from "vitest";
import { createUser } from "./auth.ts";
import { copyDatabaseSchema, createDatabase, createRow, getDatabase, setRowValues } from "./databases.ts";
import { createPage, trashPage } from "./pages.ts";
import { createTask, listMyTasks, listTaskDatabases, makeTaskDatabase, setTaskDone, taskConfig } from "./tasks.ts";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const user = (name: string) =>
  createUser({ email: `${name}${stamp}@t.local`, name, password: "password1", role: "member" });

describe("task databases", () => {
  it("creates Status, Assignee and Due, plus a table and a board by status", () => {
    const owner = user("a");
    const page = createDatabase({ userId: owner.id, title: "Sprint", tasks: true });
    const d = getDatabase(page.id, owner.id);
    expect(d.properties.map((p) => [p.name, p.type])).toEqual([
      ["Status", "select"],
      ["Assignee", "person"],
      ["Due", "date"],
    ]);
    expect(d.views.map((v) => v.type)).toEqual(["table", "board"]);
    expect(d.views[1]!.config.groupBy).toBe(d.tasks!.status);
    expect(d.tasks).toEqual(taskConfig(page.id));
  });

  it("New task creates a default Tasks database the first time, then reuses it", () => {
    const u = user("b");
    const before = listTaskDatabases(u.id).length;
    const first = createTask(u.id, { title: "Write spec" });
    const second = createTask(u.id, { title: "Ship it" });
    expect(second.createdDatabase).toBe(false);
    expect(second.page.parent_id).toBe(listTaskDatabases(u.id)[0]!.id);
    if (before === 0) expect(first.createdDatabase).toBe(true);
    const mine = listMyTasks(u.id).map((t) => t.title);
    expect(mine).toEqual(expect.arrayContaining(["Write spec", "Ship it"]));
    expect(listMyTasks(u.id).every((t) => t.status === "Not started" && !t.done)).toBe(true);
  });

  it("My Tasks shows only tasks assigned to me, and hides done ones unless asked", () => {
    const me = user("c");
    const other = user("d");
    const page = createDatabase({ userId: me.id, title: "Mine", tasks: true, private: true });
    const d = getDatabase(page.id, me.id);
    const t = d.tasks!;
    const mine = createTask(me.id, { title: "Mine", databaseId: page.id, due: "2026-10-20" }).page;
    const theirs = createRow(page.id, me.id, { title: "Theirs", values: { [t.assignee]: [other.id] } });
    expect(listMyTasks(me.id).filter((x) => x.databaseId === page.id).map((x) => [x.title, x.due])).toEqual([
      ["Mine", "2026-10-20"],
    ]);
    // A private task database is invisible to everyone else.
    setRowValues(theirs.id, me.id, { [t.assignee]: [other.id, me.id] });
    expect(listMyTasks(other.id).some((x) => x.databaseId === page.id)).toBe(false);

    setTaskDone(mine.id, me.id, true);
    expect(listMyTasks(me.id).some((x) => x.id === mine.id)).toBe(false);
    expect(listMyTasks(me.id, { includeDone: true }).find((x) => x.id === mine.id)).toMatchObject({
      done: true,
      status: "Done",
    });
    setTaskDone(mine.id, me.id, false);
    expect(listMyTasks(me.id).find((x) => x.id === mine.id)?.status).toBe("Not started");
  });

  it("drops tasks from trashed databases and refuses non-task rows", () => {
    const me = user("e");
    const page = createDatabase({ userId: me.id, title: "Trashme", tasks: true });
    const task = createTask(me.id, { title: "Gone soon", databaseId: page.id }).page;
    trashPage(page.id, me.id);
    expect(listMyTasks(me.id).some((x) => x.id === task.id)).toBe(false);
    const plain = createDatabase({ userId: me.id, title: "Plain" });
    const row = createRow(plain.id, me.id, { title: "Row" });
    expect(() => setTaskDone(row.id, me.id, true)).toThrow(/not found/);
    expect(() => createTask(me.id, { databaseId: plain.id })).toThrow(/not found/);
  });

  it("turns an existing database into a task database, reusing matching columns", () => {
    const me = user("f");
    const plain = createDatabase({ userId: me.id, title: "Backlog" });
    const config = makeTaskDatabase(plain.id, me.id);
    const props = getDatabase(plain.id, me.id).properties;
    expect(props.find((p) => p.id === config.status)?.name).toBe("Status");
    expect(makeTaskDatabase(plain.id, me.id)).toEqual(config);
    expect(() => makeTaskDatabase(createPage({ userId: me.id }).id, me.id)).toThrow(/not found/);
  });

  it("a duplicated task database stays a task database", () => {
    const me = user("g");
    const page = createDatabase({ userId: me.id, title: "Orig", tasks: true });
    const copy = createPage({ userId: me.id, title: "Copy" });
    copyDatabaseSchema(page.id, copy.id);
    const c = taskConfig(copy.id)!;
    const props = getDatabase(copy.id, me.id).properties;
    expect(props.find((p) => p.id === c.status)?.name).toBe("Status");
    expect(props.find((p) => p.id === c.assignee)?.type).toBe("person");
  });
});
