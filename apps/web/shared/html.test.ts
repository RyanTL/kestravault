import { describe, expect, it } from "vitest";
import { declaredIn, frameDocument, htmlFrom, htmlTitle, readSites, siteOf, usesLook } from "./html.ts";
import { hasContainers, htmlMarkdown, mapHtml, parsePage, withoutHtml, withoutTags } from "./markdown.ts";

const LOOK = { dark: true, colors: { bg: "#191919" } };
const CODE = '<!doctype html>\n<title>Tip &amp; split</title>\n<p>\n\n\t<b>"Hi"</b> &amp; bye\n<script>if (1 < 2) document.title = `</p>`;</script>';

describe("an HTML block's Markdown", () => {
  it("comes back as it was written", () => {
    const written = htmlMarkdown({ code: CODE, name: 'My "tool"', caption: "Try it", network: "cdn.jsdelivr.net", width: 400, height: 320 });
    expect(hasContainers(written)).toBe(true);
    const [block, ...rest] = parsePage(`Before\n\n${written}\n\nAfter`).slice(1);
    expect(rest).toHaveLength(1);
    expect(block).toEqual({ type: "html", props: { code: CODE, name: 'My "tool"', caption: "Try it", network: "cdn.jsdelivr.net", reads: "", edits: "", width: 400, height: 320 }, children: [] });
  });

  it("holds code with fences, tags and indents in it, also inside a list and a toggle", () => {
    const code = "<!doctype html>\n<pre>\n```js\n  x\n```\n</pre>\n\t<!-- </html-block> <toggle> -->\n    <i>four</i>";
    const written = htmlMarkdown({ code });
    expect(written).toContain("````html");
    const nested = `- item\n${written.replace(/^(?=.)/gm, "  ")}`;
    expect(parsePage(nested)[0]!.children[0]!.props!.code).toBe(code);
    expect(parsePage(`<toggle>\nMore\n\n${written}\n</toggle>`)[0]!.children[0]!.props!.code).toBe(code);
  });

  it("reads what agents write: no fence, a name from the title", () => {
    expect(parsePage("<html-block>\n<title>Timer</title>\n<p>0:00</p>\n</html-block>")[0]!.props).toMatchObject({ name: "Timer", code: "<title>Timer</title>\n<p>0:00</p>" });
  });

  it("keeps the databases it uses, by id or as they're called, and those taken from it", () => {
    const id = "0cbbfb5d-4b91-4b40-a995-336b8794c47a";
    const read = (md: string) => parsePage(md)[0]!.props!;
    expect(read(`<html-block reads="Tasks, old (${id})" edits="Projects, ${id}">\n<p>\n</html-block>`)).toMatchObject({ reads: `Tasks, ${id}`, edits: `Projects, ${id}` });
    const code = '<title>T</title><meta name="kestra:reads" content="Tasks"><meta content=\'cdn.example.com\' name=kestra:network>';
    expect(read(`<html-block>\n${code}\n</html-block>`)).toMatchObject({ reads: "Tasks", network: "cdn.example.com" });
    expect(read(htmlMarkdown({ code, reads: "", network: "" }))).toMatchObject({ reads: "", network: "" });
  });

  it("is only its name where people read a line, and leaves its code out for an AI's context", () => {
    const written = htmlMarkdown({ code: CODE + "x".repeat(500), name: "Tip", caption: "Try it" });
    expect(withoutTags(`One\n\n${written}\n\nTwo`)).toBe("One\n\nTip\nTry it\n\nTwo");
    expect(withoutHtml(`One\n\n${written}\n\nTwo`)).not.toContain("xxx");
    expect(mapHtml(written, htmlMarkdown)).toBe(written);
  });
});

describe("what an HTML block may do", () => {
  it("reads sites, and nothing that isn't one", () => {
    expect(readSites("https://CDN.jsdelivr.net/npm/x, unpkg.com unpkg.com * 'self' localhost 127.0.0.1 a;b.com https:")).toEqual(["cdn.jsdelivr.net", "unpkg.com"]);
    expect(siteOf("evil.com; script-src *")).toBeNull();
    expect(siteOf("192.168.1.2")).toBeNull();
  });

  it("runs under a policy without the network, in two sandboxes", () => {
    const page = frameDocument(CODE, { sites: [], look: LOOK });
    const policy = /content="([^"]*)"/.exec(page)![1]!;
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-src 'none'");
    expect(policy).not.toMatch(/https?:|'self'|\*/);
    expect(page).toContain('sandbox="allow-scripts allow-forms"');
    expect(page).not.toMatch(/allow-same-origin|allow-popups|allow-top/);
    // Its quotes don't end the attribute it's in.
    expect(page.match(/<iframe/g)).toHaveLength(1);
    expect(page.endsWith('"></iframe>')).toBe(true);
    expect(/srcdoc="([^"]*)"><\/iframe>$/.exec(page)![1]!.replace(/&quot;/g, '"').replace(/&amp;/g, "&").endsWith(CODE)).toBe(true);
  });

  it("allows only the sites named, and Google's font files with its fonts", () => {
    expect(frameDocument(CODE, { sites: ["fonts.googleapis.com"], look: LOOK })).toContain("font-src data: https://fonts.googleapis.com https://fonts.gstatic.com");
  });

  it("can't be broken out of by what it kept", () => {
    const page = frameDocument("<p>", { sites: [], look: LOOK, kept: { a: "</script><script>alert(1)</script>" } });
    expect(page.match(/<\/script>/g)).toHaveLength(1);
  });
});

describe("what an AI answers", () => {
  it("is taken out of a fence and of what's said around it", () => {
    expect(htmlFrom("Here you go:\n```html\n<!doctype html>\n<p>Hi</p>\n</html>\n```\nEnjoy!")).toBe("<!doctype html>\n<p>Hi</p>\n</html>");
    expect(htmlFrom("Sure!\n<!doctype html><p>Hi</p></html> Done.")).toBe("<!doctype html><p>Hi</p></html>");
    expect(htmlFrom("<!doctype html><script>const s = '```';</script></html>")).toBe("<!doctype html><script>const s = '```';</script></html>");
    expect(htmlTitle(CODE)).toBe("Tip & split");
    expect(usesLook("a{color:var(--kestra-text)}")).toBe(true);
  });
});

describe("a script that opens a database without saying so", () => {
  it("reads it, unless the page says what it uses", () => {
    const opens = `<script>const t = kestra.database("Team tasks"); kestra.database('Notes').rows(); kestra.database(name)</script>`;
    expect(declaredIn(opens)).toEqual({ network: [], reads: ["Team tasks", "Notes"], edits: [] });
    expect(declaredIn(`<meta name="kestra:edits" content="Team tasks">${opens}`)).toEqual({ network: [], reads: [], edits: ["Team tasks"] });
  });
});
