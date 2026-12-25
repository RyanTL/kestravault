import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BlockNoteEditor } from "@blocknote/core";
import { yDocToBlocks } from "@blocknote/core/yjs";
import {
  appendBlock,
  appendContainers,
  appendMarkdown,
  appendPageBlock,
  blockContainer,
  containerIn,
  hasPageBlock,
  inlineToMarkdown,
  parseInline,
  removeContainers,
  removePageBlocks,
  replaceWithMarkdown,
  texDelimiters,
  withoutTags,
} from "./markdown.ts";
import { closeTags, parsePage } from "../shared/markdown.ts";
import { FRAGMENT, docToMarkdown } from "./pages.ts";

// The real check: BlockNote itself must read what the server writes.
const editor = BlockNoteEditor.create();
const read = (doc: Y.Doc) => yDocToBlocks(editor, doc, FRAGMENT);

function docFrom(markdown: string): Y.Doc {
  const doc = new Y.Doc();
  appendMarkdown(doc.getXmlFragment(FRAGMENT), markdown);
  return doc;
}

describe("inlineToMarkdown", () => {
  it("puts spaces outside a mark and leaves literal *, _ and ` as text", () => {
    expect(inlineToMarkdown([{ text: " text ", styles: { bold: {} } }])).toBe(" **text** ");
    expect(inlineToMarkdown([{ text: " text", styles: { bold: {}, italic: {} } }])).toBe(" **_text_**");
    expect(inlineToMarkdown([{ text: "text ", styles: { strike: {} } }])).toBe("~~text~~ ");
    expect(inlineToMarkdown([{ text: " both ", styles: { bold: {}, link: { href: "https://e.com" } } }])).toBe(" **[both](https://e.com)** ");
    // *italic* is written back with underscores; the letters are the same.
    expect(inlineToMarkdown(parseInline("*stars*"))).toBe("_stars_");

    const literal = "snake_case and 2 * 3, plus *stars*, `tick` and ~~nope~~";
    const escaped = inlineToMarkdown([{ text: literal, styles: {} }]);
    expect(parseInline(escaped)).toEqual([{ text: literal, styles: {} }]);
    expect(escaped).toBe("snake_case and 2 * 3, plus \\*stars*, \\`tick` and \\~~nope~~");
  });

  it("keeps a backtick inside code, and a code block's text literal", () => {
    expect(inlineToMarkdown([{ text: "look`up", styles: { code: {} } }])).toBe("``look`up``");
    expect(parseInline("``look`up``")).toEqual([{ text: "look`up", styles: { code: {} } }]);
    expect(inlineToMarkdown([{ text: "`start", styles: { code: {} } }])).toBe("`` `start``");
    expect(parseInline("`` `start``")).toEqual([{ text: "`start", styles: { code: {} } }]);
    // A fenced code block stays literal, asterisks and all.
    expect(docToMarkdown(docFrom("```\nconst x = a * b;\n```"))).toBe("```\nconst x = a * b;\n```");
  });
});

describe("toggles and callouts", () => {
  type Block = { type: string; content: { text: string }[]; children: Block[] };
  const md = [
    '<toggle heading="h2" color="red_bg">',
    "Plan **B**",
    "",
    "Inside.",
    "",
    "```js",
    "</toggle>",
    "  two",
    "```",
    "",
    "<toggle>",
    "Deeper",
    "",
    "- a",
    "  - b",
    "</toggle>",
    "</toggle>",
    "",
    '<callout icon="🔥">',
    "Hot",
    "</callout>",
    "",
    "- item",
    "  <toggle>",
    "  In a list",
    "",
    "  Text",
    "  </toggle>",
    "- next",
    "",
    "After",
  ].join("\n");

  it("are read as BlockNote's blocks, with what's inside nested", () => {
    // The callout is the app's own block, which BlockNote alone skips.
    const [heading, item, next, after] = read(docFrom(md)) as unknown as Block[];
    expect(heading).toMatchObject({ type: "heading", props: { level: 2, isToggleable: true, backgroundColor: "red" } });
    expect(heading!.content.map((c) => c.text)).toEqual(["Plan ", "B"]);
    expect(heading!.children.map((b) => b.type)).toEqual(["paragraph", "codeBlock", "toggleListItem"]);
    expect(heading!.children[1]!.content[0]!.text).toBe("</toggle>\n  two");
    expect(heading!.children[2]!.children[0]).toMatchObject({ type: "bulletListItem", children: [{ type: "bulletListItem" }] });
    expect(item!.children).toMatchObject([{ type: "toggleListItem", children: [{ type: "paragraph" }] }]);
    expect([next!.type, after!.type]).toEqual(["bulletListItem", "paragraph"]);
  });

  it("come back as they were written", () => {
    // The fence's language isn't kept.
    const written = md.replace("```js", "```");
    expect(docToMarkdown(docFrom(md))).toBe(written);
    expect(docToMarkdown(docFrom(written))).toBe(written);
  });

  it("reads <details>, an empty title, ▸ and a tag on one line; an unclosed tag is text", () => {
    const back = (s: string) => docToMarkdown(docFrom(s));
    expect(back("<details>\n<summary>## More</summary>\n\nText\n</details>")).toBe('<toggle heading="h2">\nMore\n\nText\n</toggle>');
    expect(back("<toggle>\n<p />\n\nText\n</toggle>")).toBe("<toggle>\n<p />\n\nText\n</toggle>");
    expect(back("▸ Old\n  - in it")).toBe("<toggle>\nOld\n\n- in it\n</toggle>");
    expect(back("<toggle>One line</toggle>")).toBe("<toggle>\nOne line\n</toggle>");
    expect(back("Look:\n<toggle>\nnever closed")).toBe("Look:\n\n\\<toggle>\\\nnever closed");
    expect(back("\\<toggle>")).toBe("\\<toggle>");
  });

  it("read without the tags as the lines you see", () => {
    expect(withoutTags(md).split("\n").slice(0, 3)).toEqual(["## Plan **B**", "", "Inside."]);
    expect(withoutTags(md)).not.toMatch(/callout|<toggle/);
  });
});

