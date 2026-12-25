import { describe, expect, it } from "vitest";
import { createUser } from "./auth.ts";
import { db as database } from "./db.ts";
import {
  addProperty,
  addView,
  cleanOptions,
  copyDatabaseSchema,
  createDatabase,
  createRow,
  deleteProperty,
  getDatabase,
  listProperties,
  updateDatabase,
  normalizeValue,
  rowValues,
  setRowValues,
  updateProperty,
} from "./databases.ts";
import { createPage, getPage, pageText, purgePage, restorePage, searchPages, trashPage, updatePage } from "./pages.ts";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const owner = createUser({ email: `dt${stamp}@t.local`, name: "Owner", password: "password1", role: "owner" });
const member = createUser({ email: `dtm${stamp}@t.local`, name: "Member", password: "password1", role: "member" });
const newDb = () => createDatabase({ userId: owner.id, title: "Types" });

describe("option colors and status groups", () => {
  it("colors new options, leaves old ones neutral, and keeps what's given", () => {
    const fresh = cleanOptions(["A", "B", { name: "C", color: "red" }]);
    expect(fresh.map((o) => o.color)).toEqual(["blue", "green", "red"]);
    const reread = cleanOptions(fresh.map((o) => ({ id: o.id, name: o.name, color: o.color })));
    expect(reread).toEqual(fresh);
    expect(cleanOptions([{ id: "old", name: "Legacy" }])[0]).toEqual({ id: "old", name: "Legacy" });
    expect(cleanOptions([{ name: "X", color: "chartreuse" }])[0]!.color).toBe("blue"); // unknown color -> auto
  });

  it("puts status options in groups, guessing from the name", () => {
    const options = cleanOptions(["Backlog", "Doing", "Shipped", { name: "Parked", group: "in_progress" }], "status");
    expect(options.map((o) => o.group)).toEqual(["todo", "in_progress", "complete", "in_progress"]);
    expect(options.map((o) => o.color)).toEqual(["gray", "blue", "green", "blue"]);
  });

  it("a new Status property starts with Not started / In progress / Done", () => {
    const page = newDb();
    const status = addProperty(page.id, owner.id, { name: "Status", type: "status" });
    expect(status.options.map((o) => [o.name, o.group])).toEqual([
      ["Not started", "todo"],
      ["In progress", "in_progress"],
      ["Done", "complete"],
    ]);
  });

  it("stores one option id, like a select", () => {
    const page = newDb();
    const status = addProperty(page.id, owner.id, { name: "Status", type: "status" });
    const row = createRow(page.id, owner.id, { title: "t", values: { [status.id]: status.options[2]!.id } });
    expect(pageText(row.id)).toContain("Status: Done");
    expect(() => normalizeValue(status, "nope")).toThrow(/invalid value/);
  });

  it("converts between select and status without losing values", () => {
    const page = newDb();
    const select = addProperty(page.id, owner.id, { name: "Stage", type: "select", options: ["Idea", "In review", "Shipped"] });
    const row = createRow(page.id, owner.id, { title: "t", values: { [select.id]: select.options[2]!.id } });
    const status = updateProperty(page.id, select.id, owner.id, { type: "status" });
    expect(status.options.map((o) => o.group)).toEqual(["todo", "in_progress", "complete"]);
    expect(getDatabase(page.id, owner.id).values[row.id]![select.id]).toBe(select.options[2]!.id);
    updateProperty(page.id, select.id, owner.id, { type: "select" });
    expect(getDatabase(page.id, owner.id).values[row.id]![select.id]).toBe(select.options[2]!.id);
  });
});

