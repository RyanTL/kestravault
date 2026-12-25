import { describe, expect, it } from "vitest";
import { parseDateText, tableToDatabase } from "./tableToDatabase.ts";

describe("tableToDatabase", () => {
  // The table an agent wrote when copying "Video pipeline" database as Markdown.
  const pipeline = [
    ["#", "Video", "Status", "Format", "Publish date", "YouTube URL"],
    ["1", "Vid 01 new releases", "Next", "Long-form", "", ""],
    ["2", "Que se estudia en Ingenieria de computadoras", "Idea", "Long-form", "2027-09-20", ""],
    ["3", "ESP32", "Idea", "Long-form", "", ""],
    ["4", "Experiment with Arch Omarchy Linux", "Idea", "Long-form", "", ""],
  ];

  it("reads a structured Markdown table into typed database columns", () => {
    const d = tableToDatabase(pipeline);
    expect(d.titleName).toBe("Video");
    expect(d.properties.map((p) => [p.name, p.type])).toEqual([
      ["Status", "status"],
      ["Format", "select"],
      ["Publish date", "date"],
      ["YouTube URL", "url"],
    ]);
    expect(d.properties[0]!.options!.map((o) => o.name)).toEqual(["Next", "Idea"]);
    expect(d.rows).toHaveLength(4);
    expect(d.rows[1]).toEqual({
      title: "Que se estudia en Ingenieria de computadoras",
      values: { Status: "Idea", Format: "Long-form", "Publish date": "2027-09-20" },
    });
  });

  it("finds numbers, checkboxes, emails and tags", () => {
    const d = tableToDatabase([
      ["Company", "Deal", "Signed", "Contact", "Tags"],
      ["Acme", "€86,000", "yes", "a@acme.com", "B2B, Hot"],
      ["Globex", "€12,500", "no", "b@globex.com", "B2B"],
      ["Initech", "€4,000", "", "c@initech.com", "Hot, Cold"],
    ]);
    expect(d.titleName).toBe("Company");
    expect(d.properties).toEqual([
      { name: "Deal", type: "number", numberFormat: "euro" },
      { name: "Signed", type: "checkbox" },
      { name: "Contact", type: "email" },
      expect.objectContaining({ name: "Tags", type: "multi_select" }),
    ]);
    expect(d.rows[0]!.values).toEqual({ Deal: 86000, Signed: true, Contact: "a@acme.com", Tags: ["B2B", "Hot"] });
  });

  it("keeps a free-text table as text, names blank headers and skips empty rows", () => {
    const d = tableToDatabase([
      ["Step", ""],
      ["Plan the trip", "Book flights early"],
      ["", ""],
      ["Pack", "Bring a charger"],
    ]);
    expect(d.titleName).toBe("Step");
    expect(d.properties).toEqual([{ name: "Column 2", type: "text" }]);
    expect(d.rows.map((r) => r.title)).toEqual(["Plan the trip", "Pack"]);
  });

  it("keeps a numbered column that isn't 1, 2, 3", () => {
    const d = tableToDatabase([
      ["#", "Name"],
      ["10", "a"],
      ["20", "b"],
    ]);
    expect(d.properties.map((p) => p.name)).toEqual(["#"]);
  });
});

describe("parseDateText", () => {
  it("reads ISO and written-out dates only", () => {
    expect(parseDateText("2027-09-20")).toBe("2027-09-20");
    expect(parseDateText("2027-09-20 14:30")).toBe("2027-09-20T14:30");
    expect(parseDateText("September 20, 2027")).toBe("2027-09-20");
    expect(parseDateText("Sep 20 2027")).toBe("2027-09-20");
    expect(parseDateText("12")).toBeNull();
    expect(parseDateText("Idea")).toBeNull();
  });
});
