import { describe, expect, it } from "vitest";
import { reminderDate } from "./mention.ts";
import { defaultRemind, fitRemind, isDue, remindAt, remindLabel, remindersFor } from "./reminder.ts";

const at = (v: string, r: Parameters<typeof remindAt>[1], zone = "America/New_York") => new Date(remindAt(v, r, zone)).toISOString();

describe("when a reminder goes off", () => {
  it("counts back from a time", () => {
    expect(at("2026-12-25T09:00", "0m")).toBe("2026-12-25T14:00:00.000Z");
    expect(at("2026-12-25T09:00", "30m")).toBe("2026-12-25T13:30:00.000Z");
    expect(at("2026-12-25T01:00", "2h")).toBe("2026-12-25T04:00:00.000Z");
  });
  it("comes at 9:00 AM when it's counted in days", () => {
    expect(at("2026-12-25", "0d")).toBe("2026-12-25T14:00:00.000Z");
    expect(at("2026-12-25T18:00", "1d")).toBe("2026-12-24T14:00:00.000Z");
    expect(at("2027-01-03", "1w")).toBe("2026-12-27T14:00:00.000Z");
  });
  it("goes by the start of a range, and by the clock across daylight saving", () => {
    expect(at("2026-12-25/2026-12-28", "2d")).toBe("2026-12-23T14:00:00.000Z");
    expect(at("2026-11-02", "2d")).toBe("2026-10-31T13:00:00.000Z"); // still summer time two days before
  });
});

describe("what a date offers", () => {
  it("has minutes and hours only with a time", () => {
    expect(remindersFor("2026-12-25").map(remindLabel)).toEqual([
      "On day of event (9:00 AM)",
      "1 day before (9:00 AM)",
      "2 days before (9:00 AM)",
      "1 week before (9:00 AM)",
    ]);
    expect(remindersFor("2026-12-25T09:00").map(remindLabel).slice(0, 7)).toEqual([
      "At time of event",
      "5 minutes before",
      "10 minutes before",
      "15 minutes before",
      "30 minutes before",
      "1 hour before",
      "2 hours before",
    ]);
  });
  it("keeps a reminder through gaining or losing the time", () => {
    expect(fitRemind("1d", "2026-12-25T09:00")).toBe("1d");
    expect(fitRemind("30m", "2026-12-25")).toBe("0d");
    expect(fitRemind("0d", "2026-12-25T09:00")).toBe("0m");
    expect(fitRemind("1w", "2026-12-25T09:00")).toBe("2d");
    expect(fitRemind("soon", "2026-12-25")).toBeNull();
    expect(defaultRemind("2026-12-25")).toBe("0d");
  });
  it("is due from that day on", () => {
    const now = new Date(2026, 11, 25, 8, 0);
    expect(isDue("2026-12-25T18:00", now)).toBe(true);
    expect(isDue("2026-12-26", now)).toBe(false);
  });
});

describe("@remind", () => {
  const now = new Date(2026, 11, 23, 12, 0); // a Wednesday
  it("reads a day, a time or both", () => {
    expect(reminderDate("remind friday 9am", now)).toBe("2026-12-25T09:00");
    expect(reminderDate("remind me on friday at 9am", now)).toBe("2026-12-25T09:00");
    expect(reminderDate("reminder dec 31", now)).toBe("2026-12-31");
    expect(reminderDate("remind 7pm", now)).toBe("2026-12-23T19:00");
    expect(reminderDate("remind at 9am", now)).toBe("2026-12-24T09:00");
  });
  it("offers tomorrow until a date is typed", () => {
    for (const q of ["rem", "remind", "remind me", "remind me ", "remind f"]) expect(reminderDate(q, now)).toBe("2026-12-24");
    for (const q of ["re", "roadmap", "reminders app", ""]) expect(reminderDate(q, now)).toBeNull();
  });
});
