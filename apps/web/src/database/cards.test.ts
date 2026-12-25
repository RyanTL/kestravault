import { describe, expect, it } from "vitest";
import type { Property } from "../api";
import { cardProperties, hasValue } from "./cards";

const prop = (id: string): Property => ({ id, name: id, type: "text", options: [], position: 0, config: null }) as Property;

describe("card lines", () => {
  it("shows the view's visible properties in order, leaving out hidden ones and the one it uses itself", () => {
    const props = [prop("a"), prop("b"), prop("c"), prop("d")];
    expect(cardProperties(props, []).map((p) => p.id)).toEqual(["a", "b", "c", "d"]);
    expect(cardProperties(props, ["b"]).map((p) => p.id)).toEqual(["a", "c", "d"]);
    expect(cardProperties(props, ["b"], "d").map((p) => p.id)).toEqual(["a", "c"]);
  });

  it("skips empty values but keeps an unchecked box and a zero", () => {
    expect([undefined, null, "", []].map((v) => hasValue(v as never))).toEqual([false, false, false, false]);
    expect([false, 0, "x", ["id"]].map((v) => hasValue(v))).toEqual([true, true, true, true]);
  });
});
