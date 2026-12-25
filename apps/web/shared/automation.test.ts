import { describe, expect, it } from "vitest";
import { cleanAutomationSteps, cleanWhen, needsPage, repeatWords, stepsProblem, whenProblem, whenText, type When } from "./automation.ts";
import type { QProperty } from "./dbquery.ts";

const or = { zone: "America/Puerto_Rico", tomorrow: "2026-12-24" };
const props = [
  { id: "title", name: "Name", type: "title", options: [], config: {} },
  { id: "st", name: "Status", type: "status", options: [{ id: "d", name: "Done" }], config: {} },
  { id: "at", name: "Created", type: "created_time", options: [], config: {} },
] as unknown as QProperty[];
const say = (w: When) => whenText(w, props, (_p, v) => (v === "d" ? "Done" : String(v)));

describe("an automation's triggers", () => {
  it("are kept as they're understood", () => {
    expect(cleanWhen({ match: "all", triggers: [{ on: "added", more: 1 }, { on: "edited", property: "st", op: "is", value: "d" }, { on: "edited" }] }, or)).toEqual({
      match: "all",
      triggers: [{ on: "added" }, { on: "edited", property: "st", op: "is", value: "d" }, { on: "edited", property: "any" }],
    });
    expect(() => cleanWhen({ triggers: [{ on: "deleted" }] }, or)).toThrow(/A trigger is/);
  });

  it("have a schedule only on its own", () => {
    const schedule = { on: "schedule", repeat: { every: 1, unit: "day", time: "09:00" } };
    expect(cleanWhen({ triggers: [schedule] }, or).triggers[0]).toMatchObject({ on: "schedule", repeat: { every: 1, unit: "day", time: "09:00", zone: or.zone } });
    expect(() => cleanWhen({ triggers: [schedule, { on: "added" }] }, or)).toThrow(/can't be combined/);
  });

  it("say what they lack", () => {
    const one = (t: When["triggers"][number]): When => ({ match: "any", triggers: [t] });
    expect(whenProblem({ match: "any", triggers: [] }, props)).toBe("Choose when it runs");
    expect(whenProblem(one({ on: "edited", property: "gone" }), props)).toMatch(/deleted/);
    expect(whenProblem(one({ on: "edited", property: "at" }), props)).toMatch(/automatically/);
    expect(whenProblem(one({ on: "edited", property: "st", op: "is", value: null }), props)).toMatch(/has to be/);
    expect(whenProblem(one({ on: "edited", property: "st", op: "is", value: "d" }), props)).toBeNull();
  });

  it("read as a sentence", () => {
    expect(say({ match: "any", triggers: [{ on: "added" }, { on: "edited", property: "st", op: "is", value: "d" }] })).toBe("A page is added or Status is set to Done");
    expect(say({ match: "all", triggers: [{ on: "edited", property: "title" }, { on: "edited", property: "any" }] })).toBe("Name is edited and any property is edited");
    const base = { time: "09:00", start: "2026-12-24", zone: or.zone };
    expect(repeatWords({ ...base, every: 1, unit: "week", days: [1, 2, 3, 4, 5] })).toBe("Every weekday at 9:00 AM");
    expect(repeatWords({ ...base, every: 1, unit: "week", days: [1] })).toBe("Every Monday at 9:00 AM");
    expect(repeatWords({ ...base, every: 1, unit: "month", on: 31 })).toBe("Every month on the last day at 9:00 AM");
  });
});

describe("an automation's steps", () => {
  it("leave out the ones that need somebody at the page", () => {
    const steps = cleanAutomationSteps([{ do: "open" }, { do: "confirm" }, { do: "archive_pages", database: "db", which: "this" }]);
    expect(steps.map((s) => s.do)).toEqual(["archive_pages"]);
    expect(needsPage(steps)).toBe(true);
    expect(stepsProblem([])).toBe("Choose what it does");
  });
});
