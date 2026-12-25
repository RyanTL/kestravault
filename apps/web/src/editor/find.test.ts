import { Schema } from "prosemirror-model";
import { describe, expect, it } from "vitest";
import { fold, matchesIn, placesOf } from "./find";

const schema = new Schema({
  nodes: {
    doc: { content: "p+" },
    p: { content: "(text | mention)*" },
    text: { inline: true },
    mention: { inline: true, group: "inline", atom: true, attrs: { label: {} } },
  },
  marks: { bold: {}, suggestDel: {} },
});
const p = (...c: (string | ReturnType<typeof schema.node>)[]) => schema.node("p", null, c.map((x) => (typeof x === "string" ? schema.text(x) : x)));
const mention = (label: string) => schema.node("mention", { label });
const find = (query: string, ...ps: ReturnType<typeof p>[]) => matchesIn(schema.node("doc", null, ps), query, (n) => String(n.attrs.label));

describe("finding words", () => {
  it("doesn't mind capitals, accents or curly quotes, and keeps every letter's place", () => {
    expect(placesOf("Café CAFE café", "cafe")).toEqual([0, 5, 10]);
    expect(placesOf("It’s “fine”", `it's "f`)).toEqual([0]);
    expect(placesOf("aaaa", "aa")).toEqual([0, 2]);
    expect(placesOf("anything", "")).toEqual([]);
    for (const s of ["İstanbul ß 한국 👩‍🚀 naïve", "e\u0301"]) expect(fold(s)).toHaveLength(s.length);
    expect(placesOf("한국어", "국")).toEqual([1]);
    expect(placesOf("go 👩‍🚀 now", "now")).toEqual([9]);
  });

  it("goes across bold text and not across lines", () => {
    const bold = schema.text("lo wo", [schema.mark("bold")]);
    expect(find("hello world", p("hel", bold, "rld"), p("hello"), p("world"))).toEqual([{ from: 1, to: 12 }]);
  });

  it("reads mentions, which can't be replaced", () => {
    expect(find("november", p("on ", mention("November 28, 2026"), "!"))).toEqual([{ from: 4, to: 5, fixed: true }]);
    expect(find("ann today", p("Ask ", mention("Ann"), " today"))).toEqual([{ from: 5, to: 12, fixed: true }]);
  });

  it("leaves out text someone suggested deleting", () => {
    const gone = schema.text("alpha", [schema.mark("suggestDel")]);
    expect(find("alpha", p(gone, "omega alpha"))).toEqual([{ from: 12, to: 17 }]);
    expect(find("ab", p("a", schema.text("x", [schema.mark("suggestDel")]), "b"))).toEqual([]);
  });
});
