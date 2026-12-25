import { describe, expect, it } from "vitest";
import { NUMBER_FORMATS, formatNumber, guessStatusGroup, numberFormatOf, parseNumberText } from "./dbschema.ts";

describe("the format a property's numbers are shown in", () => {
  const rollup = (fn: "sum" | "percent_empty" | "latest_date") => ({ relationPropertyId: "r", targetPropertyId: "t", function: fn, format: "euro" as const });
  it("is a number's own, or the one set on a formula or rollup that works out a plain number", () => {
    expect(numberFormatOf({ type: "number", config: { format: "percent" } })).toBe("percent");
    expect(numberFormatOf({ type: "number", config: null })).toBeUndefined();
    expect(numberFormatOf({ type: "formula", config: { expression: "1", resultType: "number", format: "euro" } })).toBe("euro");
    expect(numberFormatOf({ type: "formula", config: { expression: "now()", resultType: "date", format: "euro" } })).toBeUndefined();
    expect(numberFormatOf({ type: "rollup", config: rollup("sum") })).toBe("euro");
    expect(numberFormatOf({ type: "rollup", config: rollup("percent_empty") })).toBeUndefined();
    expect(numberFormatOf({ type: "rollup", config: rollup("latest_date") })).toBeUndefined();
  });
});

describe("number formats", () => {
  it("formats numbers according to display format settings", () => {
    expect(formatNumber(86000)).toBe("86000");
    expect(formatNumber(86000, "number_with_commas")).toBe("86,000");
    expect(formatNumber(86000, "euro")).toBe("€86,000");
    expect(formatNumber(1234.5, "dollar")).toBe("$1,234.50");
    expect(formatNumber(-20, "pound")).toBe("-£20");
    expect(formatNumber(0.25, "percent")).toBe("25%");
    expect(formatNumber(0.29, "percent")).toBe("29%");
    expect(formatNumber(1500, "yen")).toBe("¥1,500");
    // Every format renders something with the digits in it.
    for (const f of NUMBER_FORMATS) expect(formatNumber(1000, f)).toMatch(f === "percent" ? /^100,000%$/ : /1,?000/);
  });

  it("reads written numbers back with the format they imply", () => {
    expect(parseNumberText("€86,000")).toEqual({ value: 86000, format: "euro" });
    expect(parseNumberText("$1,234.50")).toEqual({ value: 1234.5, format: "dollar" });
    expect(parseNumberText("CA$12")).toEqual({ value: 12, format: "canadian_dollar" });
    expect(parseNumberText("-£20")).toEqual({ value: -20, format: "pound" });
    expect(parseNumberText("25%")).toEqual({ value: 0.25, format: "percent" });
    expect(parseNumberText("1,200")).toEqual({ value: 1200, format: "number_with_commas" });
    expect(parseNumberText("42")).toEqual({ value: 42, format: "number" });
    expect(parseNumberText("12 kr")).toEqual({ value: 12, format: "krona" });
    for (const bad of ["", "abc", "€", "1,2,3", "12 apples"]) expect(parseNumberText(bad)).toBeNull();
  });

  it("round-trips: what a format shows parses back to the same value and format", () => {
    for (const f of NUMBER_FORMATS) {
      if (f === "number_with_commas" || f === "number") continue;
      const shown = formatNumber(f === "percent" ? 0.5 : 2500, f);
      expect(parseNumberText(shown), `${f}: ${shown}`).toEqual({ value: f === "percent" ? 0.5 : 2500, format: f });
    }
  });
});

describe("guessStatusGroup", () => {
  it("places a status an agent or a pasted table names by its meaning", () => {
    const group = (names: string[]) => names.map(guessStatusGroup);
    expect(group(["Idea", "Next", "Not started", "Backlog", "Pending"])).toEqual(["todo", "todo", "todo", "todo", "todo"]);
    expect(group(["In progress", "Scripting", "Editing", "In review", "En progreso"])).toEqual(Array(5).fill("in_progress"));
    expect(group(["Done", "Published", "Live", "Publicado", "Shipped"])).toEqual(Array(5).fill("complete"));
  });
});
