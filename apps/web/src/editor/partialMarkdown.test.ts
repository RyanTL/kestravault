import { describe, expect, it } from "vitest";
import { closeInline, closePartialMarkdown as close } from "./partialMarkdown";

describe("closePartialMarkdown", () => {
  it("leaves complete Markdown alone", () => {
    const md = "# Title\n\nSome **bold**, *italic*, `code` and [a link](https://x.y).\n\n- one\n- two";
    expect(close(md)).toBe(md);
  });

  it("handles empty and whitespace-only input", () => {
    expect(close("")).toBe("");
    expect(close("  \n\n ")).toBe("");
  });

  it("trims trailing whitespace", () => {
    expect(close("Hello world  \n\n")).toBe("Hello world");
  });

  describe("code fences", () => {
    it("closes an unclosed backtick fence", () => {
      expect(close("Intro\n\n```ts\nconst a = 1;")).toBe("Intro\n\n```ts\nconst a = 1;\n```");
    });

    it("closes a fence that was just opened", () => {
      expect(close("```python")).toBe("```python\n```");
    });

    it("closes a tilde fence with the same fence", () => {
      expect(close("~~~\ncode")).toBe("~~~\ncode\n~~~");
    });

    it("uses the opening fence length", () => {
      expect(close("````md\n```\ninner")).toBe("````md\n```\ninner\n````");
    });

    it("does not touch inline marks inside an open fence", () => {
      expect(close("```\nlet x = a ** b * c; `y")).toBe("```\nlet x = a ** b * c; `y\n```");
    });

    it("keeps closed fences closed", () => {
      const md = "```js\nx()\n```\n\nAfter **bold";
      expect(close(md)).toBe("```js\nx()\n```\n\nAfter **bold**");
    });

    it("needs a matching fence to close", () => {
      // A ~~~ line inside a ``` block is content, not a closing fence.
      expect(close("```\n~~~\nmore")).toBe("```\n~~~\nmore\n```");
    });
  });

  describe("dangling block markers", () => {
    it.each([
      ["- ", ""],
      ["Para\n\n- ", "Para"],
      ["- one\n- ", "- one"],
      ["- one\n-", "- one"],
      ["* one\n* ", "* one"],
      ["+ ", ""],
      ["1. first\n2.", "1. first"],
      ["1. first\n2) ", "1. first"],
      ["- [ ] task\n- [ ] ", "- [ ] task"],
      ["- [x] done\n- [", "- [x] done"],
      ["Quote\n\n> ", "Quote"],
      ["Text\n\n## ", "Text"],
      ["Text\n\n#", "Text"],
      ["Para\n--", "Para"],
      ["Para\n=", "Para"],
      ["Para\n\n**", "Para"],
      ["Para\n\n|", "Para"],
      ["  - one\n  - ", "  - one"],
    ])("drops the empty marker in %j", (input, expected) => {
      expect(close(input)).toBe(expected);
    });

    it("keeps markers that have text", () => {
      expect(close("- a")).toBe("- a");
      expect(close("1. a")).toBe("1. a");
      expect(close("## Heading")).toBe("## Heading");
      expect(close("> quote")).toBe("> quote");
      expect(close("- [ ] todo")).toBe("- [ ] todo");
    });

    it("keeps a complete horizontal rule", () => {
      expect(close("Para\n\n---")).toBe("Para\n\n---");
    });
  });

  describe("inline marks on the last line", () => {
    it.each([
      ["Some **bold", "Some **bold**"],
      ["Some *italic", "Some *italic*"],
      ["Some _italic", "Some _italic_"],
      ["Some __bold", "Some __bold__"],
      ["Some ~~struck", "Some ~~struck~~"],
      ["Some `code", "Some `code`"],
      ["Some ``co`de", "Some ``co`de``"],
      ["***both", "***both***"],
      ["**bold *both", "**bold *both***"],
      ["*it **both", "*it **both***"],
      ["**bold** and *it", "**bold** and *it*"],
      ["~~gone **bold", "~~gone **bold**~~"],
    ])("closes %j", (input, expected) => {
      expect(close(input)).toBe(expected);
    });

    it("removes a mark that has nothing after it yet", () => {
      expect(close("word **")).toBe("word");
      expect(close("word *")).toBe("word");
      expect(close("word `")).toBe("word");
      expect(close("**bold *")).toBe("**bold**");
      expect(close("word ~~")).toBe("word");
    });

    it("moves the closer before trailing whitespace", () => {
      expect(close("**bold text ")).toBe("**bold text**");
    });

    it("applies list, quote and heading prefixes correctly", () => {
      expect(close("- **item")).toBe("- **item**");
      expect(close("* item *em")).toBe("* item *em*");
      expect(close("> *quoted")).toBe("> *quoted*");
      expect(close("## A `heading")).toBe("## A `heading`");
      expect(close("- [ ] **task")).toBe("- [ ] **task**");
      expect(close("1. ~~old")).toBe("1. ~~old~~");
    });

    it("ignores intraword underscores", () => {
      expect(close("call snake_case_name")).toBe("call snake_case_name");
      expect(close("call snake_case")).toBe("call snake_case");
    });

    it("ignores a lone star surrounded by spaces", () => {
      expect(close("2 * 3 = 6")).toBe("2 * 3 = 6");
    });

    it("ignores single tildes", () => {
      expect(close("about ~5 minutes")).toBe("about ~5 minutes");
    });

    it("ignores marks inside code spans", () => {
      expect(close("Run `a ** b` now")).toBe("Run `a ** b` now");
      expect(close("Use `**kwargs")).toBe("Use `**kwargs`");
    });

    it("ignores escaped marks", () => {
      expect(close("a \\*literal")).toBe("a \\*literal");
      expect(close("price \\_x")).toBe("price \\_x");
    });

    it("drops a trailing lone backslash", () => {
      expect(close("path\\")).toBe("path");
    });

    it("only repairs the last line", () => {
      expect(close("A *line\nB **bold")).toBe("A *line\nB **bold**");
    });

    it("still closes marks opened before an unclosed code span", () => {
      expect(close("**bold `code")).toBe("**bold `code`**");
    });
  });

  describe("links and images", () => {
    it("closes a half-typed link URL", () => {
      expect(close("See [the docs](https://exa")).toBe("See [the docs](https://exa)");
    });

    it("closes a link whose URL has just started", () => {
      expect(close("See [the docs](")).toBe("See [the docs]()");
    });

    it("does not treat marks in the URL as emphasis", () => {
      expect(close("[x](https://a.b/some_path*")).toBe("[x](https://a.b/some_path*)");
    });

    it("closes emphasis around a link", () => {
      expect(close("**see [x](https://a")).toBe("**see [x](https://a)**");
    });

    it("leaves complete links alone", () => {
      expect(close("[a](b) and [c](d)")).toBe("[a](b) and [c](d)");
    });

    it("leaves unfinished link text as is", () => {
      expect(close("See [the do")).toBe("See [the do");
    });

    it("drops an image that is still being written", () => {
      expect(close("Look ![a cat](https://img.example/c")).toBe("Look");
      expect(close("Look ![a ca")).toBe("Look");
    });

    it("keeps complete images", () => {
      expect(close("![cat](https://x/c.png) nice")).toBe("![cat](https://x/c.png) nice");
    });
  });

  describe("tables", () => {
    it("adds the separator under a lone header row", () => {
      expect(close("| Name | Age |")).toBe("| Name | Age |\n| --- | --- |");
    });

    it("counts columns of a header row still being typed", () => {
      expect(close("| Name | Age | Ci")).toBe("| Name | Age | Ci\n| --- | --- | --- |");
    });

    it("waits for a header row with no cells", () => {
      expect(close("Intro\n\n| ")).toBe("Intro");
    });

    it("completes a separator row in progress", () => {
      expect(close("| A | B | C |\n| --- | -")).toBe("| A | B | C |\n| --- | --- | --- |");
      expect(close("| A | B |\n|")).toBe("| A | B |\n| --- | --- |");
      expect(close("| A | B |\n| :-")).toBe("| A | B |\n| --- | --- |");
    });

    it("keeps a complete separator row, alignment included", () => {
      const md = "| A | B |\n| :-- | --: |";
      expect(close(md)).toBe(md);
    });

    it("leaves body rows to the table parser", () => {
      const md = "| A | B |\n| --- | --- |\n| 1 | 2";
      expect(close(md)).toBe(md);
    });

    it("closes inline marks per cell", () => {
      expect(close("| A | B |\n| --- | --- |\n| **x | `y")).toBe("| A | B |\n| --- | --- |\n| **x** | `y`");
    });

    it("closes marks in a header row before adding the separator", () => {
      expect(close("| *Name | Age")).toBe("| *Name* | Age\n| --- | --- |");
    });

    it("finds a table right after a paragraph line", () => {
      expect(close("Here it is:\n| A | B |")).toBe("Here it is:\n| A | B |\n| --- | --- |");
    });

    it("keeps escaped pipes inside a cell", () => {
      expect(close("| a \\| b | c |")).toBe("| a \\| b | c |\n| --- | --- |");
    });
  });

  it("is stable on its own output", () => {
    const samples = [
      "Some **bold",
      "```ts\nx",
      "| A | B",
      "- one\n- ",
      "See [x](http",
      "**a *b",
      "| A | B |\n| --- | -",
    ];
    for (const s of samples) expect(close(close(s))).toBe(close(s));
  });

  it("produces a sensible result at every prefix of a real answer", () => {
    const answer = [
      "## Plan",
      "",
      "Here is **the plan** with *emphasis*, `code` and [a link](https://example.com).",
      "",
      "- [ ] First ~~task~~",
      "- [x] Second",
      "",
      "| Step | Owner |",
      "| --- | --- |",
      "| Draft | _Ana_ |",
      "",
      "```ts",
      "const total = a ** b;",
      "```",
    ].join("\n");
    for (let n = 0; n <= answer.length; n++) {
      const out = close(answer.slice(0, n));
      // Every fence is closed.
      const fences = out.split("\n").filter((l) => /^```/.test(l)).length;
      expect(fences % 2, `prefix ${n}: ${JSON.stringify(out)}`).toBe(0);
      // Never a doubled-up empty mark.
      expect(out).not.toMatch(/\*\*\*\*|~~~~/);
      const lastLine = out.split("\n").pop()!;
      // No empty code span left at the end of the line being written.
      if (!lastLine.startsWith("```")) expect(lastLine).not.toMatch(/(^|[^`])``$/);
    }
    expect(close(answer)).toBe(answer);
  });
});

describe("closeInline", () => {
  it("returns plain text unchanged", () => {
    expect(closeInline("plain text")).toBe("plain text");
  });

  it("closes nested marks innermost first", () => {
    expect(closeInline("~~a **b *c")).toBe("~~a **b *c***~~");
  });
});