describe("breadcrumbs", () => {
  const back = (s: string) => docToMarkdown(docFrom(s));
  it("parses breadcrumb tag on its own line", () => {
    for (const md of ["<breadcrumb/>\n\n# One", "- item\n  <breadcrumb/>\n- next", "\\<breadcrumb/>"]) expect(back(md)).toBe(md);
    for (const md of ["<breadcrumb />", "<breadcrumb></breadcrumb>"]) expect(back(md)).toBe("<breadcrumb/>");
    expect(docFrom("<breadcrumb/>").getXmlFragment(FRAGMENT).toString()).toContain("<breadcrumb");
  });
});

describe("merged table cells", () => {
  const back = (s: string) => docToMarkdown(docFrom(s));
  it("say which cell they are part of", () => {
    const md = "| Quarter | Sales | << |\n| --- | --- | --- |\n| Q1 | North | South |\n| ^^ | 10 | \\<< |";
    expect(back(md)).toBe(md);
    const xml = docFrom(md).getXmlFragment(FRAGMENT).toString();
    expect(xml).toContain('colspan="2"');
    expect(xml).toContain('rowspan="2"');
  });
  it("leaves places empty when the marks make no rectangle, or point outside", () => {
    expect(back("| a | b |\n| --- | --- |\n| ^^ | << |\n| c | d |")).toBe("| a | b |\n| --- | --- |\n|  |  |\n| c | d |");
    expect(back("| << | b |\n| --- | --- |\n| 1 | 2 |")).toBe("| \\<< | b |\n| --- | --- |\n| 1 | 2 |");
  });
});

describe("a table of contents", () => {
  const back = (s: string) => docToMarkdown(docFrom(s));

  it("parses [TOC] on its own line, also in a list, a toggle or tag", () => {
    for (const md of ["Intro\n\n[TOC]\n\n# One", "- item\n  [TOC]\n- next", "<toggle>\nTitle\n\n[TOC]\n</toggle>", '<table_of_contents color="gray"/>']) expect(back(md)).toBe(md);
    for (const md of ["[toc]", "[[_TOC_]]", "[[TOC]]", "<table_of_contents/>", "<table_of_contents></table_of_contents>"]) expect(back(md)).toBe("[TOC]");
    expect(back("Text\n[TOC]\nMore")).toBe("Text\n\n[TOC]\n\nMore");
    expect(docFrom("[TOC]").getXmlFragment(FRAGMENT).toString()).toContain("<tableofcontents ");
  });

  it("is text when it's escaped or in a line, and nothing to read", () => {
    expect(back("\\[TOC]")).toBe("\\[TOC]");
    expect(docFrom("\\[TOC]").getXmlFragment(FRAGMENT).toString()).toContain("[TOC]");
    expect(docFrom("See [TOC] above").getXmlFragment(FRAGMENT).toString()).not.toContain("tableofcontents");
    expect(withoutTags("[TOC]\n# One")).toBe("# One");
  });
});

