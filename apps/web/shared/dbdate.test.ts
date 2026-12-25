import { describe, expect, it } from "vitest";
import { addDays, dateEnd, dateStart, daysBetween, joinDate, moveDate, resizeDate, splitDate } from "./dbdate.ts";
import { groupMove } from "./dbgroup.ts";
import { applyView } from "./dbquery.ts";

describe("date ranges", () => {
  it("splits and joins a range, ignoring an end that isn't after the start", () => {
    expect(splitDate("2026-10-01/2026-10-05")).toEqual({ start: "2026-10-01", end: "2026-10-05" });
    expect(splitDate("2026-10-01")).toEqual({ start: "2026-10-01", end: null });
    expect(splitDate("2026-10-05/2026-10-01")).toEqual({ start: "2026-10-05", end: null });
    expect(splitDate("2026-10-01T09:00/2026-10-01T17:30")).toEqual({ start: "2026-10-01T09:00", end: "2026-10-01T17:30" });
    expect(joinDate("2026-10-01", "2026-10-01")).toBe("2026-10-01");
    expect(joinDate("2026-10-01", null)).toBe("2026-10-01");
    expect(dateStart("2026-10-01/2026-10-05")).toBe("2026-10-01");
    expect(dateEnd("2026-10-01/2026-10-05")).toBe("2026-10-05");
    expect(dateEnd("2026-10-01")).toBe("2026-10-01");
  });

  it("counts and adds days across months and daylight saving", () => {
    expect(daysBetween("2026-10-30", "2026-11-02")).toBe(3);
    expect(daysBetween("2026-11-02", "2026-10-30")).toBe(-3);
    expect(addDays("2026-03-07", 2)).toBe("2026-03-09");
  });

  it("moves a range keeping its length and its times", () => {
    expect(moveDate("2026-10-01/2026-10-05", "2026-10-10")).toBe("2026-10-10/2026-10-14");
    expect(moveDate("2026-10-01T09:00/2026-10-02T10:00", "2026-09-30")).toBe("2026-09-30T09:00/2026-10-01T10:00");
    expect(moveDate("2026-10-01", "2026-10-03")).toBe("2026-10-03");
  });

  it("resizes either edge, and never past the other one", () => {
    expect(resizeDate("2026-10-01/2026-10-05", "end", "2026-10-08")).toBe("2026-10-01/2026-10-08");
    expect(resizeDate("2026-10-01/2026-10-05", "start", "2026-09-28")).toBe("2026-09-28/2026-10-05");
    expect(resizeDate("2026-10-01", "end", "2026-10-03")).toBe("2026-10-01/2026-10-03");
    expect(resizeDate("2026-10-01/2026-10-05", "end", "2026-09-20")).toBe("2026-10-01");
    expect(resizeDate("2026-10-01/2026-10-05", "start", "2026-10-09")).toBe("2026-10-05");
  });

  it("sorts by start and moves a range between date groups keeping its length", () => {
    const date = { id: "d", name: "When", type: "date" as const, options: [] };
    const row = (id: string, d: string, position: number) => ({ id, title: id, position, createdAt: 0, values: { d } });
    const rows = [row("a", "2026-10-03", 0), row("b", "2026-10-01/2026-10-09", 1), row("c", "2026-10-02/2026-10-04", 2)];
    expect(applyView(rows, [date], { filters: [], sorts: [{ propertyId: "d", direction: "asc" }] }).map((r) => r.id)).toEqual(["b", "c", "a"]);
    expect(groupMove(date, "2026-10-01/2026-10-03", "day:2026-10-01", "day:2026-10-07", { date: "day" })).toBe("2026-10-07/2026-10-09");
  });
});
