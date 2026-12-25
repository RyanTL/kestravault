import { describe, expect, it } from "vitest";
import { arrowPath, DAY_WIDTH, barGeometry, dayAt, timelineTicks, timelineWindow } from "./timeline";

describe("timeline geometry", () => {
  it("anchors the axis on a week's Sunday or a month's first day", () => {
    expect(timelineWindow("2026-10-26", "week").start).toBe("2026-08-30"); // a Sunday
    expect(timelineWindow("2026-10-26", "month").start).toBe("2026-04-01");
    expect(timelineWindow("2026-10-26", "day")).toMatchObject({ start: "2026-10-05", days: 112 });
  });

  it("places a range's bar from its first day through its last", () => {
    const w = DAY_WIDTH.day;
    expect(barGeometry("2026-10-01/2026-10-05", "2026-09-30", "day")).toEqual({ left: w, width: 5 * w });
    expect(barGeometry("2026-10-01", "2026-09-30", "day")).toEqual({ left: w, width: w });
    expect(barGeometry("2026-10-01T09:00/2026-10-02T10:00", "2026-10-01", "week")).toEqual({ left: 0, width: 2 * DAY_WIDTH.week });
    expect(dayAt(w * 3 + 1, "2026-09-30", "day")).toBe("2026-10-03");
  });

  it("labels months above days, weeks or months below", () => {
    const day = timelineTicks("2026-10-30", 5, "day");
    expect(day.top.map((t) => t.width / DAY_WIDTH.day)).toEqual([2, 3]); // Oct 30–31, Nov 1–3
    expect(day.bottom.map((t) => t.label)).toEqual(["30", "31", "1", "2", "3"]);
    expect(day.bottom.filter((t) => t.weekend).map((t) => t.label)).toEqual(["31", "1"]);
    const week = timelineTicks("2026-10-04", 21, "week");
    expect(week.bottom).toHaveLength(3);
    const month = timelineTicks("2026-11-01", 92, "month");
    expect(month.top.map((t) => t.label)).toEqual(["2026", "2027"]);
    expect(month.bottom.map((t) => t.width / DAY_WIDTH.month)).toEqual([30, 31, 31]); // Nov, Dec, Jan
  });
});

describe("arrowPath", () => {
  it("goes straight across when there's room, and around when there isn't", () => {
    expect(arrowPath(0, 18, 100, 54, 36)).toBe("M0 18 L5 18 Q10 18 10 23 L10 49 Q10 54 15 54 L100 54");
    // Around: along the top edge of the blocked bar's row (y 36).
    expect(arrowPath(100, 18, 60, 54, 36)).toContain(" 36");
  });
});