describe("text-like and computed properties", () => {
  it("url, email and phone hold trimmed text and convert from and to text", () => {
    const page = newDb();
    const link = addProperty(page.id, owner.id, { name: "Site", type: "url" });
    const row = createRow(page.id, owner.id, { title: "t", values: { [link.id]: "  https://kestra.test  " } });
    expect(getDatabase(page.id, owner.id).values[row.id]![link.id]).toBe("https://kestra.test");
    expect(() => normalizeValue(link, 5)).toThrow(/invalid value/);
    updateProperty(page.id, link.id, owner.id, { type: "text" });
    updateProperty(page.id, link.id, owner.id, { type: "email" });
    expect(getDatabase(page.id, owner.id).values[row.id]![link.id]).toBe("https://kestra.test");
    const phone = addProperty(page.id, owner.id, { name: "Tel", type: "phone" });
    setRowValues(row.id, owner.id, { [phone.id]: "+1 787 555 0100" });
    expect(pageText(row.id)).toContain("Tel: +1 787 555 0100");
  });

  it("created and last edited time follow the row page and can't be written", () => {
    const page = newDb();
    const made = addProperty(page.id, owner.id, { name: "Created", type: "created_time" });
    const edited = addProperty(page.id, owner.id, { name: "Edited", type: "last_edited_time" });
    const row = createRow(page.id, owner.id, { title: "t" });
    const values = getDatabase(page.id, owner.id).values[row.id]!;
    expect(values[made.id]).toBe(new Date(getPage(row.id)!.created_at).toISOString());
    expect(values[edited.id]).toBe(new Date(getPage(row.id)!.updated_at).toISOString());
    expect(() => setRowValues(row.id, owner.id, { [made.id]: "2020-01-01" })).toThrow(/filled in automatically/);
    expect(pageText(row.id)).not.toContain("Created"); // a time in the snapshot would go stale
  });

  it("turning a column into a computed one drops its stored values", () => {
    const page = newDb();
    const when = addProperty(page.id, owner.id, { name: "When", type: "date" });
    const row = createRow(page.id, owner.id, { title: "t", values: { [when.id]: "2026-01-01" } });
    updateProperty(page.id, when.id, owner.id, { type: "created_time" });
    expect(getDatabase(page.id, owner.id).values[row.id]![when.id]).toBe(new Date(getPage(row.id)!.created_at).toISOString());
  });
});

describe("calendar views", () => {
  it("picks or creates the date property it places rows by", () => {
    const page = newDb();
    const view = addView(page.id, owner.id, { type: "calendar" });
    const date = listProperties(page.id).find((p) => p.type === "date")!;
    expect(view).toMatchObject({ name: "Calendar", type: "calendar", config: { dateProperty: date.id } });
    const again = addView(page.id, owner.id, { type: "calendar", name: "Due" });
    expect(again.config.dateProperty).toBe(date.id); // reuses it
    expect(listProperties(page.id).filter((p) => p.type === "date")).toHaveLength(1);
  });

  it("forgets a deleted date property, and keeps it across a schema copy", () => {
    const page = newDb();
    const view = addView(page.id, owner.id, { type: "calendar" });
    const copy = createPage({ userId: owner.id, title: "Copy target" });
    copyDatabaseSchema(page.id, copy.id);
    const copied = getDatabase(copy.id, owner.id);
    const copiedDate = copied.properties.find((p) => p.type === "date")!;
    expect(copied.views.find((v) => v.type === "calendar")!.config.dateProperty).toBe(copiedDate.id);
    deleteProperty(page.id, view.config.dateProperty!, owner.id);
    expect(getDatabase(page.id, owner.id).views.find((v) => v.id === view.id)!.config.dateProperty).toBeNull();
  });

  it("a board can group by a status", () => {
    const page = newDb();
    const status = addProperty(page.id, owner.id, { name: "Status", type: "status" });
    const board = addView(page.id, owner.id, { type: "board" });
    expect(board.config.groupBy).toBe(status.id);
  });
});

// ── Relations and rollups ────────────────────────────────────────────────────

const named = (id: string) => getPage(id)!.title;
const links = (databaseId: string, rowId: string, propertyId: string, as = owner.id) =>
  ((getDatabase(databaseId, as).values[rowId] ?? {})[propertyId] as string[] | undefined)?.map(named) ?? [];

/** Projects and Tasks, with a "Project" relation on Tasks (two-way: a "Tasks" property on Projects). */
function projectsAndTasks(twoWay = true) {
  const projects = createDatabase({ userId: owner.id, title: "Projects" });
  const tasks = createDatabase({ userId: owner.id, title: "Work items" });
  const project = addProperty(tasks.id, owner.id, {
    name: "Project",
    type: "relation",
    config: { databaseId: projects.id, twoWay, syncedName: "Tasks" },
  });
  const rows = (db: string, titles: string[]) => titles.map((title) => createRow(db, owner.id, { title }));
  return { projects, tasks, project, rows };
}