describe("links to the outside", () => {
  const back = (s: string) => docToMarkdown(docFrom(s));
  const url = "https://a.test/post?x=1&y=2";

  it("are a bookmark or an embed on their own line, with a caption", () => {
    for (const tag of ["bookmark", "embed"]) {
      const md = `<${tag} url="${url}" title="a.test/post?x=1&y=2">Read *this*</${tag}>`;
      expect(back(md)).toBe(md);
      expect(back(`- item\n  <${tag} url="${url}"/>\n- next`)).toBe(`- item\n  <${tag} url="${url}" title="a.test/post?x=1&y=2"></${tag}>\n- next`);
      expect(back(`Text\n<${tag} source='${url}'>\nCaption\n</${tag}>\nMore`)).toBe(`Text\n\n<${tag} url="${url}" title="a.test/post?x=1&y=2">Caption</${tag}>\n\nMore`);
    }
    const colored = `<bookmark url="${url}" title="a.test/post?x=1&y=2" color="blue_bg"></bookmark>`;
    expect(back(colored)).toBe(colored);
  });

  it("keep what's said when there's no address to show", () => {
    expect(back('<bookmark url="javascript:alert(1)">Click</bookmark>')).toBe("Click");
    expect(back(`<embed url=""/>`)).toBe("");
    expect(back(`\\<bookmark url="${url}"/>`)).toBe(`\\<bookmark url="${url}"/>`);
    expect(back(`\`<embed url="x"/>\` is how`)).toBe(`\`<embed url="x"/>\` is how`);
  });

  it("are a mention in a line, beside mentions of pages and plain links", () => {
    const line = `See @[a.test/post?x=1&y=2](${url}), [a link](${url}) and @[today](date:2026-12-23)`;
    expect(back(line)).toBe(line.replace("today", "December 23, 2026"));
    expect(docFrom(line).getXmlFragment(FRAGMENT).toString()).toContain("<linkmention ");
  });

  it("read as words in a line of plain text", () => {
    expect(withoutTags(`One\n<bookmark url="${url}" title="A post"></bookmark>\n<embed url="${url}" title="T">Look</embed>`)).toBe("One\nA post\nLook");
  });
});

describe("equations", () => {
  const back = (s: string) => docToMarkdown(docFrom(s));
  const nodes = (s: string) => docFrom(s).getXmlFragment(FRAGMENT).toString();

  it("parses blocks between $$ lines, also on one line, in a list, a toggle or container tag", () => {
    const md = "Before\n\n$$\n\\begin{cases}\n  x \\\\\n -x\n\\end{cases}\n$$\n\nAfter";
    expect(back(md)).toBe(md);
    expect(nodes("$$\\frac{a}{b}$$")).toContain('<equation backgroundColor="default" expression="\\frac{a}{b}"');
    expect(back("$$x$$")).toBe("$$\nx\n$$");
    expect(back("$$ x\n+ y $$")).toBe("$$\nx\n+ y\n$$");
    expect(back("Text\n$$\nx\n$$")).toBe("Text\n\n$$\nx\n$$");
    const nested = "- item\n  $$\n  x\n  $$\n- next";
    expect(back(nested)).toBe(nested);
    const toggle = "<toggle>\nTitle\n\n$$\nx\n$$\n</toggle>";
    expect(back(toggle)).toBe(toggle);
    const colored = '<equation color="red_bg">\nx^2\n</equation>';
    expect(back(colored)).toBe(colored);
    expect(withoutTags(md)).toBe("Before\n\n\\begin{cases}\n  x \\\\\n -x\n\\end{cases}\n\nAfter");
  });

  it("go inside a line and a table cell", () => {
    expect(nodes("so $E = mc^2$, then")).toContain('<inlineequation expression="E = mc^2">');
    for (const md of ["so $E = mc^2$, then", "**bold** $x_1 + x_2$", "a$`x`$b", "| $a$ | b |\n| --- | --- |\n| $\\|x\\|$ | $y$ |"]) expect(back(md)).toBe(md);
    expect(back("typed $$x$$ here")).toBe("typed $x$ here");
    expect(back("price $`\\$5`$")).toBe("price $\\$5$");
  });

  it("in chat also come as \\\\(…\\\\) and \\\\[…\\\\], but not inside code", () => {
    expect(texDelimiters("so \\(x^2\\)\n\\[\na\n\\]\n`\\(c\\)`")).toBe("so $`x^2`$\n$$\na\n$$\n`\\(c\\)`");
  });

  it("leave money, shell variables and lone $$ as text", () => {
    for (const md of ["$5 and $10", "from $5 to $10, or $3/$4", "cd $HOME/bin:$PATH", "a $ b $ c"]) {
      expect(nodes(md)).not.toContain("quation");
      expect(back(md)).toBe(md);
    }
    const text = (s: string) => {
      const doc = new Y.Doc();
      const written = inlineToMarkdown([{ text: s, styles: {} }]);
      appendMarkdown(doc.getXmlFragment(FRAGMENT), written);
      return doc.getXmlFragment(FRAGMENT).toString().replace(/<[^>]*>/g, "");
    };
    for (const s of ["$x$", "$$x$$ y", "$`x`$"]) expect(text(s)).toBe(s);
    expect(back("\\$$\n\nx\n\n\\$$")).toBe("\\$$\n\nx\n\n\\$$");
    expect(back("$$\nnever closed")).not.toContain("quation");
  });
});

