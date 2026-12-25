import { describe, expect, it } from "vitest";
import { applyView, type QProperty, type QRow } from "./dbquery.ts";
import { csvValue } from "./csv.ts";
import { mapsLink, placeLabel, placeText, placeWithPoint, readPlace } from "./place.ts";

const tower = { name: "Eiffel Tower", address: "5 Avenue Anatole France, Paris, France", lat: 48.8582599, lon: 2.2945006 };
const stored = "48.85826,2.294501 Eiffel Tower\t5 Avenue Anatole France, Paris, France";

describe("places", () => {
  it("keeps a name, an address and a point as one line, and reads it back", () => {
    expect(placeText(tower)).toBe(stored);
    expect(readPlace(stored)).toEqual({ ...tower, lat: 48.85826, lon: 2.294501 });
    expect(placeText(readPlace(stored)!)).toBe(stored);
    expect(placeText({ lat: 1, lon: -2 })).toBe("1,-2");
    expect(placeText({ name: " Home \n base " })).toBe("Home base");
    expect(placeText({ name: "Paris", address: "Paris, France" })).toBe("Paris\tFrance");
    expect(placeText({})).toBeNull();
    expect(readPlace("  ")).toBeNull();
  });

  it("reads places as people write them", () => {
    expect(readPlace("18.4655, -66.1057")).toEqual({ name: "", address: "", lat: 18.4655, lon: -66.1057 });
    expect(readPlace("Old San Juan, Puerto Rico (18.4655, -66.1057)")).toEqual({ name: "Old San Juan", address: "Puerto Rico", lat: 18.4655, lon: -66.1057 });
    expect(readPlace("12 Main St, Springfield")).toEqual({ name: "12 Main St", address: "Springfield", lat: null, lon: null });
    // Not points: too far north, a house number, a year in brackets.
    for (const words of ["95, 10", "12,5th Avenue", "The Office (2005)"]) expect(readPlace(words)).toMatchObject({ lat: null, lon: null });
  });

  it("shows words, and its point only when it has no name", () => {
    expect(placeLabel(stored)).toBe("Eiffel Tower, 5 Avenue Anatole France, Paris, France");
    expect(placeLabel("1,-2")).toBe("1.00000, -2.00000");
    expect(mapsLink(readPlace(stored)!, true)).toMatch(/^https:\/\/maps\.apple\.com\/\?ll=48\.85826,2\.294501&q=Eiffel%20Tower/);
    expect(mapsLink(readPlace("Nowhere & co")!, false)).toBe("https://www.openstreetmap.org/search?query=Nowhere%20%26%20co");
  });

  it("goes out to a file and comes back the same", () => {
    const cell = csvValue({ type: "place", options: [] }, stored, { person: String, page: String });
    expect(cell).toBe("Eiffel Tower, 5 Avenue Anatole France, Paris, France (48.85826, 2.294501)");
    expect(placeText(readPlace(cell)!)).toBe(stored);
    expect(placeWithPoint("1,-2")).toBe("1, -2");
  });

  it("filters and sorts by its words, not its numbers", () => {
    const where: QProperty = { id: "w", name: "Where", type: "place", options: [] };
    const row = (id: string, w?: string): QRow => ({ id, title: id, position: 0, createdAt: 0, values: w ? { w } : {} });
    const rows = [row("a", stored), row("b", "18.4,-66.1 Café\tSan Juan"), row("c")];
    const ids = (config: Partial<Parameters<typeof applyView>[2]>) => applyView(rows, [where], { filters: [], sorts: [], ...config } as never).map((r) => r.id);
    expect(ids({ filters: [{ propertyId: "w", op: "contains", value: "paris" }] })).toEqual(["a"]);
    expect(ids({ filters: [{ propertyId: "w", op: "contains", value: "48" }] })).toEqual([]);
    expect(ids({ filters: [{ propertyId: "w", op: "is_empty" }] })).toEqual(["c"]);
    expect(ids({ sorts: [{ propertyId: "w", direction: "asc" }] })).toEqual(["b", "a", "c"]);
  });
});
