// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { convertExport, toDate, type DraftPage } from "./archiveImport";
import type { ImportBlock } from "./blocks";

// Fixtures cover exported HTML, Markdown, and CSV archive structures (classes, folders,
// row pages with typed property tables), with made-up content.

const page = (title: string, body: string, header = "") =>
  `<html><body><article class="page sans"><header>${header}<h1 class="page-title">${title}</h1></header><div class="page-body">${body}</div></article></body></html>`;

const files = (entries: Record<string, string | Uint8Array>) =>
  new Map(Object.entries(entries).map(([k, v]) => [k, typeof v === "string" ? new TextEncoder().encode(v) : v]));

let n = 0;
const opts = { hasIcon: (name: string) => ["Briefcase", "Users"].includes(name), newId: () => `id-${++n}` };

const TRACKER = "Tracker 097da6a7024f83a581a2817aef2a1c23";
const ROW = "Acme 3ccda6a7024f80aea22bf6fb3146cb0b";
const SUB = "Notes 5a1da6a7024f83a581a2817aef2a1c99";

const exportFiles = files({
  [`${TRACKER}.html`]: page(
    "Tracker",
    `<p class="block-color-red">Intro <strong>bold</strong> <mark class="highlight-blue_background">hi</mark> <a href="https://example.com">site</a></p>
     <div class="collection-content"><h4 class="collection-title">Applications</h4><table class="collection-content">
       <thead><tr><th>Company</th><th>Status</th><th>Applied</th><th>Salary</th></tr></thead>
       <tbody><tr><td class="cell-title"><a href="Tracker/Applications/${encodeURIComponent(ROW)}.html">Acme</a></td>
         <td><span class="selected-value select-value-color-red">Rejected</span></td><td><time datetime="2026-07-31">July 31, 2026</time></td><td>€86,000</td></tr>
       <tr><td class="cell-title">No page</td><td><span class="selected-value select-value-color-blue">Applied</span></td><td></td><td></td></tr></tbody>
     </table></div>
     <figure class="link-to-page"><a href="Tracker/${encodeURIComponent(SUB)}.html">Notes</a></figure>
     <ul class="to-do-list"><li><div class="checkbox checkbox-on"></div> <span class="to-do-children-checked">Done thing</span></li></ul>
     <ul class="toggle"><li><details open=""><summary>More</summary><p>Hidden</p></details></li></ul>
     <ul class="bulleted-list"><li style="list-style-type:disc">Parent<ul class="bulleted-list"><li>Child</li></ul></li></ul>
     <pre class="code"><code class="language-Python">print("x")</code></pre>
     <figure class="image"><a href="Tracker/shot.png"><img src="Tracker/shot.png"/></a><figcaption>A shot</figcaption></figure>
     <table class="simple-table"><thead class="simple-table-header"><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>`,
    `<img class="page-cover-image" src="https://images.example.com/cover.jpg"/><div class="page-header-icon"><img class="icon static-icon" src="https://cdn.example.com/icons/briefcase_gray.svg"/></div>`,
  ),
  [`Tracker/Applications/${ROW}.html`]: page(
    "Acme",
    `<aside class="block-color-blue_background callout" data-callout-icon="/icons/friends_gray.svg"><div><img src="x"/></div><div style="width:100%"><h3>Recruiter</h3><p>e: <br/>t:</p></div></aside>`,
    `<table class="properties"><tbody>
       <tr class="property-row property-row-status"><th>Status</th><td><span class="status-value select-value-color-red">Rejected</span></td></tr>
       <tr class="property-row property-row-date"><th>Applied</th><td><time datetime="2026-07-31">July 31, 2026</time></td></tr>
       <tr class="property-row property-row-number"><th>Salary</th><td>€86,000</td></tr>
       <tr class="property-row property-row-url"><th>Website</th><td><a href="https://acme.test">https://acme.test</a></td></tr>
     </tbody></table>`,
  ),
  [`Tracker/Applications/New template 9ffda6a7024f82d9bac40146fb04e85e.html`]: page("New template", "<p>x</p>"),
  [`Tracker/${SUB}.html`]: page("Notes", `<p>Sub page body</p><div class="column-list"><div style="width:25%" class="column"><p>L</p></div><div style="width:75%" class="column"><p>R1</p><p>R2</p></div></div>`),
  "Tracker/shot.png": new Uint8Array([137, 80, 78, 71]),
});

