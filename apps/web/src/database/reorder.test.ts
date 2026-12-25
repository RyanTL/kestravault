import { describe, expect, it } from "vitest";
import { movedOrder, positionFor, renumber } from "./reorder";

const rows = [
  { id: "a", position: 1 },
  { id: "b", position: 2 },
  { id: "c", position: 3 },
];

describe("positionFor", () => {
  it("lands between the new neighbours", () => {
    expect(positionFor(rows, "c", "b", "before")).toBe(1.5);
    expect(positionFor(rows, "a", "b", "after")).toBe(2.5);
  });
  it("goes before the first and after the last", () => {
    expect(positionFor(rows, "c", "a", "before")).toBe(0);
    expect(positionFor(rows, "a", "c", "after")).toBe(4);
  });
  it("goes to the end with no target, or into an empty list", () => {
    expect(positionFor(rows, "a", null, "after")).toBe(4);
    expect(positionFor([], "x", null, "after")).toBe(1);
  });
  it("ignores the moving row's own slot", () => {
    // b dropped right after a stays between a and c
    expect(positionFor(rows, "b", "a", "after")).toBe(2);
  });
});

describe("movedOrder and renumber", () => {
  it("moves an id and renumbers only what changed", () => {
    const order = movedOrder(["c", "a", "b"], "b", "c", "before");
    expect(order).toEqual(["b", "c", "a"]);
    expect(renumber(order, new Map([["a", 3], ["b", 1], ["c", 9]]))).toEqual([{ id: "c", position: 2 }]);
  });
  it("appends with no target", () => {
    expect(movedOrder(["a", "b"], "a", null, "after")).toEqual(["b", "a"]);
  });
});