describe("relation properties", () => {
  it("links rows one way and shows them as the linked rows' ids", () => {
    const { projects, tasks, project, rows } = projectsAndTasks(false);
    const [site, app] = rows(projects.id, ["Website", "App"]);
    const [t1] = rows(tasks.id, ["Write copy"]);
    expect(project.config).toEqual({ databaseId: projects.id, syncedPropertyId: null });
    setRowValues(t1!.id, owner.id, { [project.id]: [site!.id, app!.id] });
    expect(links(tasks.id, t1!.id, project.id)).toEqual(["Website", "App"]);
    expect(listProperties(projects.id).some((p) => p.type === "relation")).toBe(false); // one way: no mirror
    expect(pageText(t1!.id)).toContain("Project: Website, App");
    setRowValues(t1!.id, owner.id, { [project.id]: [app!.id] });
    expect(links(tasks.id, t1!.id, project.id)).toEqual(["App"]);
    setRowValues(t1!.id, owner.id, { [project.id]: null });
    expect(getDatabase(tasks.id, owner.id).values[t1!.id]?.[project.id]).toBeUndefined();
  });

  it("only links rows of its database that the user can open, and says nothing else", () => {
    const { projects, tasks, project, rows } = projectsAndTasks(false);
    const [site] = rows(projects.id, ["Website"]);
    const secret = createDatabase({ userId: owner.id, title: "Secret", private: true });
    const [hidden] = rows(secret.id, ["Hidden"]);
    const [t1] = rows(tasks.id, ["Task"]);
    expect(() => setRowValues(t1!.id, owner.id, { [project.id]: [hidden!.id] })).toThrow(/no such row/); // another database
    expect(() => setRowValues(t1!.id, owner.id, { [project.id]: ["nope"] })).toThrow(/no such row/);
    expect(() => setRowValues(t1!.id, owner.id, { [project.id]: "oops" })).toThrow(/invalid value/);
    setRowValues(t1!.id, owner.id, { [project.id]: [site!.id] });
    expect(() => normalizeValue(project, [site!.id], undefined)).toThrow(/invalid value/); // needs a user
  });

  it("never shows or lets a member touch links to rows they can't open", () => {
    const priv = createDatabase({ userId: owner.id, title: "Private projects", private: true });
    const shared = createDatabase({ userId: owner.id, title: "Shared tasks" });
    const publicProjects = createDatabase({ userId: owner.id, title: "Public projects" });
    const link = addProperty(shared.id, owner.id, { name: "Related", type: "relation", config: { databaseId: priv.id } });
    const other = addProperty(shared.id, owner.id, { name: "Open", type: "relation", config: { databaseId: publicProjects.id } });
    const secret = createRow(priv.id, owner.id, { title: "Secret plan" });
    const visible = createRow(publicProjects.id, owner.id, { title: "Public plan" });
    const task = createRow(shared.id, owner.id, { title: "Task" });
    setRowValues(task.id, owner.id, { [link.id]: [secret.id], [other.id]: [visible.id] });
    // The member sees the task but neither the private link nor its title.
    const seen = getDatabase(shared.id, member.id);
    expect(seen.values[task.id]![link.id]).toBeUndefined();
    expect(JSON.stringify(seen)).not.toContain(secret.id);
    expect(links(shared.id, task.id, other.id, member.id)).toEqual(["Public plan"]);
    expect(rowValues(task.id, member.id)[link.id]).toBeUndefined();
    expect(() => setRowValues(task.id, member.id, { [link.id]: [secret.id] })).toThrow(/no such row/);
    // Editing around it keeps the link the member can't see.
    setRowValues(task.id, member.id, { [link.id]: null });
    expect(links(shared.id, task.id, link.id)).toEqual(["Secret plan"]);
    // And the search snapshot of the shared row doesn't spell the private title.
    expect(pageText(task.id)).not.toContain("Secret plan");
    expect(pageText(task.id)).toContain("Open: Public plan");
    expect(searchPages(member.id, "Secret plan").map((r) => r.id)).not.toContain(task.id);
  });

  it("keeps a two-way relation in step from either side", () => {
    const { projects, tasks, project, rows } = projectsAndTasks(true);
    const mirror = listProperties(projects.id).find((p) => p.type === "relation")!;
    expect(mirror).toMatchObject({ name: "Tasks", config: { databaseId: tasks.id, syncedPropertyId: project.id } });
    expect(getDatabase(tasks.id, owner.id).properties.find((p) => p.id === project.id)!.config).toMatchObject({ syncedPropertyId: mirror.id });
    const [site, app] = rows(projects.id, ["Website", "App"]);
    const [t1, t2] = rows(tasks.id, ["Write copy", "Design"]);
    setRowValues(t1!.id, owner.id, { [project.id]: [site!.id] });
    setRowValues(t2!.id, owner.id, { [project.id]: [site!.id, app!.id] });
    expect(links(projects.id, site!.id, mirror.id)).toEqual(["Write copy", "Design"]);
    expect(links(projects.id, app!.id, mirror.id)).toEqual(["Design"]);
    expect(pageText(site!.id)).toContain("Tasks: Write copy, Design");
    // From the other side.
    setRowValues(app!.id, owner.id, { [mirror.id]: [t1!.id] });
    expect(links(tasks.id, t1!.id, project.id)).toEqual(["Website", "App"]);
    expect(links(tasks.id, t2!.id, project.id)).toEqual(["Website"]);
    // Removing a link removes both ends.
    setRowValues(t1!.id, owner.id, { [project.id]: [] });
    expect(links(projects.id, site!.id, mirror.id)).toEqual(["Design"]);
    expect(links(projects.id, app!.id, mirror.id)).toEqual([]);
  });

  it("turns two-way on (mirroring the links it has) and off (both stay one way)", () => {
    const { projects, tasks, project, rows } = projectsAndTasks(false);
    const [site] = rows(projects.id, ["Website"]);
    const [t1] = rows(tasks.id, ["Write copy"]);
    setRowValues(t1!.id, owner.id, { [project.id]: [site!.id] });
    updateProperty(tasks.id, project.id, owner.id, { config: { twoWay: true } });
    const mirror = listProperties(projects.id).find((p) => p.type === "relation")!;
    expect(mirror.name).toBe("Related to Work items (Project)");
    expect(links(projects.id, site!.id, mirror.id)).toEqual(["Write copy"]);
    updateProperty(tasks.id, project.id, owner.id, { config: { twoWay: false } });
    expect(listProperties(tasks.id).find((p) => p.id === project.id)!.config).toMatchObject({ syncedPropertyId: null });
    expect(listProperties(projects.id).find((p) => p.id === mirror.id)!.config).toMatchObject({ syncedPropertyId: null });
    expect(links(projects.id, site!.id, mirror.id)).toEqual(["Write copy"]); // links stay
    expect(() => updateProperty(tasks.id, project.id, owner.id, { config: { databaseId: tasks.id } })).toThrow(/can't be changed/);
    expect(() => updateProperty(tasks.id, project.id, owner.id, { type: "text" })).toThrow(/can't be converted/);
  });

  it("deleting one side leaves the other as a one-way relation with its links", () => {
    const { projects, tasks, project, rows } = projectsAndTasks(true);
    const mirror = listProperties(projects.id).find((p) => p.type === "relation")!;
    const [site] = rows(projects.id, ["Website"]);
    const [t1] = rows(tasks.id, ["Write copy"]);
    setRowValues(t1!.id, owner.id, { [project.id]: [site!.id] });
    deleteProperty(tasks.id, project.id, owner.id);
    expect(listProperties(projects.id).find((p) => p.id === mirror.id)!.config).toMatchObject({ syncedPropertyId: null });
    expect(links(projects.id, site!.id, mirror.id)).toEqual(["Write copy"]);
    // Writing to the survivor no longer touches the deleted side.
    setRowValues(site!.id, owner.id, { [mirror.id]: [] });
    expect(links(projects.id, site!.id, mirror.id)).toEqual([]);
  });

  it("supports a relation to its own database", () => {
    const page = createDatabase({ userId: owner.id, title: "Tasks" });
    const parent = addProperty(page.id, owner.id, { name: "Parent", type: "relation", config: { databaseId: page.id, twoWay: true, syncedName: "Sub-items" } });
    const sub = listProperties(page.id).find((p) => p.name === "Sub-items")!;
    const [a, b] = ["Big", "Small"].map((title) => createRow(page.id, owner.id, { title }));
    setRowValues(b!.id, owner.id, { [parent.id]: [a!.id] });
    expect(links(page.id, a!.id, sub.id)).toEqual(["Small"]);
  });

  it("hides trashed rows, brings them back on restore, and refreshes the snapshot on rename", () => {
    const { projects, tasks, project, rows } = projectsAndTasks(true);
    const mirror = listProperties(projects.id).find((p) => p.type === "relation")!;
    const [site] = rows(projects.id, ["Website"]);
    const [t1] = rows(tasks.id, ["Write copy"]);
    setRowValues(t1!.id, owner.id, { [project.id]: [site!.id] });
    updatePage(site!.id, owner.id, { title: "Website v2" });
    expect(pageText(t1!.id)).toContain("Project: Website v2");
    expect(searchPages(owner.id, "v2").map((r) => r.id)).toContain(t1!.id);
    trashPage(site!.id, owner.id);
    expect(links(tasks.id, t1!.id, project.id)).toEqual([]);
    expect(pageText(t1!.id)).not.toContain("Website");
    expect(searchPages(owner.id, "Website v2").map((r) => r.id)).not.toContain(t1!.id);
    restorePage(site!.id, owner.id);
    expect(links(tasks.id, t1!.id, project.id)).toEqual(["Website v2"]);
    expect(links(projects.id, site!.id, mirror.id)).toEqual(["Write copy"]);
    expect(pageText(t1!.id)).toContain("Project: Website v2");
  });

  it("removes links to purged rows, and to rows of a purged database", () => {
    const { projects, tasks, project, rows } = projectsAndTasks(true);
    const [site, app] = rows(projects.id, ["Website", "App"]);
    const [t1] = rows(tasks.id, ["Write copy"]);
    setRowValues(t1!.id, owner.id, { [project.id]: [site!.id, app!.id] });
    trashPage(site!.id, owner.id);
    purgePage(site!.id, owner.id);
    expect(links(tasks.id, t1!.id, project.id)).toEqual(["App"]);
    const stored = (propertyId: string) =>
      (database.prepare("SELECT value FROM db_values WHERE page_id = ? AND property_id = ?").get(t1!.id, propertyId) as { value: string }).value;
    expect(JSON.parse(stored(project.id))).toEqual([app!.id]); // really gone, not just hidden
    trashPage(projects.id, owner.id);
    purgePage(projects.id, owner.id);
    expect(getDatabase(tasks.id, owner.id).values[t1!.id]?.[project.id]).toBeUndefined();
    expect(database.prepare("SELECT 1 FROM db_values WHERE property_id = ?").get(project.id)).toBeUndefined();
    expect(listProperties(tasks.id).find((p) => p.id === project.id)!.config).toMatchObject({ syncedPropertyId: null });
    expect(listProperties(projects.id)).toEqual([]); // the purged database's columns went with it
  });

  it("copies a relation as one-way and keeps copied rollups on the copied relation", () => {
    const { projects, tasks, project } = projectsAndTasks(true);
    const roll = addProperty(projects.id, owner.id, { name: "n", type: "relation", config: { databaseId: tasks.id } });
    addProperty(projects.id, owner.id, { name: "How many", type: "rollup", config: { relationPropertyId: roll.id, targetPropertyId: "title", function: "count" } });
    const copy = createPage({ userId: owner.id, title: "Tasks copy" });
    copyDatabaseSchema(tasks.id, copy.id);
    expect(listProperties(copy.id).find((p) => p.name === "Project")!.config).toEqual({ databaseId: projects.id, syncedPropertyId: null });
    const target = createPage({ userId: owner.id, title: "Projects copy" });
    copyDatabaseSchema(projects.id, target.id);
    const copied = listProperties(target.id);
    const rel = copied.find((p) => p.name === "n")!;
    expect(copied.find((p) => p.name === "How many")!.config).toMatchObject({ relationPropertyId: rel.id });
    expect(project.id).not.toBe(rel.id);
  });

  it("is not creatable without a database the user can open", () => {
    const page = newDb();
    const secret = createDatabase({ userId: owner.id, title: "Mine", private: true });
    expect(() => addProperty(page.id, owner.id, { name: "R", type: "relation" })).toThrow(/database not found/);
    expect(() => addProperty(page.id, owner.id, { name: "R", type: "relation", config: { databaseId: page.id + "x" } })).toThrow(/not found/);
    expect(() => addProperty(page.id, member.id, { name: "R", type: "relation", config: { databaseId: secret.id } })).toThrow(/not found/);
  });
});

describe("rollup properties", () => {
  function setup() {
    const { projects, tasks, project, rows } = projectsAndTasks(true);
    const mirror = listProperties(projects.id).find((p) => p.type === "relation")!;
    const points = addProperty(tasks.id, owner.id, { name: "Points", type: "number" });
    const done = addProperty(tasks.id, owner.id, { name: "Done", type: "checkbox" });
    const due = addProperty(tasks.id, owner.id, { name: "Due", type: "date" });
    const stage = addProperty(tasks.id, owner.id, { name: "Stage", type: "select", options: ["Open", "Closed"] });
    const [site, app] = rows(projects.id, ["Website", "App"]);
    const t = rows(tasks.id, ["A", "B", "C"]);
    setRowValues(t[0]!.id, owner.id, { [project.id]: [site!.id], [points.id]: 3, [done.id]: true, [due.id]: "2026-03-01", [stage.id]: stage.options[0]!.id });
    setRowValues(t[1]!.id, owner.id, { [project.id]: [site!.id], [points.id]: 5, [due.id]: "2026-02-01", [stage.id]: stage.options[1]!.id });
    setRowValues(t[2]!.id, owner.id, { [project.id]: [site!.id], [done.id]: true });
    const roll = (name: string, target: string, fn: string) =>
      addProperty(projects.id, owner.id, { name, type: "rollup", config: { relationPropertyId: mirror.id, targetPropertyId: target, function: fn } });
    const value = (prop: { id: string }, row = site!.id) => getDatabase(projects.id, owner.id).values[row]?.[prop.id];
    return { projects, tasks, mirror, points, done, due, stage, site: site!, app: app!, roll, value, project };
  }

  it("counts, sums and averages the linked rows, and is empty or zero without links", () => {
    const { points, roll, value, app } = setup();
    expect(value(roll("Count", "title", "count"))).toBe(3);
    expect(value(roll("Sum", points.id, "sum"))).toBe(8);
    expect(value(roll("Avg", points.id, "average"))).toBe(4);
    expect(value(roll("Max", points.id, "max"))).toBe(5);
    expect(value(roll("Range", points.id, "range"))).toBe(2);
    expect(value(roll("Median", points.id, "median"))).toBe(4);
    const count = roll("Count 2", "title", "count");
    expect(value(count, app.id)).toBe(0);
    expect(value(roll("Avg 2", points.id, "average"), app.id)).toBeUndefined();
  });

  it("rolls up dates, checkboxes, options and titles", () => {
    const { due, done, stage, roll, value } = setup();
    expect(value(roll("First", due.id, "earliest_date"))).toBe("2026-02-01");
    expect(value(roll("Last", due.id, "latest_date"))).toBe("2026-03-01");
    expect(value(roll("Checked", done.id, "checked"))).toBe(2);
    expect(value(roll("Pct", done.id, "percent_checked"))).toBeCloseTo(66.666667, 4);
    expect(value(roll("Open", stage.id, "show_unique"))).toEqual(["Open", "Closed"]);
    expect(value(roll("Names", "title", "show_original"))).toEqual(["A", "B", "C"]);
    expect(value(roll("Filled", stage.id, "percent_not_empty"))).toBeCloseTo(66.666667, 4);
  });

  it("is read-only, validated, and follows edits, trash and privacy of the linked rows", () => {
    const { projects, tasks, points, roll, value, site } = setup();
    const sum = roll("Sum", points.id, "sum");
    expect(() => setRowValues(site.id, owner.id, { [sum.id]: 3 })).toThrow(/filled in automatically/);
    expect(() => roll("Bad", points.id, "earliest_date")).toThrow(/can't be used on a number/);
    expect(() => roll("Bad", "title", "sum")).toThrow(/can't be used on the Name/);
    expect(() => addProperty(projects.id, owner.id, { name: "x", type: "rollup", config: { relationPropertyId: "nope", targetPropertyId: "title", function: "count" } })).toThrow(/relation/);
    expect(() => updateProperty(projects.id, sum.id, owner.id, { type: "number" })).toThrow(/can't be converted/);
    // Edit a linked row: the rollup follows.
    const taskA = [...Object.keys(getDatabase(tasks.id, owner.id).values)].find((id) => named(id) === "A")!;
    setRowValues(taskA, owner.id, { [points.id]: 10 });
    expect(value(sum)).toBe(15);
    trashPage(taskA, owner.id);
    expect(value(sum)).toBe(5);
    restorePage(taskA, owner.id);
    // Change the rollup's function.
    updateProperty(projects.id, sum.id, owner.id, { config: { function: "min" } });
    expect(value(sum)).toBe(5);
    // The rollup stays out of the text snapshot: it would go stale when other rows change.
    expect(pageText(site.id)).not.toContain("Sum");
  });

  it("only counts the linked rows a member can open", () => {
    const priv = createDatabase({ userId: owner.id, title: "Private work", private: true });
    const shared = createDatabase({ userId: owner.id, title: "Shared work" });
    const link = addProperty(shared.id, owner.id, { name: "Items", type: "relation", config: { databaseId: priv.id } });
    const count = addProperty(shared.id, owner.id, { name: "How many", type: "rollup", config: { relationPropertyId: link.id, targetPropertyId: "title", function: "count" } });
    const item = createRow(priv.id, owner.id, { title: "Hidden item" });
    const row = createRow(shared.id, owner.id, { title: "Row" });
    setRowValues(row.id, owner.id, { [link.id]: [item.id] });
    expect(getDatabase(shared.id, owner.id).values[row.id]![count.id]).toBe(1);
    expect(getDatabase(shared.id, member.id).values[row.id]?.[count.id]).toBe(0);
  });

});

describe("title column name and number formats", () => {
  it("renames the title column, and blank or Name goes back to the default", () => {
    const page = newDb();
    expect(getDatabase(page.id, owner.id).titleName).toBe("Name");
    expect(updateDatabase(page.id, owner.id, { titleName: "  Company " })).toEqual({ titleName: "Company", subItems: null, dependencies: null });
    expect(getDatabase(page.id, owner.id).titleName).toBe("Company");
    const copy = createPage({ userId: owner.id, title: "Copy" });
    copyDatabaseSchema(page.id, copy.id);
    expect(getDatabase(copy.id, owner.id).titleName).toBe("Company");
    updateDatabase(page.id, owner.id, { titleName: "" });
    expect(getDatabase(page.id, owner.id).titleName).toBe("Name");
    const priv = createDatabase({ userId: owner.id, title: "Mine", private: true });
    expect(() => updateDatabase(priv.id, member.id, { titleName: "x" })).toThrow(/not found/);
  });

  it("keeps a number's format in its config, shows it in the text snapshot, and drops it on a type change", () => {
    const page = newDb();
    const salary = addProperty(page.id, owner.id, { name: "Salary", type: "number", config: { format: "euro" } });
    expect(salary.config).toEqual({ format: "euro" });
    const row = createRow(page.id, owner.id, { title: "Acme", values: { [salary.id]: 86000 } });
    expect(pageText(row.id)).toContain("Salary: €86,000");
    // A rename keeps the format; a new format replaces it; "number" clears it.
    expect(updateProperty(page.id, salary.id, owner.id, { name: "Pay" }).config).toEqual({ format: "euro" });
    expect(updateProperty(page.id, salary.id, owner.id, { config: { format: "dollar" } }).config).toEqual({ format: "dollar" });
    expect(pageText(row.id)).toContain("Pay: $86,000");
    expect(updateProperty(page.id, salary.id, owner.id, { config: { format: "number" } }).config).toBeNull();
    updateProperty(page.id, salary.id, owner.id, { config: { format: "percent" } });
    expect(updateProperty(page.id, salary.id, owner.id, { type: "text" }).config).toBeNull();
    expect(() => addProperty(page.id, owner.id, { name: "Bad", type: "number", config: { format: "doubloons" } })).toThrow(/number format/);
    const copy = createPage({ userId: owner.id, title: "Copy" });
    addProperty(page.id, owner.id, { name: "Rate", type: "number", config: { format: "percent" } });
    copyDatabaseSchema(page.id, copy.id);
    expect(listProperties(copy.id).find((p) => p.name === "Rate")!.config).toEqual({ format: "percent" });
  });
});