describe("columns", () => {
  const back = (s: string) => docToMarkdown(docFrom(s));
  const even = "<columns>\n<column>\n# Left\n\n- a\n  - b\n</column>\n<column>\n![x](https://x.y/a.png)\n</column>\n</columns>";

  it("are a columnList of columns, each with its share of the width", () => {
    const doc = docFrom(`Above\n\n${even.replace("<column>", '<column ratio="25">')}\n\nBelow`);
    const group = doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement;
    const [above, list, below] = group.toArray() as Y.XmlElement[];
    expect([above!.nodeName, list!.nodeName, below!.nodeName]).toEqual(["blockContainer", "columnList", "blockContainer"]);
    const columns = list!.toArray() as Y.XmlElement[];
    expect(columns.map((c) => [c.nodeName, c.getAttribute("width"), c.length])).toEqual([["column", 0.5, 2], ["column", 1, 1]]);
    expect(new Set([list, ...columns].map((e) => e!.getAttribute("id"))).size).toBe(3);
  });

  it("come back as written, with ratios only when they differ", () => {
    expect(back(even)).toBe(even);
    const uneven = '<columns>\n<column ratio="30">\na\n</column>\n<column ratio="70">\n<toggle>\nb\n\nc\n</toggle>\n</column>\n</columns>';
    expect(back(uneven)).toBe(uneven);
    expect(back("<columns>\n<column>\na\n</column>\n<column>\n</column>\n</columns>")).toBe("<columns>\n<column>\na\n</column>\n<column>\n</column>\n</columns>");
  });

  it("reads indented container blocks", () => {
    expect(back("<columns>\n\t<column>\n\t\tOne\n\t\t- two\n\t</column>\n\t<column>\n\t\tThree\n\t</column>\n</columns>")).toBe(
      "<columns>\n<column>\nOne\n\n- two\n</column>\n<column>\nThree\n</column>\n</columns>",
    );
  });

  it("alone, nested or stray are the blocks in them", () => {
    expect(back("<columns>\n<column>\na\n</column>\n</columns>")).toBe("a");
    expect(back("<column>\na\n</column>\n\nb")).toBe("a\n\nb");
    expect(back(`<columns>\n<column>\n${even}\n</column>\n<column>\nz\n</column>\n</columns>`)).toBe(
      "<columns>\n<column>\n# Left\n\n- a\n  - b\n\n![x](https://x.y/a.png)\n</column>\n<column>\nz\n</column>\n</columns>",
    );
    expect(withoutTags(even)).toBe("# Left\n\n- a\n  - b\n![x](https://x.y/a.png)");
  });

  it("lose a column emptied from outside, and fold when one is left", () => {
    const doc = docFrom("<columns>\n<column>\na\n</column>\n<column>\nb\n</column>\n</columns>\n\nc");
    const fragment = doc.getXmlFragment(FRAGMENT);
    const list = (fragment.get(0) as Y.XmlElement).get(0) as Y.XmlElement;
    const first = (list.get(0) as Y.XmlElement).get(0) as Y.XmlElement;
    expect(containerIn(fragment, String(first.getAttribute("id")))).toBe(first);
    doc.transact(() => removeContainers(fragment, [first]));
    expect(docToMarkdown(doc)).toBe("b\n\nc");
  });
});

describe("parseInline", () => {
  it("keeps an address with parentheses whole", () => {
    const planet = "https://en.wikipedia.org/wiki/Mercury_(planet)";
    for (const line of [`(see [Mercury](${planet}))`, `(see @[Mercury](${planet}))`]) expect(inlineToMarkdown(parseInline(line))).toBe(line);
    expect(parseInline(`[Mercury](${planet})`)).toEqual([{ text: "Mercury", styles: { link: { href: planet } } }]);
    // One on its own would end the link.
    expect(inlineToMarkdown([{ text: "x", styles: { link: { href: "https://a.b/c)d" } } }])).toBe("[x](https://a.b/c%29d)");
  });

  it("handles bold, italic, code, strike and links", () => {
    expect(parseInline("a **b** *c* `d*e` ~~f~~ [g](https://x.y)")).toEqual([
      { text: "a ", styles: {} },
      { text: "b", styles: { bold: {} } },
      { text: " ", styles: {} },
      { text: "c", styles: { italic: {} } },
      { text: " ", styles: {} },
      { text: "d*e", styles: { code: {} } },
      { text: " ", styles: {} },
      { text: "f", styles: { strike: {} } },
      { text: " ", styles: {} },
      { text: "g", styles: { link: { href: "https://x.y" } } },
    ]);
  });

  it("nests styles and leaves snake_case alone", () => {
    expect(parseInline("**bold [link](/p/1)** my_var_name")).toEqual([
      { text: "bold ", styles: { bold: {} } },
      { text: "link", styles: { bold: {}, link: { href: "/p/1" } } },
      { text: " my_var_name", styles: {} },
    ]);
  });
});

