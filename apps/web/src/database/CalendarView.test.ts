import { describe, expect, it } from "vitest";
import { dayKey, monthGrid } from "./CalendarView";
import { linkHref } from "./cells";

describe("monthGrid", () => {
  it("covers a month in whole Sunday-to-Saturday weeks", () => {
    const weeks = monthGrid(new Date(2026, 10, 15)); // November 2026 starts on a Sunday
    expect(weeks).toHaveLength(5);
    expect(dayKey(weeks[0]![0]!)).toBe("2026-11-01");
    expect(dayKey(weeks[4]![6]!)).toBe("2026-12-05");
    expect(weeks.flat().every((d, i, all) => i === 0 || d.getTime() > all[i - 1]!.getTime())).toBe(true);
  });

  it("spills into the neighbouring months when a month starts midweek", () => {
    const weeks = monthGrid(new Date(2026, 9, 1)); // October 2026 starts on a Thursday
    expect(dayKey(weeks[0]![0]!)).toBe("2026-09-27");
    expect(weeks.flat().length % 7).toBe(0);
    expect(dayKey(weeks.at(-1)!.at(-1)!) >= "2026-10-31").toBe(true);
  });

  it("formats a day the way dates are stored", () => {
    expect(dayKey(new Date(2026, 0, 5))).toBe("2026-01-05");
  });
});

describe("linkHref", () => {
  it("links web addresses, emails and phone numbers", () => {
    expect(linkHref("url", "https://kestra.app/x")).toBe("https://kestra.app/x");
    expect(linkHref("url", "kestra.app")).toBe("https://kestra.app");
    expect(linkHref("email", "a@b.co")).toBe("mailto:a@b.co");
    expect(linkHref("phone", "+1 (787) 555-0100")).toBe("tel:+17875550100");
  });

  it("never links a script or a value that isn't one", () => {
    expect(linkHref("url", "javascript:alert(1)")).toBeNull();
    expect(linkHref("url", "data:text/html,hi")).toBeNull();
    expect(linkHref("url", "just words")).toBeNull();
    expect(linkHref("email", "not an email")).toBeNull();
    expect(linkHref("text", "https://x.test")).toBeNull();
  });
});
