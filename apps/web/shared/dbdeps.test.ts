import { describe, expect, it } from "vitest";
import { shiftDependents, type DependencySettings } from "./dbdeps.ts";

// 2026-12-07 is a Monday.
const run = (dates: Record<string, string>, links: Record<string, string[]>, to: string, settings: Partial<DependencySettings> = {}) =>
  Object.fromEntries(shiftDependents("a", dates.a, to, { shift: "overlap", avoidWeekends: false, ...settings }, (id) => dates[id], (id) => links[id] ?? []));

describe("shifting dependents", () => {
  const dates = { a: "2026-12-07/2026-12-09", b: "2026-12-11/2026-12-14", c: "2026-12-15", d: "2026-12-30" };
  const chain = { a: ["b"], b: ["c"], c: ["d"] };

  it("moves only what would overlap, and what that pushes", () => {
    expect(run(dates, chain, "2026-12-07/2026-12-10")).toEqual({});
    expect(run(dates, chain, "2026-12-07/2026-12-12")).toEqual({ b: "2026-12-13/2026-12-16", c: "2026-12-17" });
    // Ending sooner moves nothing.
    expect(run(dates, chain, "2026-12-01/2026-12-02")).toEqual({});
  });

  it("keeps the time between, either way", () => {
    expect(run(dates, chain, "2026-12-08/2026-12-10", { shift: "keep" })).toEqual({ b: "2026-12-12/2026-12-15", c: "2026-12-16", d: "2026-12-31" });
    expect(run(dates, { a: ["b"] }, "2026-12-06/2026-12-08", { shift: "keep" })).toEqual({ b: "2026-12-10/2026-12-13" });
    // A new start alone leaves the end where it was.
    expect(run(dates, chain, "2026-12-01/2026-12-09", { shift: "keep" })).toEqual({});
    expect(run(dates, chain, "2027-01-01", { shift: "none" })).toEqual({});
  });

  it("avoids weekends without growing or shrinking the work", () => {
    // Three weekdays (Fri, Mon, Tue) stay three.
    const d = { a: "2026-12-10", b: "2026-12-11/2026-12-15", c: "2026-12-16" };
    expect(run(d, { a: ["b"], b: ["c"] }, "2026-12-11", { avoidWeekends: true })).toEqual({ b: "2026-12-14/2026-12-16", c: "2026-12-17" });
    expect(run(d, { a: ["b"] }, "2026-12-14", { avoidWeekends: true, shift: "keep" })).toEqual({ b: "2026-12-15/2026-12-17" });
  });

  it("waits for the hour when both have times", () => {
    const d = { a: "2026-12-07T09:00/2026-12-07T10:00", b: "2026-12-07T10:00/2026-12-07T11:30", c: "2026-12-07" };
    expect(run(d, { a: ["b"] }, "2026-12-07T09:00/2026-12-07T10:30")).toEqual({ b: "2026-12-07T10:30/2026-12-07T12:00" });
    expect(run(d, { a: ["b"] }, "2026-12-07T09:00/2026-12-07T09:30", { shift: "keep" })).toEqual({ b: "2026-12-07T09:30/2026-12-07T11:00" });
  });

  it("takes the later of two blockers, and survives a loop", () => {
    const d = { a: "2026-12-07", b: "2026-12-08", c: "2026-12-08/2026-12-10", d: "2026-12-11" };
    expect(run(d, { a: ["b", "c"], b: ["d"], c: ["d"] }, "2026-12-08")).toEqual({ b: "2026-12-09", c: "2026-12-09/2026-12-11", d: "2026-12-12" });
    expect(run(d, { a: ["b"], b: ["a"] }, "2026-12-08")).toEqual({ b: "2026-12-09" });
  });

  it("applies when a row first gets a date, and skips rows without one", () => {
    expect(run({ b: "2026-12-08" }, { a: ["b"] }, "2026-12-08")).toEqual({ b: "2026-12-09" });
    expect(run({ a: "2026-12-07", c: "2026-12-08" }, { a: ["b"], b: ["c"] }, "2026-12-09")).toEqual({});
  });
});
