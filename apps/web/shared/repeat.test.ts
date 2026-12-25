import { describe, expect, it } from "vitest";
import { cleanRepeat, everyText, lastDue, nextRepeat, repeatText, type Repeat } from "./repeat.ts";

const or = { zone: "America/New_York", tomorrow: "2026-12-24" }; // a Thursday
const make = (r: object): Repeat => cleanRepeat(r, or);
/** The next few, as clocks in New York show them. */
const next = (r: Repeat, from: string, count: number) => {
  const out: string[] = [];
  let at: number | null = Date.parse(from);
  for (let i = 0; i < count; i++) {
    at = nextRepeat(r, at!, i);
    if (at === null) break;
    out.push(new Date(at).toLocaleString("sv-SE", { timeZone: r.zone }).slice(0, 16));
  }
  return out;
};
const now = "2026-12-23T12:00:00-05:00";

describe("when a template repeats", () => {
  it("fills in what's left out", () => {
    expect(make({ unit: "week" })).toEqual({ every: 1, unit: "week", days: [4], time: "00:00", start: "2026-12-24", zone: "America/New_York" });
    expect(make({ unit: "weekday", time: "9am" })).toMatchObject({ unit: "week", days: [1, 2, 3, 4, 5], time: "09:00" });
    expect(make({ unit: "month" }).on).toBe(24);
    expect(make({ unit: "week", days: ["sun", "Monday"] }).days).toEqual([1, 0]);
    expect(make({ unit: "month", weekday: "Friday", on: "last" })).toMatchObject({ weekday: 5, on: 5 });
  });

  it("says what's wrong", () => {
    for (const [r, says] of [
      [null, /how often/],
      [{ unit: "hour" }, /days, weeks, months or years/],
      [{ unit: "day", every: 0 }, /1 to 99/],
      [{ unit: "day", time: "25:00" }, /what time/],
      [{ unit: "week", days: [] }, /at least one day/],
      [{ unit: "week", days: ["someday"] }, /at least one day/],
      [{ unit: "month", on: 32 }, /1 to 31/],
      [{ unit: "month", weekday: 1, on: 6 }, /5 for the last/],
      [{ unit: "day", start: "2026-02-30" }, /is a day/],
      [{ unit: "day", until: "2026-12-01" }, /before it starts/],
      [{ unit: "day", runs: 0 }, /number of times/],
      [{ unit: "day", zone: "Mars/Base" }, /time zone/],
    ] as const)
      expect(() => cleanRepeat(r, or)).toThrow(says);
  });

  it("every day, weekday and few days", () => {
    expect(next(make({ unit: "day", time: "08:00" }), now, 3)).toEqual(["2026-12-24 08:00", "2026-12-25 08:00", "2026-12-26 08:00"]);
    expect(next(make({ unit: "weekday", time: "08:00" }), now, 3)).toEqual(["2026-12-24 08:00", "2026-12-25 08:00", "2026-12-28 08:00"]);
    expect(next(make({ unit: "day", every: 3 }), now, 3)).toEqual(["2026-12-24 00:00", "2026-12-27 00:00", "2026-12-30 00:00"]);
    // From later on, still three days apart from where it started.
    expect(next(make({ unit: "day", every: 3 }), "2026-12-28T12:00:00-05:00", 1)).toEqual(["2026-12-30 00:00"]);
  });

  it("every other week counts weeks from the one it starts in", () => {
    const r = make({ unit: "week", every: 2, days: [1, 5] });
    expect(next(r, now, 4)).toEqual(["2026-12-25 00:00", "2027-01-04 00:00", "2027-01-08 00:00", "2027-01-18 00:00"]);
  });

  it("every month, by day or weekday", () => {
    expect(next(make({ unit: "month", on: 31 }), now, 3)).toEqual(["2026-12-31 00:00", "2027-01-31 00:00", "2027-02-28 00:00"]);
    expect(next(make({ unit: "month", on: 5 }), now, 2)).toEqual(["2027-01-05 00:00", "2027-02-05 00:00"]);
    expect(next(make({ unit: "month", every: 3, on: 24 }), now, 2)).toEqual(["2026-12-24 00:00", "2027-03-24 00:00"]);
    expect(next(make({ unit: "month", weekday: 1, on: 1 }), now, 2)).toEqual(["2027-01-04 00:00", "2027-02-01 00:00"]);
    expect(next(make({ unit: "month", weekday: 5, on: 5 }), now, 3)).toEqual(["2026-12-25 00:00", "2027-01-29 00:00", "2027-02-26 00:00"]);
  });

  it("every year, on February 29 too", () => {
    expect(next(make({ unit: "year", start: "2028-02-29" }), now, 2)).toEqual(["2028-02-29 00:00", "2029-02-28 00:00"]);
    expect(next(make({ unit: "year", every: 2 }), now, 2)).toEqual(["2026-12-24 00:00", "2028-12-24 00:00"]);
  });

  it("keeps the time of day when the clocks change", () => {
    expect(next(make({ unit: "day", time: "09:00", start: "2027-03-13" }), "2027-03-13T10:00:00-05:00", 2)).toEqual(["2027-03-14 09:00", "2027-03-15 09:00"]);
  });

  it("stops after a day or a number of times", () => {
    expect(next(make({ unit: "day", until: "2026-12-25" }), now, 5)).toHaveLength(2);
    expect(next(make({ unit: "day", runs: 3 }), now, 5)).toHaveLength(3);
  });

  it("catches up to the last one missed", () => {
    const r = make({ unit: "day", time: "08:00" });
    const first = nextRepeat(r, Date.parse(now))!;
    expect(new Date(lastDue(r, first, Date.parse("2026-12-27T09:00:00-05:00"))).toISOString()).toBe("2026-12-27T13:00:00.000Z");
    expect(lastDue(r, first, first + 1000)).toBe(first);
  });

  it("formats human-readable repeat schedules", () => {
    expect([null, make({ unit: "day" }), make({ unit: "weekday" }), make({ unit: "week", every: 2 }), make({ unit: "month", every: 6 })].map(everyText)).toEqual(["Off", "Day", "Weekday", "2 weeks", "6 months"]);
    expect(repeatText(make({ unit: "week", every: 2, days: [1, 4], time: "09:00", runs: 10 }))).toBe("every 2 weeks on Monday and Thursday at 9:00 AM (America/New_York), from 2026-12-24, 10 times");
    expect(repeatText(make({ unit: "month", weekday: 5, on: 5 }))).toContain("on the last Friday at 12:00 AM");
  });
});
