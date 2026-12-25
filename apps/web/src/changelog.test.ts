import { describe, expect, it } from "vitest";
import { RELEASES, releaseDay, releaseWhen, type Release } from "./changelog";

describe("changelog", () => {
  it("dates every release with a time and offset, newest first", () => {
    const times = RELEASES.map((r) => {
      expect(r.id).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d[+-]\d\d:\d\d$/);
      return new Date(r.id).getTime();
    });
    expect(times.every((t) => !Number.isNaN(t))).toBe(true);
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(new Set(RELEASES.map((r) => r.id)).size).toBe(RELEASES.length);
  });

  it("names the day relative to now", () => {
    const at = (iso: string): Release => ({ id: iso, title: "", changes: [] });
    const now = new Date(2026, 9, 18, 23, 0);
    const local = (d: number, h: number) => new Date(2026, 9, d, h, 30).toISOString().replace(/\.\d+Z$/, "+00:00");
    expect(releaseDay(at(local(18, 9)), now)).toBe("Today");
    expect(releaseDay(at(local(17, 22)), now)).toBe("Yesterday");
    expect(releaseDay(at(local(16, 9)), now)).toContain("16");
    expect(releaseWhen(at(local(18, 9)), now)).toMatch(/9:30/);
    expect(releaseWhen(at(local(16, 9)), now)).toContain("16");
  });
});
