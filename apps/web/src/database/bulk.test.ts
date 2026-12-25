import { describe, expect, it } from "vitest";
import type { Property, PropertyValue } from "../api";
import { bulkValues, fitTabs, sharedValue, toggleRow } from "./bulk";

const prop = (type: Property["type"]): Property => ({ id: "p", name: "P", type, options: [], position: 1 });
const row = (id: string, value?: PropertyValue): { id: string; values: Record<string, PropertyValue> } => ({ id, values: value === undefined ? {} : { p: value } });

describe("bulk edit", () => {
  it("opens on what the rows have in common", () => {
    expect(sharedValue(prop("status"), [row("a", "x"), row("b", "x")])).toBe("x");
    expect(sharedValue(prop("status"), [row("a", "x"), row("b")])).toBeUndefined();
    expect(sharedValue(prop("multi_select"), [row("a", ["x", "y"]), row("b", ["y", "z"])])).toEqual(["y"]);
  });

  it("sets one value on every row", () => {
    expect(bulkValues(prop("number"), [row("a", 1), row("b")], undefined, 5)).toEqual([
      { id: "a", value: 5 },
      { id: "b", value: 5 },
    ]);
  });

  it("adds and takes off tags, leaving each row's others", () => {
    const rows = [row("a", ["x", "y"]), row("b", ["y", "z"])];
    expect(bulkValues(prop("multi_select"), rows, ["y"], ["y", "w"]).map((r) => r.value)).toEqual([["x", "y", "w"], ["y", "z", "w"]]);
    expect(bulkValues(prop("multi_select"), rows, ["y"], []).map((r) => r.value)).toEqual([["x"], ["z"]]);
    expect(bulkValues(prop("person"), [row("a", ["m"])], ["m"], null)).toEqual([{ id: "a", value: null }]);
  });

  it("selects a range with Shift", () => {
    const order = ["a", "b", "c", "d"];
    expect([...toggleRow(new Set(["a"]), order, "c", "a")]).toEqual(["a", "b", "c"]);
    expect([...toggleRow(new Set(["a", "b", "c"]), order, "b", "c")]).toEqual(["a"]);
    expect([...toggleRow(new Set(), order, "d", "gone")]).toEqual(["d"]);
  });
});

describe("tabs that fit", () => {
  it("shows them all when there's room", () => {
    expect(fitTabs([80, 80, 80], 0, 250, 70)).toEqual([0, 1, 2]);
  });
  it("keeps the open one, and the first others that fit beside it", () => {
    expect(fitTabs([80, 80, 80, 80], 3, 250, 70)).toEqual([0, 3]);
    expect(fitTabs([80, 80, 80], 1, 100, 70)).toEqual([1]);
  });
});
