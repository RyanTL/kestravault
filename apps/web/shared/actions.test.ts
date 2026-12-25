import { describe, expect, it } from "vitest";
import { fillText, newStep, renameVar, stepProblem, usesVars, STEP_KINDS, type RunContext, type Step } from "./actions.ts";

const ctx: RunContext = { now: "2026-12-23T09:05", me: "u1", page: "p1", creator: "u2", added: null, vars: { Total: 3, "A b": "x @ y" } };

describe("a button's steps", () => {
  it("fill in what the click knows, and leave the rest as it was", () => {
    expect(fillText("@[Today](date:today) @[Now](date:now) @[Me](user:me) @[Page creator](user:creator) @[This page](/p/this)", ctx)).toBe(
      "@[Today](date:2026-12-23) @[Now](date:2026-12-23T09:05) @[Me](user:u1) @[Page creator](user:u2) @[This page](/p/p1)",
    );
    expect(fillText("@[Total](var:Total) and @[A b](var:A%20b)", ctx)).toBe("3 and x \\@ y");
    expect(fillText("Made @[Page added](/p/new)", ctx)).toBe("Made ");
    expect(fillText("@[Roadmap](/p/p9)", ctx)).toBe("@[Roadmap](/p/p9)");
  });

  it("rename a variable everywhere it's used", () => {
    const steps: Step[] = [
      { do: "variables", variables: [{ name: "A", value: "1" }] },
      { do: "notify", people: ["me"], message: "It's @[A](var:A)" },
      { do: "add_page", database: "d", values: { title: { formula: 'prop("A") + 1' } } },
    ];
    const next = renameVar(steps, "A", "New name");
    expect(JSON.stringify(next)).not.toContain("var:A");
    expect(next[0]).toEqual({ do: "variables", variables: [{ name: "New name", value: "1" }] });
    expect(usesVars(next[1]!)).toBe(true);
    expect(next[2]).toEqual({ do: "add_page", database: "d", values: { title: { formula: 'prop("New name") + 1' } } });
  });

  it("say what's missing as they're added", () => {
    const ready = STEP_KINDS.filter((k) => !stepProblem(newStep(k)));
    expect(ready).toEqual(["confirm", "variables"]);
  });
});
