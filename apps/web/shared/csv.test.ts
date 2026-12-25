import { describe, expect, it } from "vitest";
import { csvValue, guessTargets, parseCsv, readCell, readCsv, splitNames, unreadable, writeCsv } from "./csv.ts";
import { columnType, parseDateText, tableToDatabase } from "./tableToDatabase.ts";

describe("reading a file", () => {
  it("handles quotes, line breaks in a cell, blank lines and Excel's mark", () => {
    expect(parseCsv('\uFEFFName,Note\r\n"Smith, Ana","said ""hi""\nthen left"\r\n\r\n,\n')).toEqual([
      ["Name", "Note"],
      ["Smith, Ana", 'said "hi"\nthen left'],
    ]);
    expect(readCsv("Name;Price\nTea;1,50\nMilk;2,10").rows).toEqual([["Tea", "1.50"], ["Milk", "2.10"]]);
    expect(readCsv("Name\tPrice, net\nTea\t1").names).toEqual(["Name", "Price, net"]);
  });

  it("names columns once each, and without a header row", () => {
    expect(readCsv("Name,,Name,\nA,b,c,\nB,,,").names).toEqual(["Name", "Column 2", "Name 2"]);
    expect(readCsv("Ana,3\nLuis,4", false)).toEqual({ names: ["Column 1", "Column 2"], rows: [["Ana", "3"], ["Luis", "4"]] });
  });

  it("says what's wrong with a file it can't use", () => {
    expect(() => readCsv("")).toThrow("empty");
    expect(() => readCsv("Name,Age\n")).toThrow("only a header row");
    expect(() => readCsv("PK\u0003\0\0")).toThrow("isn't a CSV");
    expect(() => readCsv(`A\n${"x\n".repeat(10_001)}`)).toThrow("10,001 rows");
  });

  it("goes out and comes back the same", () => {
    const rows = [["Name", "Note"], ["A, B", 'x "y"\nz'], [" padded ", ""]];
    expect(parseCsv(writeCsv(rows))).toEqual(rows);
  });
});

describe("dates people write", () => {
  it.each([
    ["2026-12-24", "2026-12-24"],
    ["2026-12-24 09:30", "2026-12-24T09:30"],
    ["2026-12-24T00:00:00.000Z", "2026-12-24"],
    ["December 24, 2026 3:05 PM (AST)", "2026-12-24T15:05"],
    ["Dec 24 2026 12:00 AM", "2026-12-24T00:00"],
    ["Thursday, December 24, 2026", "2026-12-24"],
    ["24 December 2026", "2026-12-24"],
    ["24 de diciembre de 2026", "2026-12-24"],
    ["12/24/2026", "2026-12-24"],
    ["1/2/26 14:00", "2026-01-02T14:00"],
    ["December 24, 2026 → December 26, 2026", "2026-12-24/2026-12-26"],
    ["2026-12-24 09:00 → 2026-12-24 10:00", "2026-12-24T09:00/2026-12-24T10:00"],
  ])("%s", (text, value) => expect(parseDateText(text)).toBe(value));

  it.each(["13/13/2026", "2/30/2026", "24/12/2026", "December 32, 2026", "Dune 24, 2026", "2026", "3-4", "10:30", "2026-12-26 → 2026-12-24"])("not %s", (text) => expect(parseDateText(text)).toBeNull());

  it("reads the day first when a column shows it does", () => {
    const grid = readCsv("Name,Due\nA,24/12/2026\nB,01/02/2026");
    expect(guessTargets(grid, null)[1]).toEqual({ type: "date" });
    expect(tableToDatabase([grid.names, ...grid.rows]).rows.map((r) => r.values.Due)).toEqual(["2026-12-24", "2026-02-01"]);
  });
});

describe("columns", () => {
  it("doesn't take codes for amounts, and knows phone numbers by their column", () => {
    expect(columnType("Zip", ["00925", "00901"], 2)).toBe("text");
    expect(columnType("Account", ["1234567890123456"], 1)).toBe("text");
    expect(columnType("Phone", ["787 555 0101", "+1 (787) 555-0102"], 2)).toBe("phone");
    expect(columnType("Total", ["$1,200", "$30.50"], 2)).toBe("number");
  });

  const into = {
    titleName: "Task",
    properties: [
      { id: "s", name: "Status", type: "status" as const, options: [] },
      { id: "f", name: "Score", type: "formula" as const, options: [] },
    ],
  };
  it("go to the properties with their names, and the rest become new ones", () => {
    expect(guessTargets(readCsv("status,TASK,Score,Points\nDone,Tea,9,3"), into)).toEqual([{ to: "s" }, { to: "title" }, null, { type: "number" }]);
  });
  it("find a title when none is named like it", () => {
    expect(guessTargets(readCsv("Points,What\n3,Buy tea\n4,Call mum"), into)).toEqual([{ type: "number" }, { to: "title" }]);
    expect(guessTargets(readCsv("Email,Name\na@b.co,Ana\nc@d.co,Ana"), null)).toEqual([{ type: "email" }, { to: "title" }]);
    expect(guessTargets(readCsv("Points\n3"), null)).toEqual([{ to: "title" }]);
  });
  it("say which cells won't fit", () => {
    expect(unreadable(readCsv("A,B\nx,12\ny,about 12\nz,"), 1, "number")).toEqual(["about 12"]);
  });
});

describe("cells", () => {
  it("keep a known name with a comma whole, and drop trailing export links", () => {
    expect(splitNames("Smith, Ana, Luis", new Set(["smith, ana"]))).toEqual(["Smith, Ana", "Luis"]);
    expect(splitNames("Launch (https://example.com/Launch-1a), Plan (Plan%201b.md)", new Set())).toEqual(["Launch", "Plan"]);
  });
  it("read as their type", () => {
    expect(readCell("checkbox", "Yes")).toBe(true);
    expect(readCell("checkbox", "0")).toBe(false);
    expect(readCell("checkbox", "maybe")).toBeUndefined();
    expect(readCell("number", "25%")).toBe(0.25);
  });
  it("are written in words", () => {
    const names = { person: (id: string) => `P${id}`, page: (id: string) => (id === "x" ? "" : `R${id}`) };
    const options = [{ id: "o1", name: "High" }];
    expect(csvValue({ type: "select", options }, "o1", names)).toBe("High");
    expect(csvValue({ type: "relation", options }, ["1", "x"], names)).toBe("R1");
    expect(csvValue({ type: "date", options }, "2026-12-24T09:00/2026-12-25T10:00", names)).toBe("2026-12-24 09:00 → 2026-12-25 10:00");
    expect(csvValue({ type: "checkbox", options }, undefined, names)).toBe("No");
  });
});