describe("appendMarkdown", () => {
  it("writes blocks BlockNote reads back", () => {
    const blocks = read(
      docFrom(`# Leads

Collected **today** from the [form](https://example.com).

- Acme
  - contact: Jane
- Globex
1. first
- [ ] call back
- [x] emailed

> a quote
> over two lines

\`\`\`ts
const x = 1;
\`\`\`

---

| Name | Email |
| --- | --- |
| Jane | jane@acme.com |`),
    );
    expect(blocks.map((b) => b.type)).toEqual([
      "heading",
      "paragraph",
      "bulletListItem",
      "bulletListItem",
      "numberedListItem",
      "checkListItem",
      "checkListItem",
      "quote",
      "codeBlock",
      "divider",
      "table",
    ]);
    expect(blocks[0]!.props).toMatchObject({ level: 1 });
    expect(blocks[1]!.content).toEqual([
      { type: "text", text: "Collected ", styles: {} },
      { type: "text", text: "today", styles: { bold: true } },
      { type: "text", text: " from the ", styles: {} },
      { type: "link", href: "https://example.com", content: [{ type: "text", text: "form", styles: {} }] },
      { type: "text", text: ".", styles: {} },
    ]);
    expect(blocks[2]!.children.map((c) => c.type)).toEqual(["bulletListItem"]);
    expect(blocks[6]!.props).toMatchObject({ checked: true });
    expect(blocks[7]!.content).toEqual([{ type: "text", text: "a quote\nover two lines", styles: {} }]);
    expect(blocks[8]!.props).toMatchObject({ language: "ts" });
    const table = blocks[10]!.content as { rows: { cells: { content: { text: string }[] }[] }[] };
    expect(table.rows[1]!.cells.map((c) => c.content[0]?.text)).toEqual(["Jane", "jane@acme.com"]);
  });

  it("appends after existing content, replacing BlockNote's trailing empty paragraph", () => {
    const doc = docFrom("first");
    const fragment = doc.getXmlFragment(FRAGMENT);
    const group = fragment.get(0) as Y.XmlElement;
    // What the editor leaves at the end of every page.
    const empty = new Y.XmlElement("blockContainer");
    empty.setAttribute("id", "trailing");
    empty.insert(0, [new Y.XmlElement("paragraph")]);
    group.insert(group.length, [empty]);

    appendMarkdown(fragment, "second");
    expect(read(doc).map((b) => b.content)).toEqual([
      [{ type: "text", text: "first", styles: {} }],
      [{ type: "text", text: "second", styles: {} }],
    ]);
    expect(docToMarkdown(doc)).toBe("first\n\nsecond");
  });

  it("keeps a single newline as a line break and a blank line as a new block", () => {
    const doc = docFrom("A sentence\nLong-term: keep going");
    const blocks = read(doc);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.type).toBe("paragraph");
    expect((blocks[0]!.content as { text?: string }[]).map((c) => c.text ?? "").join("")).toBe("A sentence\nLong-term: keep going");
    const md = "A sentence\\\nLong-term: keep going";
    expect(docToMarkdown(doc)).toBe(md);
    expect(docToMarkdown(docFrom(md))).toBe(md);
    // Two trailing spaces are the same break as a backslash.
    expect(docToMarkdown(docFrom("A sentence  \nLong-term: keep going"))).toBe(md);

    const split = "A sentence\n\nLong-term: keep going";
    expect(read(docFrom(split)).map((b) => b.type)).toEqual(["paragraph", "paragraph"]);
    expect(docToMarkdown(docFrom(split))).toBe(split);

    // A heading on the next line is its own block, and the blank line comes back.
    expect(docToMarkdown(docFrom("**Now:** math\n## Later"))).toBe("**Now:** math\n\n## Later");
    expect(docToMarkdown(docFrom("**Now:** math\n\n## Later"))).toBe("**Now:** math\n\n## Later");

    // A break marker keeps the next line even when it looks like a list.
    const forced = "A sentence\\\n- item";
    expect(read(docFrom(forced))).toHaveLength(1);
    expect(docToMarkdown(docFrom(forced))).toBe(forced);
    expect(docToMarkdown(docFrom("A sentence\n- item"))).toBe("A sentence\n\n- item");

    // Marks close before the break. Wrapped list items stay one item. Lists stay tight.
    expect(docToMarkdown(docFrom("**bold**\nnext"))).toBe("**bold**\\\nnext");
    expect(docToMarkdown(docFrom("see [docs](https://example.com)\nmore"))).toBe("see [docs](https://example.com)\\\nmore");
    expect(docToMarkdown(docFrom("- one\n  more words\n- two\n\nParagraph"))).toBe("- one more words\n- two\n\nParagraph");
    expect(docToMarkdown(docFrom("- one\\\n  more words\n- two"))).toBe("- one\\\n  more words\n- two");

    expect(docToMarkdown(docFrom("> quote\n> more"))).toBe("> quote\\\n> more");
    expect(docToMarkdown(docFrom("> quote\n\n> more"))).toBe("> quote\n\n> more");
    expect(docToMarkdown(docFrom("```\nline one\nline two\n```"))).toBe("```\nline one\nline two\n```");
  });

  it("writes an image on its own line as an image block", () => {
    const blocks = read(docFrom("![A cat](https://example.com/cat.png)\n\nsee ![inline](x.png) here"));
    expect(blocks.map((b) => b.type)).toEqual(["image", "paragraph"]);
    expect(blocks[0]!.props).toMatchObject({ url: "https://example.com/cat.png", name: "A cat", caption: "", showPreview: true });
  });

  it("round-trips an image between a sentence and the next line", () => {
    const written = ["Before", "![System diagram](/api/files/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee)", "After"].join("\n");
    const md = ["Before", "", "![System diagram](/api/files/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee)", "", "After"].join("\n");
    const doc = docFrom(written);
    const blocks = read(doc);
    expect(blocks.map((b) => b.type)).toEqual(["paragraph", "image", "paragraph"]);
    expect(blocks[1]!.props).toMatchObject({
      url: "/api/files/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      name: "System diagram",
    });
    expect(docToMarkdown(doc)).toBe(md);
    expect(docToMarkdown(docFrom(docToMarkdown(doc)))).toBe(md);
  });

  it("reads links and tables back out as Markdown", () => {
    const doc = docFrom(`See [The future of learning?](https://example.com/a) and **[bold](/p/1) link**.

| Name | Link |
| --- | --- |
| Post | [Another post](https://example.com/b?x=1) |`);
    expect(docToMarkdown(doc)).toBe(
      "See [The future of learning?](https://example.com/a) and **[bold](/p/1) link**.\n\n" +
        "| Name | Link |\n| --- | --- |\n| Post | [Another post](https://example.com/b?x=1) |",
    );
  });

  it("round-trips heading levels 1 through 4, and makes deeper ones a 4", () => {
    const written = ["# One", "## Two", "### Three", "#### Four", "##### Five", "###### Six"].join("\n");
    const md = ["# One", "## Two", "### Three", "#### Four", "#### Five", "#### Six"].join("\n\n");
    const doc = docFrom(written);
    const blocks = read(doc);
    expect(blocks.map((b) => b.type)).toEqual(["heading", "heading", "heading", "heading", "heading", "heading"]);
    expect(blocks.map((b) => ("level" in b.props ? b.props.level : undefined))).toEqual([1, 2, 3, 4, 4, 4]);
    expect(docToMarkdown(doc)).toBe(md);
    expect(docToMarkdown(docFrom(docToMarkdown(doc)))).toBe(md);
  });

  it("round-trips numbered lists in order, with a custom start and nesting", () => {
    // Written as 1. 1. 1. (what an agent often emits) and as an explicit sequence.
    const counted = ["1. first", "1. second **bold**", "1. third"].join("\n");
    expect(docToMarkdown(docFrom(counted))).toBe(["1. first", "2. second **bold**", "3. third"].join("\n"));

    const md = [
      "1. first",
      "2. second **bold**",
      "  1. nested",
      "  2. nested two",
      "3. third",
      "",
      "Gap",
      "",
      "5. from five",
      "6. from six",
      "- bullet",
      "9. after a bullet",
    ].join("\n");
    const doc = docFrom(md);
    const blocks = read(doc);
    expect(blocks.map((b) => b.type)).toEqual([
      "numberedListItem",
      "numberedListItem",
      "numberedListItem",
      "paragraph",
      "numberedListItem",
      "numberedListItem",
      "bulletListItem",
      "numberedListItem",
    ]);
    const startOf = (b: (typeof blocks)[number]) => ("start" in b.props ? b.props.start : undefined);
    expect(startOf(blocks[0]!)).toBeUndefined();
    expect(blocks[1]!.children.map((c) => c.type)).toEqual(["numberedListItem", "numberedListItem"]);
    expect(startOf(blocks[1]!.children[0]!)).toBeUndefined();
    expect(startOf(blocks[4]!)).toBe(5);
    expect(startOf(blocks[5]!)).toBeUndefined();
    expect(startOf(blocks[7]!)).toBe(9);
    expect(docToMarkdown(doc)).toBe(md);
    expect(docToMarkdown(docFrom(docToMarkdown(doc)))).toBe(md);
  });

  it("round-trips bold, italic, code, strike, a heading, a list, a link and a table", () => {
    const md = [
      "# Marks",
      "",
      "**Now:** math, _Last updated: Oct 24_, `code`, ~~strike~~, **_both_**, and **[a link](https://example.com/a)**.",
      "",
      "- item with **bold** and _italic_",
      "",
      "| Name | Note |",
      "| --- | --- |",
      "| **Now** | [docs](https://example.com/b) |",
    ].join("\n");
    const doc = docFrom(md);
    // Stored as marks, not flattened: the loss was only on the way back out.
    const paragraph = read(doc)[1]!.content as { type: string; text?: string; styles?: object; href?: string; content?: { text: string; styles: object }[] }[];
    expect(paragraph).toEqual([
      { type: "text", text: "Now:", styles: { bold: true } },
      { type: "text", text: " math, ", styles: {} },
      { type: "text", text: "Last updated: Oct 24", styles: { italic: true } },
      { type: "text", text: ", ", styles: {} },
      { type: "text", text: "code", styles: { code: true } },
      { type: "text", text: ", ", styles: {} },
      { type: "text", text: "strike", styles: { strike: true } },
      { type: "text", text: ", ", styles: {} },
      { type: "text", text: "both", styles: { bold: true, italic: true } },
      { type: "text", text: ", and ", styles: {} },
      { type: "link", href: "https://example.com/a", content: [{ type: "text", text: "a link", styles: { bold: true } }] },
      { type: "text", text: ".", styles: {} },
    ]);
    expect(docToMarkdown(doc)).toBe(md);
    expect(docToMarkdown(docFrom(docToMarkdown(doc)))).toBe(md);
  });

  it("reads marks the editor stores as booleans, and keeps spaces out of them", () => {
    const doc = new Y.Doc();
    const group = new Y.XmlElement("blockGroup");
    const container = new Y.XmlElement("blockContainer");
    const paragraph = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    // What the editor writes: boolean marks, and a link attribute, spaces included.
    text.applyDelta([
      { insert: "Say" },
      { insert: " text ", attributes: { bold: true } },
      { insert: "and " },
      { insert: "both", attributes: { bold: true, italic: true, link: { href: "https://e.com/x" } } },
    ]);
    paragraph.insert(0, [text]);
    container.insert(0, [paragraph]);
    group.insert(0, [container]);
    doc.getXmlFragment(FRAGMENT).insert(0, [group]);
    expect(docToMarkdown(doc)).toBe("Say **text** and **_[both](https://e.com/x)_**");
  });

  it("replaces a body", () => {
    const doc = docFrom("old");
    replaceWithMarkdown(doc.getXmlFragment(FRAGMENT), "## new");
    expect(docToMarkdown(doc)).toBe("## new");
  });
});

