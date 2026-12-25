// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { setDirectory } from "../directory";
import { atWordStart, linkItems, mentionItems } from "./mentionMenu";
import { pastedPageId } from "./PasteMenu";
import { byName } from "./SlashMenu";
import type { Editor } from "./schema";

const page = (id: string, title: string, patch = {}) => ({ id, title, parentId: null, updatedAt: 1, deletedAt: null, archivedAt: null, ...patch });
const TRIP = "11111111-1111-4111-8111-111111111111";
const GONE = "22222222-2222-4222-8222-222222222222";

const editor = {} as Editor;
const make = { inside: vi.fn(), elsewhere: vi.fn() };
const titles = (items: { title: string }[]) => items.map((i) => i.title);

beforeAll(() => {
  const pages = [page(TRIP, "Trip"), page("here", "This page")];
  setDirectory({
    pages: new Map(pages.map((p) => [p.id, p])) as never,
    ws: { members: [{ id: "u1", name: "Ana", email: "ana@t.local" }], archived: [] } as never,
  });
});

describe("the menus that link a page", () => {
  it("[[ lists pages, then offers to make one", () => {
    expect(titles(linkItems(editor, "tri", "here", make, "[["))).toEqual(["Trip", "New “tri” sub-page", "New “tri” page in…"]);
    expect(titles(linkItems(editor, "", "here", make, "[[")).slice(-2)).toEqual(["Add new sub-page", "Add new page in…"]);
  });

  it("[[Trip]] typed to the end still means Trip", () => {
    expect(titles(linkItems(editor, "Trip]]", "here", make, "[["))[0]).toBe("Trip");
  });

  it("leaves a list, a number and a sentence after + alone", () => {
    for (const q of [" item", "1", "1 from me", "yes. And then"]) expect(linkItems(editor, q, "here", make, "+")).toEqual([]);
    expect(linkItems(editor, "Trip", "here", make, "+").length).toBeGreaterThan(0);
  });

  it("@ ends with making a page, but not for a sentence or a reminder", () => {
    expect(titles(mentionItems(editor, "Packing list", "here", make))).toEqual(["New “Packing list” sub-page", "New “Packing list” page in…"]);
    expect(mentionItems(editor, "nobody by this name is here at all", "here", make)).toEqual([]);
    expect(titles(mentionItems(editor, "remind tomorrow 9am", "here", make)).some((t) => t.startsWith("New"))).toBe(false);
  });

  it("passes the name on, trimmed", () => {
    linkItems(editor, "Packing list ", "here", make, "[[").at(-2)!.onItemClick();
    expect(make.inside).toHaveBeenCalledWith("Packing list");
  });

  it("opens where a word starts", () => {
    const at = (before: string) => atWordStart({ selection: { $from: { parentOffset: before.length, parent: { textBetween: (a: number, b: number) => before.slice(a, b) } } } } as never);
    expect(["", "see ", "(", "a/"].map(at)).toEqual([true, true, true, true]);
    expect(["me", "C+", "2"].map(at)).toEqual([false, false, false]);
  });
});

describe("the / menu", () => {
  it("puts what's called that first, and keeps groups together", () => {
    const item = (group: string, title: string) => ({ group, title });
    const found = [item("Basic", "Link to page"), item("Media", "Image"), item("Media", "File"), item("Media", "Embed")];
    expect(titles(byName(found, "embed"))).toEqual(["Embed", "Image", "File", "Link to page"]);
    expect(byName(found, "")).toEqual(found);
  });
});

describe("a pasted link", () => {
  it("is a page of this workspace, and not one of its blocks", () => {
    expect(pastedPageId(`https://kestra.test/p/${TRIP}`)).toBe(TRIP);
    expect(pastedPageId(` https://kestra.test/p/${TRIP}?v=board\n`)).toBe(TRIP);
    expect(pastedPageId(`https://kestra.test/p/${TRIP}#b1`)).toBeNull();
    expect(pastedPageId(`https://kestra.test/p/${GONE}`)).toBeNull();
    expect(pastedPageId(`see https://kestra.test/p/${TRIP}`)).toBeNull();
  });
});
