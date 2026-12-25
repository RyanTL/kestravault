import { afterEach, describe, expect, it } from "vitest";
import { geocoder, mapStyles, placeAt, placeFrom, searchPlaces } from "./places.ts";
import type { FetchDeps } from "./publicFetch.ts";

const feature = (properties: Record<string, unknown>, coordinates: unknown = [2.2945006, 48.8582599]) => ({ type: "Feature", properties, geometry: { type: "Point", coordinates } });
const tower = feature({ name: "Eiffel Tower", housenumber: "5", street: "Avenue Anatole France", city: "Paris", state: "Île-de-France", postcode: "75007", country: "France", countrycode: "FR" });

function photon(features: unknown[], status = 200) {
  const asked: URL[] = [];
  const deps: FetchDeps = {
    lookup: () => Promise.resolve([{ address: "93.184.216.34" }]),
    fetch: (url) => {
      asked.push(url);
      return Promise.resolve({ status, location: null, body: new TextEncoder().encode(JSON.stringify({ features })) });
    },
  };
  return { asked, deps };
}

afterEach(() => {
  delete process.env.KV_GEOCODER;
  delete process.env.KV_MAP_STYLE;
});

describe("finding places", () => {
  it("writes an address the way its country does", () => {
    expect(placeFrom(tower)).toEqual({ name: "Eiffel Tower", address: "5 Avenue Anatole France, Paris, Île-de-France, 75007, France", lat: 48.8582599, lon: 2.2945006 });
    expect(placeFrom(feature({ housenumber: "7", street: "Calle Mayor", city: "Madrid", state: "Madrid", country: "España", countrycode: "ES" }))).toMatchObject({ name: "Calle Mayor 7", address: "Madrid, España" });
    for (const bad of [null, {}, feature({ name: "x" }, [200, 95]), feature({ name: "x" }, "no"), feature({})]) expect(placeFrom(bad)).toBeNull();
  });

  it("asks once for the same words, in a language it has", async () => {
    const { asked, deps } = photon([tower, tower, feature({}, null)]);
    const found = await searchPlaces("  eiffel   tower ", { lang: "fr-CA", near: { lat: 48.123, lon: 2 } }, deps);
    expect(found).toHaveLength(1);
    await searchPlaces("eiffel tower", { lang: "fr", near: { lat: 48.12, lon: 2 } }, deps);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.origin).toBe("https://photon.komoot.io");
    expect(Object.fromEntries(asked[0]!.searchParams)).toMatchObject({ q: "eiffel tower", lang: "fr", lat: "48.12" });
    await searchPlaces("torre", { lang: "es" }, deps);
    expect(asked[1]!.searchParams.get("lang")).toBe("default");
    await expect(searchPlaces("a", {}, deps)).rejects.toThrow("Type a place");
  });

  it("gives a point its address, and keeps the point", async () => {
    const { deps } = photon([tower]);
    expect(await placeAt(48.85, 2.29, {}, deps)).toMatchObject({ name: "Eiffel Tower", lat: 48.85, lon: 2.29 });
    expect(await placeAt(1.5, 2.5, {}, photon([]).deps)).toEqual({ name: "", address: "", lat: 1.5, lon: 2.5 });
    await expect(placeAt(95, 0)).rejects.toThrow("isn't a point");
  });

  it("says so when the search doesn't answer, is asked too much, or is off", async () => {
    await new Promise((r) => setTimeout(r, 1050));
    await expect(searchPlaces("down", {}, photon([], 500).deps)).rejects.toMatchObject({ status: 502 });
    const { deps } = photon([]);
    const many = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => searchPlaces(`place ${i}`, {}, deps)));
    expect(many.filter((r) => r.status === "rejected").length).toBeGreaterThan(0);
    expect((many.at(-1) as PromiseRejectedResult).reason).toMatchObject({ status: 429 });
    process.env.KV_GEOCODER = "off";
    expect(geocoder()).toBeNull();
    await expect(searchPlaces("eiffel tower", {}, deps)).rejects.toMatchObject({ status: 503 });
  });

  it("draws maps with the owner's styles when there are some", () => {
    expect(mapStyles()?.dark).toContain("openfreemap");
    process.env.KV_MAP_STYLE = "https://maps.home/light.json, https://maps.home/dark.json";
    expect(mapStyles()).toEqual({ light: "https://maps.home/light.json", dark: "https://maps.home/dark.json" });
    process.env.KV_MAP_STYLE = "off";
    expect(mapStyles()).toBeNull();
  });
});
