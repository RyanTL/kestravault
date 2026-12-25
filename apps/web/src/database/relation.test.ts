import { describe, expect, it } from "vitest";
import { formatRollupNumber, linkedRows, makeLinkContext, rollupDisplay, toggleLink } from "./relation";

const pages = [
  { id: "p", title: "Projects", icon: null, parentId: null, isDatabase: true },
  { id: "t", title: "Tasks", icon: "📋", parentId: null, isDatabase: true },
  { id: "a", title: "Website", icon: "🌐", parentId: "p", isDatabase: false },
  { id: "b", title: "", icon: null, parentId: "p", isDatabase: false },
  { id: "c", title: "App", icon: null, parentId: "p", isDatabase: false },
  { id: "x", title: "Task", icon: null, parentId: "t", isDatabase: false },
];
const open = () => undefined;
const links = makeLinkContext(pages, open);

describe("link context", () => {
  it("resolves linked rows from the tree and skips ids it doesn't know", () => {
    expect(linkedRows(["c", "gone", "a"], links).map((r) => r.title)).toEqual(["App", "Website"]);
    expect(linkedRows(undefined, links)).toEqual([]);
    expect(linkedRows("a", links)).toEqual([]);
  });

  it("lists the rows of one database, filtered by name, and finds databases", () => {
    expect(links.candidates("p", "").map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(links.candidates("p", " web ").map((r) => r.id)).toEqual(["a"]);
    expect(links.candidates("p", "untitled").map((r) => r.id)).toEqual(["b"]); // an empty title reads "Untitled"
    expect(links.databases().map((d) => d.title)).toEqual(["Projects", "Tasks"]);
    expect(links.database("a")).toBeUndefined();
    expect(links.database("t")?.icon).toBe("📋");
  });

  it("toggles a link in and out, keeping order", () => {
    expect(toggleLink(undefined, "a")).toEqual(["a"]);
    expect(toggleLink(["a"], "c")).toEqual(["a", "c"]);
    expect(toggleLink(["a", "c"], "a")).toEqual(["c"]);
  });
});

describe("rollup display", () => {
  const roll = (fn: string) => ({ relationPropertyId: "r", targetPropertyId: "title", function: fn }) as never;
  it("shows percentages with a sign and picks a display by calculation", () => {
    expect(formatRollupNumber(66.6667, roll("percent_checked"))).toBe("66.67%");
    expect(formatRollupNumber(1234, roll("sum"))).toBe("1,234");
    expect(rollupDisplay(roll("sum"))).toBe("number");
    expect(rollupDisplay(roll("earliest_date"))).toBe("date");
    expect(rollupDisplay(roll("show_original"))).toBe("list");
    expect(rollupDisplay(null)).toBe("list");
  });
});