describe("appendPageBlock", () => {
  it("goes above the trailing empty line, where an open editor's cursor sits", () => {
    const doc = docFrom("Intro");
    const f = doc.getXmlFragment(FRAGMENT);
    const group = f.get(0) as Y.XmlElement;
    group.insert(group.length, [new Y.XmlElement("blockContainer")]);
    (group.get(group.length - 1) as Y.XmlElement).setAttribute("id", "empty");
    (group.get(group.length - 1) as Y.XmlElement).insert(0, [new Y.XmlElement("paragraph")]);
    appendPageBlock(f, "p1");
    const types = group.toArray().map((c) => ((c as Y.XmlElement).get(0) as Y.XmlElement).nodeName);
    expect(types).toEqual(["paragraph", "pageLink", "paragraph"]);
    expect((group.get(2) as Y.XmlElement).getAttribute("id")).toBe("empty");
    expect(hasPageBlock(f, "p1", ["pageLink"])).toBe(true);
  });
});

describe("removePageBlocks", () => {
  it("leaves a body BlockNote can read when it takes the only block", () => {
    const doc = new Y.Doc();
    const f = doc.getXmlFragment(FRAGMENT);
    appendBlock(f, "pageLink", { pageId: "p1" });
    expect(hasPageBlock(f, "p1", ["pageLink"])).toBe(true);
    expect(removePageBlocks(f, "p1", ["pageLink"])).toBe(1);
    expect(hasPageBlock(f, "p1", ["pageLink"])).toBe(false);
    expect(read(doc).map((b) => b.type)).toEqual(["paragraph"]);
  });

  it("finds a block nested under another and drops the emptied group", () => {
    const doc = docFrom("- Item");
    const f = doc.getXmlFragment(FRAGMENT);
    const item = (f.get(0) as Y.XmlElement).get(0) as Y.XmlElement;
    const link = new Y.XmlElement("blockContainer");
    link.setAttribute("id", "nested");
    const content = new Y.XmlElement("pageLink");
    content.setAttribute("pageId", "p2");
    link.insert(0, [content]);
    const group = new Y.XmlElement("blockGroup");
    group.insert(0, [link]);
    item.insert(item.length, [group]);
    expect(removePageBlocks(f, "p2", ["pageLink"])).toBe(1);
    const blocks = read(doc);
    expect(blocks.map((b) => b.type)).toEqual(["bulletListItem"]);
    expect(blocks[0]!.children).toEqual([]);
  });
});