describe("convertExport", () => {
  const result = convertExport(exportFiles, opts);
  const tracker = result.pages[0]!;
  const db = tracker.children.find((c) => c.database)!;
  const notes = tracker.children.find((c) => c.title === "Notes")!;

  it("keeps the page tree, icon and cover, and leaves database templates out", () => {
    expect(result.pages.map((p) => p.title)).toEqual(["Tracker"]);
    expect(tracker.icon).toBe("lucide:Briefcase:gray");
    expect(tracker.cover).toBe("https://images.example.com/cover.jpg");
    expect(tracker.children.map((c) => c.title)).toEqual(["Applications", "Notes"]);
    expect(result.templates).toBe(1);
    expect(result.count).toBe(5); // Tracker, its database, two rows, Notes
  });

  it("converts blocks with their colors, nesting and links to other imported pages", () => {
    const types = tracker.blocks.map((b) => b.type);
    expect(types).toEqual(["paragraph", "database", "pageLink", "checkListItem", "toggleListItem", "bulletListItem", "codeBlock", "image", "table"]);
    const [intro, database, link, todo, toggle, bullet, code, image, table] = tracker.blocks;
    expect(intro!.props).toEqual({ textColor: "red" });
    expect(intro!.content).toEqual([
      { type: "text", text: "Intro ", styles: {} },
      { type: "text", text: "bold", styles: { bold: true } },
      { type: "text", text: " ", styles: {} },
      { type: "text", text: "hi", styles: { backgroundColor: "blue" } },
      { type: "text", text: " ", styles: {} },
      { type: "link", href: "https://example.com", content: [{ type: "text", text: "site", styles: {} }] },
    ]);
    expect(database!.props).toEqual({ pageId: db.id });
    expect(link!.props).toEqual({ pageId: notes.id });
    expect(todo).toMatchObject({ props: { checked: true }, content: [{ text: "Done thing" }] });
    expect(toggle).toMatchObject({ content: [{ text: "More" }], children: [{ type: "paragraph", content: [{ text: "Hidden" }] }] });
    expect(bullet).toMatchObject({ content: [{ text: "Parent" }], children: [{ type: "bulletListItem", content: [{ text: "Child" }] }] });
    expect(code).toMatchObject({ props: { language: "python" }, content: 'print("x")' });
    expect(image!.props).toMatchObject({ url: `/api/files/${result.files[0]!.id}`, caption: "A shot" });
    expect(result.files[0]).toMatchObject({ pageId: tracker.id, name: "shot.png" });
    expect(table!.content).toMatchObject({ headerRows: 1, rows: [{ cells: [[{ text: "A" }], [{ text: "B" }]] }, { cells: [[{ text: "1" }], [{ text: "2" }]] }] });
  });

  it("keeps columns side by side, with their widths", () => {
    expect(notes.blocks[1]).toMatchObject({
      type: "columnList",
      children: [
        { type: "column", props: { width: 0.5 }, children: [{ content: [{ text: "L" }] }] },
        { type: "column", props: { width: 1.5 }, children: [{ content: [{ text: "R1" }] }, { content: [{ text: "R2" }] }] },
      ],
    });
  });

  it("types database columns from the row pages, colors their options and reads each value", () => {
    expect(db.database!.titleName).toBe("Company");
    expect(db.database!.properties).toEqual([
      { name: "Status", type: "status", options: [{ name: "Rejected", color: "red" }, { name: "Applied", color: "blue" }] },
      { name: "Applied", type: "date" },
      { name: "Salary", type: "number", numberFormat: "euro" },
      { name: "Website", type: "url", hidden: true },
    ]);
    const [acme, plain] = db.database!.rows as DraftPage[];
    expect(acme!.title).toBe("Acme");
    expect(acme!.values).toEqual({ Status: "Rejected", Applied: "2026-07-31", Salary: 86000, Website: "https://acme.test" });
    expect(plain!.values).toEqual({ Status: "Applied" });
  });

  it("puts a callout's first line in the callout and the rest inside it", () => {
    const acme = db.database!.rows[0]!;
    expect(acme.blocks[0]).toMatchObject({
      type: "callout",
      props: { emoji: "lucide:Users:gray", backgroundColor: "blue" },
      content: [{ text: "Recruiter", styles: { bold: true } }],
      children: [{ type: "paragraph", content: [{ text: "e: \nt:" }] }],
    });
  });

  it("keeps the table of contents, and heading 4", () => {
    const body = `<nav class="block-color-gray table_of_contents"><div class="table_of_contents-item table_of_contents-indent-0"><a class="table_of_contents-link" href="#a">One</a></div></nav><h1>One</h1><h4>Four</h4>`;
    const { pages } = convertExport(files({ "Trip 097da6a7024f83a581a2817aef2a1c23.html": page("Trip", body) }), opts);
    expect(pages[0]!.blocks).toMatchObject([{ type: "tableOfContents", props: { textColor: "gray" } }, { type: "heading" }, { type: "heading", props: { level: 4 } }]);
  });

  it("mentions exported pages and people", () => {
    const { pages } = convertExport(
      files({
        "Trip 097da6a7024f83a581a2817aef2a1c23.html": page(
          "Trip",
          `<p>See <a href="Trip/${encodeURIComponent(SUB)}.html">Notes</a> or <a href="Trip/${encodeURIComponent(SUB)}.html">what I wrote</a>, ask <span class="user">@ana lópez</span> and <span class="user">@Someone else</span></p>`,
        ),
        [`Trip/${SUB}.html`]: page("Notes", "<p>x</p>"),
      }),
      { ...opts, people: [{ id: "u1", name: "Ana López" }] },
    );
    const trip = pages[0]!;
    const id = trip.children[0]!.id;
    expect(trip.blocks[0]!.content).toEqual([
      { type: "text", text: "See ", styles: {} },
      { type: "mention", props: { kind: "page", id, date: "" } },
      { type: "text", text: " or ", styles: {} },
      { type: "link", href: `/p/${id}`, content: [{ type: "text", text: "what I wrote", styles: {} }] },
      { type: "text", text: ", ask ", styles: {} },
      { type: "mention", props: { kind: "user", id: "u1", date: "" } },
      { type: "text", text: " and @Someone else", styles: {} },
    ]);
  });

  it("explains a Markdown export instead of importing nothing", () => {
    expect(() => convertExport(files({ "Page abc.md": "# Hi" }), opts)).toThrow(/HTML archive/);
  });
});

