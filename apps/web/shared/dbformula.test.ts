import { describe, expect, it } from "vitest";
import { checkFormula, computeFormulas, formulaTypes, previewFormula, renameInFormula, type FormulaProperty, type FormulaRow } from "./dbformula.ts";

const props: FormulaProperty[] = [
  { id: "pts", name: "Points", type: "number", options: [] },
  { id: "done", name: "Done", type: "checkbox", options: [] },
  { id: "due", name: "Due", type: "date", options: [] },
  { id: "notes", name: "Notes", type: "text", options: [] },
  {
    id: "stage",
    name: "Stage",
    type: "select",
    options: [
      { id: "o1", name: "Idea" },
      { id: "o2", name: "Live" },
    ],
  },
  {
    id: "tags",
    name: "Tags",
    type: "multi_select",
    options: [
      { id: "t1", name: "red" },
      { id: "t2", name: "blue" },
    ],
  },
  { id: "who", name: "Owner", type: "person", options: [] },
  { id: "made", name: "Created", type: "created_time", options: [] },
];

const row = (values: Record<string, unknown>, title = "Launch"): FormulaRow => ({ id: "r1", title, values });
const NOW = new Date(2026, 9, 26, 15, 0); // Oct 26 2026, 3 pm local
const ctx = { names: (id: string) => ({ u1: "Ryan", u2: "Ana" })[id] ?? "", now: NOW };

/** One formula's value for a row. */
function run(expression: string, values: Record<string, unknown> = {}, title?: string) {
  const f: FormulaProperty = { id: "f", name: "F", type: "formula", options: [], config: { expression } };
  const r = row({ ...values }, title);
  computeFormulas([...props, f], [r], ctx);
  return r.values.f;
}
const typeOf = (expression: string) => checkFormula(expression, props, ctx);

