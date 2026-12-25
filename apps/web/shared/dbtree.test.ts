import { describe, expect, it } from "vitest";
import type { QFilter, QProperty, QRow, QSort } from "./dbquery.ts";
import { flattenRows, parentsOf, viewRows, withSubItems, type SubItemSettings } from "./dbtree.ts";

const sub = { parent: "p", child: "c" };
const props: QProperty[] = [
  { id: "p", name: "Parent item", type: "relation", options: [] },
  { id: "done", name: "Done", type: "checkbox", options: [] },
];
let n = 0;
const row = (id: string, parent?: string, done = false): QRow => ({ id, title: id, position: n++, createdAt: 0, values: { ...(parent ? { p: [parent] } : {}), ...(done ? { done: true } : {}) } });
// plan > (draft ✓, review > sign), party ✓ > cake
const rows = [row("plan"), row("draft", "plan", true), row("review", "plan"), row("sign", "review", true), row("party", undefined, true), row("cake", "party")];
const open: { filters: QFilter[]; sorts: QSort[] } = { filters: [{ propertyId: "done", op: "unchecked", value: null }], sorts: [] };
const shape = (config: Partial<typeof open> & SubItemSettings = {}, nests = true) => {
  const v = viewRows(rows, props, { filters: [], sorts: [], ...config }, sub, nests);
  const text = (r: QRow): string => (v.kids.has(r.id) ? `${r.id}(${v.kids.get(r.id)!.map(text).join(" ")})` : r.id);
  return v.rows.map(text).join(" ");
};

describe("viewRows", () => {
  it("nests, flattens, or shows only parents", () => {
    expect(shape()).toBe("plan(draft review(sign)) party(cake)");
    expect(shape({ subItemShow: "flat" })).toBe("plan draft review sign party cake");
    expect(shape({ subItemShow: "parents" })).toBe("plan party");
    // A board has no toggles to nest in.
    expect(shape({}, false)).toBe("plan draft review sign party cake");
    expect(shape({ sorts: [{ propertyId: "title", direction: "desc" }] })).toBe("plan(review(sign) draft) party(cake)");
  });

  it("filters every row, only parents, or only sub-items", () => {
    // cake's parent is filtered out, so it stands on its own.
    expect(shape(open)).toBe("plan(review) cake");
    expect(shape({ ...open, subItemFilter: "parents" })).toBe("plan(draft review(sign))");
    expect(shape({ ...open, subItemFilter: "sub_items" })).toBe("plan(review) party(cake)");
    expect(shape({ subItemFilter: "sub_items" })).toBe("plan(draft review(sign)) party(cake)");
  });

  it("keeps rows that point at each other in sight", () => {
    const loop = [row("a", "b"), row("b", "a"), row("self", "self")];
    const v = viewRows(loop, props, { filters: [], sorts: [] }, sub, true);
    expect(flattenRows(v.rows, v.kids).map((r) => r.id).sort()).toEqual(["a", "b", "self"]);
  });

  it("knows everything under a row", () => {
    expect([...withSubItems("plan", parentsOf(rows, sub))].sort()).toEqual(["draft", "plan", "review", "sign"]);
  });
});