describe("toDate", () => {
  it("reads ISO and written dates", () => {
    expect(toDate("2026-07-31")).toBe("2026-07-31");
    expect(toDate("2026-07-31T09:30:00.000-04:00")).toBe("2026-07-31T09:30");
    expect(toDate("July 31, 2026")).toBe("2026-07-31");
    expect(toDate("not a date")).toBeNull();
  });
});

// A workspace export (Settings → Export) writes databases as CSV files, not
// tables: a full-page database's body is a link to its CSV plus the view's
// sorts, rows sit in a folder named after it, and teamspaces get a folder.
describe("convertExport, workspace export with CSV databases", () => {
  const E = "Export-544b5381-cca7-4937-95d2-45e7fe28ea46";
  const meta = (rows: string) =>
    `<br/><div style="font-size:0.7em"><b>Metadata: Filters &amp; Sorts</b><br/>The following filters and sorts are applied to the database<table><tbody><tr><th>Property name</th><th>Type</th><th>Condition</th></tr>${rows}</tbody></table></div>`;
  const row = (title: string, props: string, body = "<p>body</p>") =>
    page(title, body, `<table class="properties"><tbody>${props}</tbody></table>`);
  const NOTES = `${E}/Private & Shared/Notes 3b2da6a7024f807cb6b1d117fdf75bda`;
  const TRACKER = `${E}/Private & Shared/Notes/Job Application Tracker 097da6a7024f83a581a2817aef2a1c23`;
  const APPS = `${E}/Private & Shared/Notes/Job Application Tracker/DB Applications 916da6a7024f835d91aa01cb9eaf3245`;
  const ROWS = `${E}/Private & Shared/Notes/Job Application Tracker/DB Applications`;
  const TASKS = `${E}/Team HQ/3b2da6a7024f8169864100422194a274/Tasks 3b2da6a7024f8009b994f431a1597561`;

  const result = convertExport(
    files({
      [`${NOTES}.html`]: page("Notes", `<a href="Notes%203b2da6a7024f807cb6b1d117fdf75bda.csv"><code>Notes.csv</code></a>${meta("")}`),
      [`${NOTES}.csv`]: "﻿Name\nJob Application Tracker\nBooks\n",
      [`${TRACKER}.html`]: page(
        "Job Application Tracker",
        `<div class="collection-content"><h4 class="collection-title">DB Applications</h4><a href="Job%20Application%20Tracker/DB%20Applications%20916da6a7024f835d91aa01cb9eaf3245.csv"><code>x.csv</code></a>${meta("<tr><td>Application Date</td><td>Sort</td><td>Descending</td></tr>")}</div>`,
        '<table class="properties"><tbody></tbody></table>',
      ),
      [`${E}/Private & Shared/Notes/Books 3e1da6a7024f800b9b5bd277bebce52d.html`]: page("Books", "<p>Reading list</p>"),
      [`${APPS}.csv`]: 'Company,Application Date,Salary,Status,Website\nSpaceX,"July 31, 2026",,Rejected,\nHoneywell,"August 29, 2026","€86,000",Applied,\nHoneywell,"July 31, 2026",,Applied,\n',
      [`${ROWS}/SpaceX 779da6a7024f83ff940a01115415135e.html`]: row(
        "SpaceX",
        '<tr class="property-row property-row-date"><th>Application Date</th><td><time datetime="2026-07-31">July 31, 2026</time></td></tr><tr class="property-row property-row-multi_select"><th>Status</th><td><span class="selected-value select-value-color-red">Rejected</span></td></tr>',
      ),
      [`${ROWS}/Honeywell 3ccda6a7024f8010ba89fad3c901ec37.html`]: row(
        "Honeywell",
        '<tr class="property-row property-row-number"><th>Salary</th><td>€86,000</td></tr><tr class="property-row property-row-multi_select"><th>Status</th><td><span class="selected-value select-value-color-blue">Applied</span></td></tr>',
      ),
      [`${ROWS}/Honeywell 9dada6a7024f82558cd201b7faff1ab8.html`]: row("Honeywell", ""),
      [`${ROWS}/New Application f63da6a7024f82d9bac40146fb04e85e.html`]: row("New Application", ""),
      [`${TASKS}.html`]: page("Tasks", `<a href="Tasks%203b2da6a7024f8009b994f431a1597561.csv">x</a>`),
      [`${TASKS}.csv`]: "Name,Done\nCall back,Yes\n",
      [`${E}/Team HQ/3b2da6a7024f8169864100422194a274/Tasks/Call back 3b2da6a7024f8009b994f431a1597999.html`]: page(
        "Call back",
        "",
        '<table class="properties"><tbody><tr class="property-row property-row-checkbox"><th>Done</th><td><div class="checkbox checkbox-on"></div></td></tr></tbody></table>',
      ),
    }),
    opts,
  );
  const notes = result.pages.find((p) => p.title === "Notes")!;

  it("makes a CSV-linked page a full-page database whose rows are the pages in its folder", () => {
    expect(result.pages.map((p) => p.title)).toEqual(["Notes", "Team HQ"]);
    expect(notes.blocks).toEqual([]);
    expect(notes.database!.rows.map((r) => r.title)).toEqual(["Job Application Tracker", "Books"]);
    expect(notes.database!.rows[1]!.blocks).toMatchObject([{ type: "paragraph", content: [{ text: "Reading list" }] }]);
  });

  it("finds an inline CSV database inside a row, with its title column, sort, typed values and duplicate titles", () => {
    const tracker = notes.database!.rows[0]!;
    expect(tracker.blocks.map((b) => b.type)).toEqual(["database"]);
    const apps = tracker.children[0]!.database!;
    expect(apps.titleName).toBe("Company");
    expect(apps.sorts).toEqual([{ property: "Application Date", direction: "desc" }]);
    expect(apps.properties.map((p) => [p.name, p.type])).toEqual([
      ["Application Date", "date"],
      ["Salary", "number"],
      ["Status", "multi_select"],
      ["Website", "text"],
    ]);
    expect(apps.properties.find((p) => p.name === "Status")!.options).toEqual([
      { name: "Rejected", color: "red" },
      { name: "Applied", color: "blue" },
    ]);
    expect(apps.rows.map((r) => [r.title, r.values])).toEqual([
      ["SpaceX", { "Application Date": "2026-07-31", Status: ["Rejected"] }],
      ["Honeywell", { "Application Date": "2026-08-29", Salary: 86000, Status: ["Applied"] }],
      ["Honeywell", { "Application Date": "2026-07-31", Status: ["Applied"] }],
    ]);
    expect(result.templates).toBe(1); // "New Application" isn't in the CSV
  });

  it("puts a teamspace's pages under a page named after it", () => {
    const team = result.pages.find((p) => p.title === "Team HQ")!;
    expect(team.children.map((c) => c.title)).toEqual(["Tasks"]);
    expect(team.children[0]!.database!.rows[0]).toMatchObject({ title: "Call back", values: { Done: true } });
  });
});

