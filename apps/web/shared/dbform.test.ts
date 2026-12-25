import { describe, expect, it } from "vitest";
import { REQUIRED, answerProblem, cleanForm, newQuestion, shownQuestions, type AskedQuestion } from "./dbform.ts";

const asked = (over: Partial<AskedQuestion>): AskedQuestion => ({ id: "q", type: "text", label: "Q", required: false, description: "", long: false, dropdown: false, max: null, rules: [], choices: [], ...over });
const choices = ["a", "b", "c"].map((id) => ({ id, name: id }));

describe("form settings", () => {
  it("cleans whatever was stored", () => {
    const f = cleanForm({ title: 4, access: "everyone", notify: ["u1", "u1", 3], submitColor: "teal", questions: [{ id: "p1", max: -2, required: "yes", rules: [{ options: ["o"], show: ["p1", "p2"] }] }, { id: "p1" }, { nope: 1 }, null] });
    expect(f).toMatchObject({ title: "", access: "workspace", notify: ["u1"], submitColor: "default" });
    expect(f.questions).toEqual([newQuestion("p1", { rules: [{ options: ["o"], show: ["p2"] }] })]);
    expect(cleanForm(f)).toEqual(f);
    expect(cleanForm(null).questions).toEqual([]);
  });
});

describe("conditional logic", () => {
  const q = (id: string, rules: { options: string[]; show: string[] }[] = []) => newQuestion(id, { rules });
  const ids = (list: { id: string }[]) => list.map((x) => x.id);

  it("hides a question until an answer shows it, in a chain", () => {
    const all = [q("one", [{ options: ["yes"], show: ["two"] }]), q("two", [{ options: ["x"], show: ["three"] }]), q("three"), q("four")];
    expect(ids(shownQuestions(all, {}))).toEqual(["one", "four"]);
    expect(ids(shownQuestions(all, { one: "yes" }))).toEqual(["one", "two", "four"]);
    expect(ids(shownQuestions(all, { one: ["no", "yes"], two: ["x"] }))).toEqual(["one", "two", "three", "four"]);
    // What a hidden question was answered doesn't count.
    expect(ids(shownQuestions(all, { one: "no", two: ["x"] }))).toEqual(["one", "four"]);
  });

  it("ignores a rule with nothing chosen, and settles two that show each other", () => {
    expect(ids(shownQuestions([q("one", [{ options: [], show: ["two"] }]), q("two")], {}))).toEqual(["one", "two"]);
    expect(ids(shownQuestions([q("a", [{ options: ["x"], show: ["b"] }]), q("b", [{ options: ["x"], show: ["a"] }]), q("c")], { a: "x", b: "x" }))).toEqual(["c"]);
  });
});

describe("answers", () => {
  it("asks for what's required", () => {
    for (const v of [undefined, null, "", "  ", [], false]) expect(answerProblem(asked({ required: true }), v)).toBe(REQUIRED);
    expect(answerProblem(asked({}), "")).toBeNull();
    expect(answerProblem(asked({ type: "files", required: true }), undefined, 0)).toBe(REQUIRED);
    expect(answerProblem(asked({ type: "files" }), undefined, 11)).toMatch(/up to 10/);
  });

  it("checks each type", () => {
    const ok = (type: AskedQuestion["type"], v: string) => answerProblem(asked({ type }), v) === null;
    expect([ok("number", "1,200.5"), ok("number", "-3"), ok("number", "ten")]).toEqual([true, true, false]);
    expect([ok("email", "ana@example.com"), ok("email", "ana@"), ok("email", "a b@c.d")]).toEqual([true, false, false]);
    expect([ok("url", "example.com/a"), ok("url", "https://x.org"), ok("url", "javascript:alert(1)"), ok("url", "hello")]).toEqual([true, true, false, false]);
    expect([ok("date", "2026-12-01"), ok("date", "2026-12-01/2026-12-04"), ok("date", "soon")]).toEqual([true, true, false]);
  });

  it("takes only what's on the list, and no more than allowed", () => {
    expect(answerProblem(asked({ type: "select", choices }), "a")).toBeNull();
    expect(answerProblem(asked({ type: "select", choices }), ["a", "b"])).toMatch(/up to 1/);
    expect(answerProblem(asked({ type: "multi_select", choices, max: 2 }), ["a", "b", "c"])).toMatch(/up to 2/);
    expect(answerProblem(asked({ type: "multi_select", choices }), ["a", "z"])).toMatch(/from the list/);
  });
});
