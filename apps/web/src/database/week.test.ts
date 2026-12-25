import { describe, expect, it } from "vitest";
import { hoursOf, layWeek, minutesOf, moveToDay, moveToTime, resizeTime, stepWeek, timeAt, weekDays } from "./week";

const at = (v: string) => minutesOf(v);

describe("weekDays", () => {
  it("starts on Sunday, and leaves weekends out when asked", () => {
    expect(weekDays("2026-12-23", true)).toEqual(["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26"]);
    expect(weekDays("2026-12-26", false)).toEqual(["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"]);
  });

  it("shows a few days from the anchor on a narrow screen, and steps by as many", () => {
    expect(weekDays("2026-12-24", true, 3)).toEqual(["2026-12-24", "2026-12-25", "2026-12-26"]);
    expect(weekDays("2026-12-24", false, 3)).toEqual(["2026-12-24", "2026-12-25", "2026-12-28"]);
    expect(stepWeek("2026-12-24", 1, false, 3)).toBe("2026-12-29");
    expect(stepWeek("2026-12-29", -1, false, 3)).toBe("2026-12-24");
    expect(stepWeek("2026-12-24", 1, true)).toBe("2026-12-31");
  });
});

describe("layWeek", () => {
  const days = weekDays("2026-12-23", true);
  const lay = (...values: string[]) => layWeek(values.map((value, i) => ({ item: i, value })), days);

  it("puts times among the hours and days in the strip", () => {
    const { blocks, bars, lanes } = lay("2026-12-23T09:00", "2026-12-23", "2026-12-19/2026-12-22", "2026-12-22T10:00/2026-12-24T10:00", "2027-01-05");
    expect(blocks).toEqual([{ item: 0, col: 3, from: 540, to: 600, lane: 0, lanes: 1, starts: true, ends: true }]);
    expect(bars.map((b) => [b.item, b.from, b.to, b.starts, b.ends])).toEqual([
      [2, 0, 2, false, true],
      [3, 2, 4, true, true],
      [1, 3, 3, true, true],
    ]);
    expect(lanes).toBe(2);
  });

  it("shows one past midnight on both days", () => {
    const { blocks } = lay("2026-12-23T22:00/2026-12-24T01:30");
    expect(blocks.map((b) => [b.col, b.from, b.to, b.starts, b.ends])).toEqual([
      [3, 1320, 1440, true, false],
      [4, 0, 90, false, true],
    ]);
  });

  it("puts the ones at the same time side by side, and only those", () => {
    const { blocks } = lay("2026-12-23T09:00/2026-12-23T11:00", "2026-12-23T10:00", "2026-12-23T11:00", "2026-12-23T14:00");
    expect(blocks.map((b) => [b.item, b.lane, b.lanes])).toEqual([
      [0, 0, 2],
      [1, 1, 2],
      [2, 0, 1],
      [3, 0, 1],
    ]);
  });

  it("skips a range that only covers hidden days", () => {
    const { bars } = layWeek([{ item: 1, value: "2026-12-26/2026-12-27" }, { item: 2, value: "2026-12-25/2026-12-28" }], weekDays("2026-12-23", false));
    expect(bars).toEqual([{ item: 2, from: 4, to: 4, lane: 0, starts: true, ends: false }]);
  });
});

describe("dragging", () => {
  it("counts minutes across a clock change without losing any", () => {
    expect(timeAt(at("2026-03-08T01:30") + 60)).toBe("2026-03-08T02:30");
    expect(hoursOf("2026-12-23")).toBeNull();
  });

  it("moves to a time, keeping its length", () => {
    expect(moveToTime("2026-12-23T09:00/2026-12-23T10:30", at("2026-12-24T23:00"))).toBe("2026-12-24T23:00/2026-12-25T00:30");
    expect(moveToTime("2026-12-23T09:00", at("2026-12-24T08:15"))).toBe("2026-12-24T08:15");
    expect(moveToTime("2026-12-23", at("2026-12-23T08:00"))).toBe("2026-12-23T08:00");
    expect(moveToTime(null, at("2026-12-23T08:00"))).toBe("2026-12-23T08:00");
  });

  it("moves to a day: a time is dropped, a range keeps its length", () => {
    expect(moveToDay("2026-12-23T09:00/2026-12-23T10:30", "2026-12-25")).toBe("2026-12-25");
    expect(moveToDay("2026-12-23/2026-12-24", "2026-12-25")).toBe("2026-12-25/2026-12-26");
    expect(moveToDay(null, "2026-12-25")).toBe("2026-12-25");
  });

  it("changes a start or an end, never past the other", () => {
    expect(resizeTime("2026-12-23T09:00", "end", at("2026-12-23T11:30"))).toBe("2026-12-23T09:00/2026-12-23T11:30");
    expect(resizeTime("2026-12-23T09:00", "end", at("2026-12-23T08:00"))).toBe("2026-12-23T09:00/2026-12-23T09:15");
    expect(resizeTime("2026-12-23T09:00/2026-12-23T10:00", "start", at("2026-12-23T12:00"))).toBe("2026-12-23T09:45/2026-12-23T10:00");
  });
});