describe("convertExport, edge cases any export can have", () => {
  const E = "Export-1";
  const prop = (type: string, name: string, td: string) => `<tr class="property-row property-row-${type}"><th>${name}</th><td>${td}</td></tr>`;
  const rowPage = (title: string, props: string, body = "") => page(title, body, `<table class="properties"><tbody>${props}</tbody></table>`);
  const link = (href: string, text = "x") => `<a href="${href}">${text}</a>`;

  it("turns links between rows of two databases into a relation, and written times into dates", () => {
    const result = convertExport(
      files({
        [`${E}/Projects aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.html`]: page("Projects", link("Projects%20aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.csv")),
        [`${E}/Projects aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.csv`]: "Name,Created\nLaunch,\"May 1, 2026 9:00 AM\"\n",
        [`${E}/Projects/Launch bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.html`]: rowPage(
          "Launch",
          prop("relation", "Tasks", link("../Tasks/Write%20copy%20cccccccccccccccccccccccccccccccc.html", "Write copy")) +
            prop("created_time", "Created", "May 1, 2026 9:00 AM"),
        ),
        [`${E}/Tasks dddddddddddddddddddddddddddddddd.html`]: page("Tasks", link("Tasks%20dddddddddddddddddddddddddddddddd.csv")),
        [`${E}/Tasks dddddddddddddddddddddddddddddddd.csv`]: "Name\nWrite copy\n",
        [`${E}/Tasks/Write copy cccccccccccccccccccccccccccccccc.html`]: rowPage("Write copy", ""),
      }),
      opts,
    );
    const [projects, tasks] = result.pages;
    const rel = projects!.database!.properties.find((p) => p.name === "Tasks")!;
    expect(rel).toMatchObject({ type: "relation", relationTo: tasks!.database!.dbId });
    expect(projects!.database!.properties.find((p) => p.name === "Created")!.type).toBe("date");
    expect(projects!.database!.rows[0]!.values).toEqual({ Tasks: [tasks!.database!.rows[0]!.id], Created: "2026-05-01T09:00" });
  });

  it("turns a date mention in a page's text into a date mention", () => {
    const result = convertExport(
      files({
        [`${E}/Plan 9999999999999999999999999999999a.html`]: page(
          "Plan",
          '<p>Ship by <time>@December 1, 2026</time>, review <time>@December 3, 2026 3:00 PM</time></p>',
        ),
      }),
      opts,
    );
    expect(result.pages[0]!.blocks[0]!.content).toEqual([
      { type: "text", text: "Ship by ", styles: {} },
      { type: "mention", props: { kind: "date", id: "", date: "2026-12-01" } },
      { type: "text", text: ", review ", styles: {} },
      { type: "mention", props: { kind: "date", id: "", date: "2026-12-03T15:00" } },
    ]);
  });

  it("keeps a relation to pages outside the export as text", () => {
    const result = convertExport(
      files({
        [`${E}/People eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.html`]: page("People", link("People%20eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.csv")),
        [`${E}/People eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.csv`]: "Name\nAna\n",
        [`${E}/People/Ana ffffffffffffffffffffffffffffffff.html`]: rowPage(
          "Ana",
          prop("relation", "Team", link("https://example.com/Other-0123456789abcdef0123456789abcdef", "Design")) +
            prop("person", "Owners", '<span class="user"><img class="icon user-icon" src="x.png"/>Ana</span><span class="user">Bo</span>'),
        ),
      }),
      opts,
    );
    const db = result.pages[0]!.database!;
    expect(db.properties).toEqual([
      { name: "Team", type: "text" },
      { name: "Owners", type: "text" },
    ]);
    expect(db.rows[0]!.values).toEqual({ Team: "Design", Owners: "Ana, Bo" });
  });

  it("makes a database page for a CSV no page links (how Markdown exports write full-page databases)", () => {
    const result = convertExport(
      files({ [`${E}/Reading list 11111111111111111111111111111111.csv`]: "Title,Pages,Done\nDune,412,Yes\nEmma,,No\n" }),
      { ...opts, parseMarkdown: () => [] },
    );
    const db = result.pages[0]!;
    expect(db.title).toBe("Reading list");
    expect(db.database).toMatchObject({ titleName: "Title", properties: [{ name: "Pages", type: "number" }, { name: "Done", type: "checkbox" }] });
    expect(db.database!.rows.map((r) => [r.title, r.values])).toEqual([
      ["Dune", { Pages: 412, Done: true }],
      ["Emma", { Done: false }],
    ]);
  });

  it("keeps a bookmark as a card and an embed in a frame, with their captions", () => {
    const { pages } = convertExport(
      files({
        [`${E}/Links 22222222222222222222222222222222.html`]: page(
          "Links",
          `<figure><a href="https://example.com/a?b=1&amp;c=2" class="bookmark source"><div class="bookmark-info"><div class="bookmark-title">An example</div></div><img src="https://example.com/a.png" class="bookmark-image"/></a><figcaption>Read this</figcaption></figure>
           <figure><div class="source"><a href="https://www.youtube.com/watch?v=jNQXAC9IVRw">https://www.youtube.com/watch?v=jNQXAC9IVRw</a></div></figure>`,
        ),
      }),
      opts,
    );
    expect(pages[0]!.blocks).toMatchObject([
      { type: "bookmark", props: { url: "https://example.com/a?b=1&c=2", caption: "Read this" } },
      { type: "embed", props: { url: "https://www.youtube.com/watch?v=jNQXAC9IVRw" } },
    ]);
  });

  it("keeps descriptions, image icons, inline math and image widths", () => {
    const result = convertExport(
      files({
        [`${E}/Math 22222222222222222222222222222222.html`]: page(
          "Math",
          `<p>Line: <span data-inline-equation="y = mx + b" class="text-equation-token"><span class="katex"><span class="katex-html">y=mx+b y=mx+b</span></span></span></p>
           <figure class="equation"><style></style><div class="equation-container"><span class="katex-display"><span class="katex"><span class="katex-mathml"><math><semantics><annotation encoding="application/x-tex">\\frac{a}{b}</annotation></semantics></math></span><span class="katex-html">ab</span></span></span></div></figure>
           <figure class="image"><a href="Math/graph.png"><img style="width:192px" src="Math/graph.png"/></a></figure>
           <aside class="callout" data-callout-icon="https://example.com/icon.png"><div></div><div style="width:100%"><p>Note</p></div></aside>`,
          `<div class="page-header-icon"><img class="icon" src="Math/face.png"/></div><h1 class="page-title">Math</h1><p class="page-description">Formulas I keep forgetting</p>`,
        ),
        [`${E}/Math/graph.png`]: new Uint8Array([1]),
        [`${E}/Math/face.png`]: new Uint8Array([2]),
      }),
      opts,
    );
    const math = result.pages[0]!;
    expect(math.description).toBe("Formulas I keep forgetting");
    expect(math.icon).toMatch(/^\/api\/files\//);
    expect(math.blocks[0]!.content).toEqual([
      { type: "text", text: "Line: ", styles: {} },
      { type: "inlineEquation", props: { expression: "y = mx + b" } },
    ]);
    expect(math.blocks[1]).toMatchObject({ type: "equation", props: { expression: "\\frac{a}{b}" } });
    expect(math.blocks[2]!.props).toMatchObject({ previewWidth: 192, name: "graph.png" });
    expect(math.blocks[3]!.props).toMatchObject({ emoji: "https://example.com/icon.png" });
    expect(result.files.map((f) => f.name).sort()).toEqual(["face.png", "graph.png"]);
  });

  it("reads a Markdown & CSV export: properties, sub-pages, databases, images and callouts", () => {
    const md = (s: string) => s.replace(/^\n/, "");
    // A tiny stand-in for the editor's Markdown parser: a paragraph per line, links and images.
    const parse = (text: string): ImportBlock[] =>
      text
        .split("\n")
        .filter((l) => l.trim())
        .map((l) => {
          const img = /^!\[(.*)\]\((.+)\)$/.exec(l);
          if (img) return { type: "image", props: { url: img[2]!, caption: img[1]! } };
          const a = /^\[(.+)\]\((.+)\)$/.exec(l);
          if (a) return { type: "paragraph", content: [{ type: "link", href: a[2]!, content: [{ type: "text", text: a[1]!, styles: {} }] }] };
          return { type: "paragraph", content: [{ type: "text", text: l, styles: {} }] };
        });
    const result = convertExport(
      files({
        [`${E}/Home 33333333333333333333333333333333.md`]: md(`
# Home

Status: not a row, so this line stays

[Plan](Home/Plan%2044444444444444444444444444444444.md)

[Tasks](Home/Tasks%2055555555555555555555555555555555.csv)

![shot](Home/shot.png)

<aside>
💡 Remember

</aside>
`),
        [`${E}/Home/Plan 44444444444444444444444444444444.md`]: "# Plan\n\nSteps\n",
        [`${E}/Home/Tasks 55555555555555555555555555555555.csv`]: "Name,Due,Status\nShip,\"June 2, 2026\",Doing\n",
        [`${E}/Home/Tasks/Ship 66666666666666666666666666666666.md`]: "# Ship\n\nDue: June 2, 2026\nStatus: Doing\n\nDetails\n",
        [`${E}/Home/shot.png`]: new Uint8Array([3]),
      }),
      { ...opts, parseMarkdown: parse },
    );
    const home = result.pages[0]!;
    expect(home.blocks.map((b) => b.type)).toEqual(["paragraph", "pageLink", "database", "image", "callout"]);
    expect(home.blocks[0]!.content).toEqual([{ type: "text", text: "Status: not a row, so this line stays", styles: {} }]);
    const plan = home.children.find((c) => c.title === "Plan")!;
    expect(home.blocks[1]!.props).toEqual({ pageId: plan.id });
    const tasks = home.children.find((c) => c.database)!;
    expect(tasks.database!.properties).toEqual([
      { name: "Due", type: "date" },
      { name: "Status", type: "text" },
    ]);
    const ship = tasks.database!.rows[0]!;
    expect(ship).toMatchObject({ title: "Ship", values: { Due: "2026-06-02", Status: "Doing" } });
    expect(ship.blocks).toMatchObject([{ type: "paragraph", content: [{ text: "Details" }] }]); // the property lines aren't body text
    expect(home.blocks[3]!.props!.url).toMatch(/^\/api\/files\//);
    expect(home.blocks[4]).toMatchObject({ type: "callout", props: { emoji: "💡" }, content: [{ text: "Remember" }] });
  });

  it("says what to do when a Markdown export can't be read, or there's nothing to import", () => {
    expect(() => convertExport(files({ "Page abc.md": "# Hi" }), opts)).toThrow(/HTML archive/);
    expect(() => convertExport(files({ "readme.txt": "hi" }), opts)).toThrow(/No importable pages/);
  });
});

describe("files and IDs", () => {
  const real = { ...opts, newId: () => crypto.randomUUID() };
  const DB = "Bugs 33333333333333333333333333333333";
  const rowFile = `Bugs/Crash 44444444444444444444444444444444`;
  const check = (pages: DraftPage[], uploads: { id: string; pageId: string; name: string }[]) => {
    const { database } = pages[0]!;
    expect(database!.properties.find((p) => p.name === "Shots")!.type).toBe("files");
    const row = database!.rows[0]!;
    const own = uploads.find((f) => f.pageId === row.id && f.name === "shot one.png")!;
    expect(row.values!.Shots).toEqual([`/api/files/${own.id} shot one.png`, "https://example.com/spec.pdf"]);
    return database!;
  };

  it("come from an HTML export, uploaded to their row", () => {
    const { pages, files: uploads } = convertExport(
      files({
        [`${DB}.html`]: page(
          "Bugs",
          `<div class="collection-content"><h4 class="collection-title">Bugs</h4><table class="collection-content"><thead><tr><th>Name</th><th>ID</th><th>Shots</th></tr></thead>
            <tbody><tr><td class="cell-title"><a href="${encodeURI(rowFile)}.html">Crash</a></td><td>BUG-12</td><td><span><a href="${encodeURI(rowFile)}/shot%20one.png"><img src="${encodeURI(rowFile)}/shot%20one.png"/></a></span></td></tr></tbody></table></div>`,
        ),
        [`${rowFile}.html`]: page(
          "Crash",
          "<p>x</p>",
          `<table class="properties"><tbody>
            <tr class="property-row property-row-auto_increment_id"><th>ID</th><td>BUG-12</td></tr>
            <tr class="property-row property-row-file"><th>Shots</th><td><span><a href="Crash%2044444444444444444444444444444444/shot%20one.png"><img src="Crash%2044444444444444444444444444444444/shot%20one.png"/></a></span><span><a href="https://example.com/spec.pdf">https://example.com/spec.pdf</a></span></td></tr>
          </tbody></table>`,
        ),
        [`${rowFile}/shot one.png`]: new Uint8Array([137, 80, 78, 71]),
      }),
      real,
    );
    const database = check(pages, uploads);
    expect(database.properties.find((p) => p.name === "ID")).toMatchObject({ type: "unique_id", prefix: "BUG" });
    expect(database.rows[0]!.values!.ID).toBe(12);
  });

  it("come from a CSV, where a files column is known by what its cells point at", () => {
    const { pages, files: uploads } = convertExport(
      files({
        [`${DB}.csv`]: `Name,Link,Shots\nCrash,https://example.com,"${encodeURI(rowFile)}/shot%20one.png, https://example.com/spec.pdf"\n`,
        [`${rowFile}/shot one.png`]: new Uint8Array([137, 80, 78, 71]),
      }),
      real,
    );
    expect(check(pages, uploads).properties.find((p) => p.name === "Link")!.type).toBe("text");
  });
});
