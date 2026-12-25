import { describe, expect, it } from "vitest";
import { slidesOf } from "./slides.ts";

const p = { type: "paragraph" };
const h = (level: number) => ({ type: "heading", level });
const hr = { type: "divider" };

describe("a page as slides", () => {
  it("breaks at dividers, which aren't shown", () => expect(slidesOf([p, hr, h(1), p, hr, p])).toEqual([[0], [2, 3], [5]]));
  it("makes no empty slides", () => expect(slidesOf([hr, p, hr, hr, p, hr])).toEqual([[], [1], [4]]));
  it("breaks at the biggest headings without dividers", () => expect(slidesOf([p, h(2), h(3), p, h(2)])).toEqual([[0], [1, 2, 3], [4]]));
  it("is one slide without either", () => expect(slidesOf([p, p])).toEqual([[0, 1]]));
  it("is just the title for an empty page", () => expect(slidesOf([])).toEqual([[]]));
});
