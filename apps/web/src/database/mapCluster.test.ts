import { describe, expect, it } from "vitest";
import { boundsOf, groupPins } from "./mapCluster";

const paris = { id: "p", lat: 48.8566, lon: 2.3522 };
const versailles = { id: "v", lat: 48.8049, lon: 2.1204 };
const juan = { id: "j", lat: 18.4655, lon: -66.1057 };

describe("pins", () => {
  it("share one far out and come apart up close", () => {
    expect(groupPins([paris, versailles, juan], 2).map((g) => g.ids)).toEqual([["p", "v"], ["j"]]);
    expect(groupPins([paris, versailles, juan], 12).map((g) => g.ids)).toEqual([["p"], ["v"], ["j"]]);
  });

  it("know when getting closer won't help", () => {
    const [same] = groupPins([paris, { ...paris, id: "q" }], 18);
    expect(same).toMatchObject({ ids: ["p", "q"], same: true });
    expect(groupPins([paris, versailles], 1)[0]).toMatchObject({ same: false });
  });

  it("fit in a box", () => {
    expect(boundsOf([paris, juan])).toEqual([-66.1057, 18.4655, 2.3522, 48.8566]);
    expect(boundsOf([])).toBeNull();
  });

  it("are grouped fast", () => {
    const many = Array.from({ length: 10_000 }, (_, i) => ({ id: String(i), lat: (i % 100) / 2, lon: Math.floor(i / 100) }));
    const from = performance.now();
    groupPins(many, 8);
    expect(performance.now() - from).toBeLessThan(500);
  });
});