describe("formula evaluator", () => {
  it("does arithmetic with precedence", () => {
    expect(run('prop("Points") * 2', { pts: 5 })).toBe(10);
    expect(run("1 + 2 * 3")).toBe(7);
    expect(run("(1 + 2) * 3")).toBe(9);
    expect(run("2 ^ 3 ^ 2")).toBe(512);
    expect(run("-2 ^ 2")).toBe(-4);
    expect(run("10 % 4")).toBe(2);
    expect(run("0.1 + 0.2")).toBe(0.3);
    expect(run("7 / 2")).toBe(3.5);
  });

  it("treats empty numbers as nothing to multiply, but 0 to add", () => {
    expect(run('prop("Points") * 2')).toBeUndefined();
    expect(run('prop("Points") + 1')).toBe(1);
    expect(run("1 / 0")).toBeUndefined();
  });

  it("branches with if, ifs and the ternary", () => {
    expect(run('if(prop("Done"), "✅", "")', { done: true })).toBe("✅");
    expect(run('if(prop("Done"), "✅", "")')).toBeUndefined();
    expect(run('prop("Points") > 3 ? "big" : "small"', { pts: 5 })).toBe("big");
    expect(run('ifs(prop("Points") > 8, "XL", prop("Points") > 3, "M", "S")', { pts: 5 })).toBe("M");
    // "" next to a number means "nothing": the result is a number column.
    expect(typeOf('if(prop("Done"), prop("Points"), "")').resultType).toBe("number");
  });

  it("combines conditions with and / or / not in both spellings", () => {
    expect(run('prop("Done") and prop("Points") > 1', { done: true, pts: 2 })).toBe(true);
    expect(run('prop("Done") && prop("Points") > 1', { done: true, pts: 0 })).toBeUndefined();
    expect(run('or(prop("Done"), prop("Points") == 2)', { pts: 2 })).toBe(true);
    expect(run('not prop("Done")')).toBe(true);
    expect(run('!prop("Done")', { done: true })).toBeUndefined();
    expect(run('not(empty(prop("Notes")))', { notes: "hi" })).toBe(true);
    expect(typeOf('prop("Done") or false').resultType).toBe("checkbox");
  });

  it("works with text", () => {
    expect(run('concat(prop("Name"), " (", prop("Stage"), ")")', { stage: "o2" })).toBe("Launch (Live)");
    expect(run('"Total: " + prop("Points")', { pts: 3 })).toBe("Total: 3");
    expect(run('length(prop("Notes"))', { notes: "hello" })).toBe(5);
    expect(run('prop("Notes").upper()', { notes: "hi" })).toBe("HI");
    expect(run('format(prop("Points"))', { pts: 1.5 })).toBe("1.5");
    expect(run('contains(prop("Notes"), "ell")', { notes: "hello" })).toBe(true);
    expect(run('replaceAll(prop("Notes"), "[aeiou]", "*")', { notes: "hello" })).toBe("h*ll*");
    expect(run('test(prop("Notes"), "^h")', { notes: "hello" })).toBe(true);
    expect(run('substring("kestra", 0, 3)')).toBe("kes");
    expect(run('padStart(format(7), 3, "0")')).toBe("007");
    expect(run('toNumber("42") + 1')).toBe(43);
  });

  it("reads multi-selects and people as lists of names", () => {
    expect(run('prop("Tags").length()', { tags: ["t1", "t2"] })).toBe(2);
    expect(run('join(prop("Tags"), " / ")', { tags: ["t1", "t2"] })).toBe("red / blue");
    expect(run('prop("Tags").includes("blue")', { tags: ["t2"] })).toBe(true);
    expect(run('prop("Owner").first()', { who: ["u2"] })).toBe("Ana");
    expect(run('prop("Tags").map(upper(current)).join(",")', { tags: ["t1", "t2"] })).toBe("RED,BLUE");
    expect(run('prop("Tags").filter(current != "red").length()', { tags: ["t1", "t2"] })).toBe(1);
    expect(run("sum([1, 2, 3])")).toBe(6);
    // A list result shows as text.
    expect(run('prop("Tags")', { tags: ["t1", "t2"] })).toBe("red, blue");
    expect(typeOf('prop("Tags")').resultType).toBe("text");
  });

  it("reads a date range as its start, with dateStart and dateEnd for its ends", () => {
    const range = { due: "2026-10-01/2026-10-05" };
    expect(run('prop("Due")', range)).toBe("2026-10-01");
    expect(run('dateEnd(prop("Due"))', range)).toBe("2026-10-05");
    expect(run('dateStart(prop("Due"))', range)).toBe("2026-10-01");
    expect(run('dateBetween(dateEnd(prop("Due")), dateStart(prop("Due")), "days")', range)).toBe(4);
    expect(run('dateEnd(prop("Due"))', { due: "2026-10-01" })).toBe("2026-10-01");
  });

  it("does date math", () => {
    expect(run('dateAdd(prop("Due"), 2, "weeks")', { due: "2026-10-01" })).toBe("2026-10-15");
    expect(run('dateAdd(prop("Due"), 1, "months")', { due: "2026-01-31" })).toBe("2026-02-28");
    expect(run('dateSubtract(prop("Due"), 1, "years")', { due: "2026-10-01T09:30" })).toBe("2025-10-01T09:30");
    expect(run('dateBetween(prop("Due"), parseDate("2026-10-01"), "days")', { due: "2026-10-26" })).toBe(25);
    expect(run('dateBetween(parseDate("2026-03-15"), parseDate("2026-01-20"), "months")')).toBe(1);
    expect(run('dateBetween(parseDate("2026-01-20"), parseDate("2026-03-15"), "months")')).toBe(-1);
    expect(run('dateBetween(prop("Due"), now(), "days")', { due: "2026-10-30" })).toBe(3);
    expect(run("today()")).toBe("2026-10-26");
    expect(run("now()")).toBe("2026-10-26T15:00");
    expect(run('formatDate(prop("Due"), "MMM D, YYYY")', { due: "2026-07-04" })).toBe("Jul 4, 2026");
    expect(run('formatDate(prop("Due"), "dddd [the] Do")', { due: "2026-07-04" })).toBe("Saturday the 4th");
    expect(run('year(prop("Due")) * 100 + month(prop("Due"))', { due: "2026-07-04" })).toBe(202607);
    expect(run('day(prop("Due"))', { due: "2026-10-26" })).toBe(1); // a Monday
    expect(run('week(parseDate("2026-01-01"))')).toBe(1);
    expect(run('prop("Due") > today()', { due: "2026-11-01" })).toBe(true);
    expect(run('dateAdd(prop("Due"), 1, "days")')).toBeUndefined();
    expect(typeOf('dateAdd(prop("Due"), 1, "days")').resultType).toBe("date");
  });

  it("reads created time in local wall-clock time", () => {
    const created = new Date(2026, 9, 20, 23, 30).toISOString();
    expect(run('formatDate(prop("Created"), "YYYY-MM-DD HH:mm")', { made: created })).toBe("2026-10-20 23:30");
  });

  it("names values with let and lets", () => {
    expect(run('let(x, prop("Points") * 2, x + 1)', { pts: 4 })).toBe(9);
    expect(run("lets(a, 2, b, a * 3, a + b)")).toBe(8);
  });

  it("finds properties by exact name, then case-insensitively, and the title by its name", () => {
    expect(run('prop("points") + 1', { pts: 1 })).toBe(2);
    expect(run('prop("Name")', {}, "Hello")).toBe("Hello");
  });

  it("lets a formula read another formula, and refuses cycles", () => {
    const a: FormulaProperty = { id: "a", name: "A", type: "formula", options: [], config: { expression: 'prop("Points") * 2' } };
    const b: FormulaProperty = { id: "b", name: "B", type: "formula", options: [], config: { expression: 'prop("A") + 1' } };
    const r = row({ pts: 3 });
    computeFormulas([...props, a, b], [r], ctx);
    expect(r.values).toMatchObject({ a: 6, b: 7 });
    const c: FormulaProperty = { id: "c", name: "C", type: "formula", options: [], config: { expression: 'prop("D")' } };
    const d: FormulaProperty = { id: "d", name: "D", type: "formula", options: [], config: { expression: 'prop("C") + 1' } };
    const types = formulaTypes([...props, a, b, c, d], ctx);
    expect(types.get("b")).toEqual({ resultType: "number" });
    expect(types.get("c")?.error).toMatch(/reading itself/);
  });

  it("explains errors", () => {
    expect(typeOf('prop("Nope")').error).toBe('There\'s no property named "Nope"');
    expect(typeOf("nope(1)").error).toMatch(/no function called nope/);
    expect(typeOf('"a" * 2').error).toMatch(/\* needs a number, not text/);
    expect(typeOf('if(prop("Done"), 1, "a")').error).toMatch(/same type/);
    expect(typeOf("1 +").error).toMatch(/ends too soon/);
    expect(typeOf("(1 + 2").error).toMatch(/closing \)/);
    expect(typeOf('"abc').error).toMatch(/closing quote/);
    expect(typeOf("1 = 1").error).toMatch(/==/);
    expect(typeOf("dateAdd(1, 2)").error).toMatch(/takes 3 arguments/);
    expect(typeOf('prop("Due") + 1').error).toMatch(/dateAdd/);
    expect(typeOf("current + 1").error).toMatch(/map\(\)/);
    expect(typeOf("1 +").at).toBe(3);
  });

  it("refuses patterns that could run forever", () => {
    expect(run('test("aaaaaaaaaaaaaaaaaaaaaaaaaaaaa!", "(a+)+$")')).toBeUndefined();
    const p = previewFormula('test("aaaa!", "(a+)+$")', props, row({}), ctx);
    expect(p.error).toMatch(/repeated group/);
  });

  it("stops formulas that do too much work", () => {
    const p = previewFormula('split(repeat("a", 9000), "").map(split(repeat("b", 100), "").length()).length()', props, row({}), ctx);
    expect(p.error).toMatch(/too much work/);
  });

  it("previews a draft against a row", () => {
    expect(previewFormula('prop("Points") * 10', props, row({ pts: 2 }), ctx)).toEqual({ resultType: "number", value: 20 });
    expect(previewFormula('prop("Points") *', props, row({ pts: 2 }), ctx).error).toBeTruthy();
    expect(previewFormula("", props, row({}), ctx)).toEqual({ resultType: "text", value: undefined });
  });

  it("follows a renamed property", () => {
    expect(renameInFormula('prop("Points") * 2 + prop( "Points" ) + prop("Other")', "Points", "Story points")).toBe(
      'prop("Story points") * 2 + prop( "Story points" ) + prop("Other")',
    );
    expect(renameInFormula('prop("A")', "A", 'Say "hi"')).toBe('prop("Say \\"hi\\"")');
    expect(run('prop("Say \\"hi\\"")', {})).toBeUndefined();
  });
});
