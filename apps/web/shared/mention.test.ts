import { describe, expect, it } from "vitest";
import { dateLabel, dateSuggestions, dateText, mentionTarget, parseMentionTarget, parseRichTitle, plainTitle, richTitle } from "./mention.ts";

// Friday, November 27, 2026, mid-afternoon.
const NOW = new Date(2026, 10, 27, 15, 0);

describe("mention targets", () => {
  it("round-trips each kind", () => {
    for (const m of [
      { kind: "page", id: "abc-123", date: "" },
      { kind: "user", id: "u1", date: "" },
      { kind: "date", id: "", date: "2026-12-01" },
      { kind: "date", id: "", date: "2026-12-01T15:00" },
      { kind: "date", id: "", date: "2026-12-01/2026-12-05" },
    ] as const)
      expect(parseMentionTarget(mentionTarget(m))).toEqual(m);
  });

  it("refuses what isn't a mention", () => {
    expect(parseMentionTarget("https://example.com")).toBeNull();
    expect(parseMentionTarget("/p/")).toBeNull();
    expect(parseMentionTarget("date:tomorrow")).toBeNull();
    expect(parseMentionTarget("date:2026-02-31x")).toBeNull();
  });
});

describe("date labels", () => {
  it("says Today, Tomorrow and Yesterday near today", () => {
    expect(dateLabel("2026-11-27", NOW)).toBe("Today");
    expect(dateLabel("2026-11-28T09:30", NOW)).toBe("Tomorrow 9:30 AM");
    expect(dateLabel("2026-11-26", NOW)).toBe("Yesterday");
    expect(dateLabel("2026-12-01", NOW)).toBe("December 1, 2026");
  });

  it("writes stored text in full, never relative", () => {
    expect(dateText("2026-11-27")).toBe("November 27, 2026");
    expect(dateText("2026-12-01T00:05")).toBe("December 1, 2026 12:05 AM");
    expect(dateText("2026-12-01/2026-12-05")).toBe("December 1, 2026 → December 5, 2026");
  });
});

describe("dates typed after @", () => {
  it("offers today with nothing typed", () => {
    expect(dateSuggestions("", NOW)).toEqual(["2026-11-27"]);
  });

  it("matches today / tomorrow / yesterday while they're typed", () => {
    expect(dateSuggestions("to", NOW)).toEqual(["2026-11-27", "2026-11-28"]);
    expect(dateSuggestions("yest", NOW)).toEqual(["2026-11-26"]);
    expect(dateSuggestions("t", NOW)).toEqual([]);
  });

  it("reads weekdays", () => {
    expect(dateSuggestions("monday", NOW)).toEqual(["2026-11-30"]);
    expect(dateSuggestions("friday", NOW)).toEqual(["2026-12-04"]);
    expect(dateSuggestions("next mon", NOW)).toEqual(["2026-12-07"]);
    expect(dateSuggestions("last friday", NOW)).toEqual(["2026-11-20"]);
  });

  it("reads written and numeric dates, month first", () => {
    expect(dateSuggestions("dec 1", NOW)).toEqual(["2026-12-01"]);
    expect(dateSuggestions("December 25, 2027", NOW)).toEqual(["2027-12-25"]);
    expect(dateSuggestions("1/12", NOW)).toEqual(["2026-01-12"]);
    expect(dateSuggestions("2026-12-01", NOW)).toEqual(["2026-12-01"]);
    expect(dateSuggestions("2/31", NOW)).toEqual([]);
  });

  it("takes a time at the end", () => {
    expect(dateSuggestions("tomorrow 3pm", NOW)).toEqual(["2026-11-28T15:00"]);
    expect(dateSuggestions("dec 1 at 9:30am", NOW)).toEqual(["2026-12-01T09:30"]);
    expect(dateSuggestions("today 12am", NOW)).toEqual(["2026-11-27T00:00"]);
  });

  it("keeps offering the day while a time is half typed", () => {
    expect(dateSuggestions("tomorrow 3", NOW)).toEqual(["2026-11-28"]);
    expect(dateSuggestions("tomorrow at", NOW)).toEqual(["2026-11-28"]);
    expect(dateSuggestions("dec 1 at 9:", NOW)).toEqual(["2026-12-01"]);
    expect(dateSuggestions("roadmap 3", NOW)).toEqual([]);
  });

  it("ignores words that aren't dates", () => {
    expect(dateSuggestions("roadmap", NOW)).toEqual([]);
    expect(dateSuggestions("ryan", NOW)).toEqual([]);
  });
});

describe("titles with mentions", () => {
  const label = (m: { kind: string; id: string; date: string }) => (m.kind === "user" ? "Max" : m.kind === "page" ? "Roadmap" : dateText(m.date));
  it("round-trips text, mentions and literal @ and backslashes", () => {
    const parts = ["1:1 with ", { kind: "user", id: "u1", date: "" }, " re ", { kind: "page", id: "p1", date: "" }, " email a@b.c \\ @[x](/p/no)"] as const;
    const rich = richTitle([...parts], label);
    expect(rich).toBe("1:1 with @[Max](user:u1) re @[Roadmap](/p/p1) email a\\@b.c \\\\ \\@[x](/p/no)");
    expect(parseRichTitle(rich)).toEqual(parts);
  });

  it("reads as words, with @ before people and dates", () => {
    const parts = parseRichTitle("Standup @[x](date:2026-12-01) with @[x](user:u1)");
    expect(plainTitle(parts, label)).toBe("Standup @December 1, 2026 with @Max");
  });

  it("treats a plain title as text", () => {
    expect(parseRichTitle("Ideas @ home")).toEqual(["Ideas @ home"]);
  });
});