describe("tabs", () => {
  const written = `Above

<tabs>
<tab icon="📋">
Plan & \\*scope*

First words

- One
  - Two
</tab>
<tab>
Links

<columns>
<column>
L
</column>
<column>
R
</column>
</columns>

<toggle>
More

Hidden
</toggle>
</tab>
<tab>
<p />
</tab>
</tabs>

Below`;
  it("write and read back the same, names, icons, what's in each", () => {
    expect(docToMarkdown(docFrom(written))).toBe(written);
    const [, tabs] = parsePage(written);
    expect(tabs!.children.map((t) => t.props)).toEqual([{ name: "Plan & *scope*", icon: "📋" }, { name: "Links" }, { name: "" }]);
    expect(tabs!.children.map((t) => t.children.map((c) => c.type))).toEqual([["paragraph", "bulletListItem"], ["columnList", "toggleListItem"], []]);
  });

  it("reads HTML blocks as agents write them: one-line form, named attribute, or unnamed", () => {
    const names = (md: string) => parsePage(md).flatMap((b) => b.children.map((t) => [t.props?.name, t.children.map((c) => c.text)]));
    expect(names('<tabs>\n\t<tab icon="📋">Overview\n\t\tWords\n\t</tab>\n\t<tab>Details</tab>\n</tabs>')).toEqual([["Overview", ["Words"]], ["Details", []]]);
    expect(names('<tabs>\n<tab title="Overview">\nWords\n</tab>\n</tabs>')).toEqual([["Overview", ["Words"]]]);
    expect(names("<tabs>\n<tab>\n# A heading\n</tab>\n</tabs>")).toEqual([["", ["A heading"]]]);
    expect(names("<tab>\nAlone\n\nWords\n</tab>")).toEqual([["Alone", ["Words"]]]);
  });

  it("leave their names and words in what people read", () => {
    expect(withoutTags(written)).toContain("First words");
    expect(withoutTags(written)).not.toMatch(/<\/?tab/);
  });

  it("keep an emptied tab, and go when the last tab does", () => {
    const doc = docFrom("<tabs>\n<tab>\nA\n\nx\n</tab>\n<tab>\nB\n\ny\n</tab>\n</tabs>\n\nEnd");
    const fragment = doc.getXmlFragment(FRAGMENT);
    const [tabs] = (fragment.get(0) as Y.XmlElement).toArray() as Y.XmlElement[];
    const [a, b] = tabs!.toArray() as Y.XmlElement[];
    removeContainers(fragment, [a!.get(0) as Y.XmlElement]);
    expect(docToMarkdown(doc)).toBe("<tabs>\n<tab>\nA\n</tab>\n<tab>\nB\n\ny\n</tab>\n</tabs>\n\nEnd");
    appendContainers(fragment, [blockContainer({ type: "paragraph", text: "z", children: [] })], { under: String(b!.getAttribute("id")) });
    expect(docToMarkdown(doc)).toContain("B\n\ny\n\nz");
    removeContainers(fragment, [a!, b!]);
    expect(docToMarkdown(doc)).toBe("End");
  });
});

describe("closeTags", () => {
  it("closes what a cut left open, and drops what it left empty", () => {
    expect(closeTags(["A", "<tabs>", "<tab>", "One", "", "words", "</tab>", "<tab>"])).toBe("A\n<tabs>\n<tab>\nOne\n\nwords\n</tab>\n</tabs>");
    expect(closeTags(["<columns>", "<column>", "```ts", "<tabs>"])).toBe("<columns>\n<column>\n```ts\n<tabs>\n```\n</column>\n</columns>");
    expect(closeTags(['<bookmark url="https://a.b">x</bookmark>', '<embed url="https://a.b"/>', "a < b <div>"])).toBe('<bookmark url="https://a.b">x</bookmark>\n<embed url="https://a.b"/>\na < b <div>');
  });
});
