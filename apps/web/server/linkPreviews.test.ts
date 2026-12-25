import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createUser } from "./auth.ts";
import { db } from "./db.ts";
import { allowsFrame, knownPreview, linkTitle, linksInDoc, onLinkNamed, preview, previewPicture, readHead, readLinksIn, setPreviewFetch } from "./linkPreviews.ts";
import { appendMarkdown } from "./markdown.ts";
import { FRAGMENT, createPage, docName, docToMarkdown, storeDoc } from "./pages.ts";
import { refreshLinkText } from "./synced.ts";
import type { PublicResponse } from "./publicFetch.ts";

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const site = Math.random().toString(36).slice(2);

/** A small web: what each address answers, and what was asked for. */
function web(pages: Record<string, { body?: string | Uint8Array; type?: string; status?: number; to?: string; headers?: Record<string, string> }>, addresses: Record<string, string> = {}) {
  const asked: string[] = [];
  setPreviewFetch({
    lookup: async (host) => [{ address: addresses[host] ?? "1.1.1.1" }],
    fetch: async (url): Promise<PublicResponse> => {
      asked.push(url.href);
      const p = pages[url.href];
      if (!p) return { status: 404, location: null, body: new Uint8Array([1]) };
      const body = typeof p.body === "string" ? new TextEncoder().encode(p.body) : (p.body ?? new Uint8Array());
      return { status: p.to ? 302 : (p.status ?? 200), location: p.to ?? null, body, headers: { "content-type": p.type ?? "text/html; charset=utf-8", ...p.headers } };
    },
  });
  return asked;
}
afterEach(() => setPreviewFetch({ lookup: async () => [] }));

describe("a page's head", () => {
  it("reads titles, tags and links, whatever they're quoted with", () => {
    const head = readHead(`<!doctype html><html><head><!-- <title>no</title> --><script>var a = "<title>no</title>";</script>
      <title>A &amp; B</title><meta property="og:title" content="Is 3 > 2?"><meta name='description' content='It&#39;s "so"'>
      <meta content=plain name=application-name><link rel=icon href=/i.png></head><body><title>no</title><meta name="late" content="no">`);
    expect(head.title).toBe("A &amp; B");
    expect(head.meta).toEqual({ "og:title": "Is 3 > 2?", description: `It&#39;s "so"`, "application-name": "plain" });
    expect(head.links).toEqual([{ rel: "icon", href: "/i.png" }]);
  });

  it("doesn't slow down on a page made to be slow", () => {
    const start = Date.now();
    for (const piece of ["<script", "<!--", "<meta content=", "<title>", "<", "<link a='"]) readHead(piece.repeat(1_000_000 / piece.length));
    expect(Date.now() - start).toBeLessThan(1500);
  });
});

describe("link previews", () => {
  it("reads a page once, with its picture and its icon", async () => {
    const at = `https://${site}.test/post`;
    const asked = web({
      [at]: { body: `<title>Fallback</title><meta property="og:title" content="Trains &amp; tea"><meta property="og:description" content="A trip."><meta property="og:site_name" content="Ana’s blog"><meta property="og:image" content="/cover.png"><link rel="icon" sizes="32x32" href="icon.svg">` },
      [`https://${site}.test/cover.png`]: { body: PNG, type: "image/png" },
      [`https://${site}.test/icon.svg`]: { body: "<svg xmlns='http://www.w3.org/2000/svg'/>", type: "image/svg+xml" },
    });
    const [one, two] = await Promise.all([preview(at), preview(at)]);
    expect(one).toEqual({ id: one.id, title: "Trains & tea", description: "A trip.", site: "Ana’s blog", image: true, icon: true, embed: true });
    expect(two).toEqual(one);
    expect(await preview(at)).toEqual(one);
    expect(asked.filter((u) => u === at)).toHaveLength(1);
    expect(previewPicture(one.id, "image")).toEqual({ mime: "image/png", data: PNG });
    expect(previewPicture(one.id, "icon")?.mime).toBe("image/svg+xml");
    expect(previewPicture("nope", "icon")).toBeNull();
    expect(linkTitle(at)).toBe("Trains & tea");
  });

  it("asks nothing of an address on this network, also after a redirect or by a tag on the page", async () => {
    const at = `https://${site}.test/a`;
    const asked = web(
      {
        [at]: { to: "http://nas.example/secret" },
        "http://nas.example/secret": { body: "<title>Secret</title>" },
        [`https://${site}.test/b`]: { body: `<title>B</title><meta property="og:image" content="http://192.168.0.1/cam.png">` },
        "http://192.168.0.1/cam.png": { body: PNG, type: "image/png" },
        "http://100.100.1.1/": { body: "<title>Tailnet</title>" },
      },
      { "nas.example": "192.168.0.9" },
    );
    expect((await preview(at)).title).toBe("");
    expect((await preview("http://100.100.1.1/")).title).toBe("");
    expect((await preview("http://localhost:3000/")).title).toBe("");
    expect(await preview(`https://${site}.test/b`)).toMatchObject({ title: "B", image: false });
    expect(asked.filter((u) => !u.startsWith(`https://${site}.test/`))).toEqual([]);
  });

  it("goes by its address when it can't be read, and is tried again later", async () => {
    const at = `https://${site}.test/down`;
    const asked = web({});
    expect(await preview(at)).toMatchObject({ title: "", image: false, embed: false });
    await preview(at);
    expect(asked.filter((u) => u === at)).toHaveLength(1);
    expect(linkTitle(at)).toBe(`${site}.test/down`);
    db.prepare("UPDATE link_previews SET fetched_at = 0 WHERE url = ?").run(at);
    expect(knownPreview(at)).toBeNull();
    web({ [at]: { body: "<title>Back</title>" } });
    expect((await preview(at)).title).toBe("Back");
  });

  it("doesn't take a sign-in page for what's behind it", async () => {
    const at = `https://${site}.test/doc/1`;
    web({ [at]: { to: `https://accounts.${site}.test/signin?next=1` }, [`https://accounts.${site}.test/signin?next=1`]: { body: "<title>Sign in</title>" } });
    expect((await preview(at)).title).toBe("");
  });

  it("asks YouTube for a video's name and whose it is", async () => {
    const at = `https://www.youtube.com/watch?v=${site.slice(0, 11).padEnd(11, "x")}`;
    web({ [`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(at)}`]: { type: "application/json", body: JSON.stringify({ title: "Me at the zoo", author_name: "jawed" }) } });
    expect(await preview(at)).toMatchObject({ title: "Me at the zoo", site: "jawed", embed: false });
  });

  it("knows which sites can go in a frame", () => {
    const url = new URL("https://a.test");
    expect(allowsFrame(url)).toBe(true);
    expect(allowsFrame(url, { "x-frame-options": "SAMEORIGIN" })).toBe(false);
    expect(allowsFrame(url, { "content-security-policy": "default-src *; frame-ancestors 'self' https://b.test" })).toBe(false);
    expect(allowsFrame(url, { "content-security-policy": "frame-ancestors *", "x-frame-options": "DENY" })).toBe(true);
    expect(allowsFrame(new URL("http://a.test"))).toBe(false);
  });

  it("finds them on a page, and reads the ones an agent writes", async () => {
    const at = (p: string) => `https://${site}.test/w/${p}`;
    const asked = web({ [at("1")]: { body: "<title>One</title>" } });
    const markdown = `<bookmark url="${at("1")}">Read this</bookmark>\n\nSee @[x](${at("2")})\n\n<embed source="${at("3")}"/>\n\n[plain](${at("4")})`;
    readLinksIn(markdown);
    await Promise.all([at("1"), at("2"), at("3")].map(preview));
    expect(asked.filter((u) => u.includes("/w/")).sort()).toEqual([at("1"), at("2"), at("3")]);

    const doc = new Y.Doc();
    appendMarkdown(doc.getXmlFragment(FRAGMENT), markdown);
    expect(linksInDoc(Y.encodeStateAsUpdate(doc))).toEqual([at("1"), at("2"), at("3")]);
    expect(linksInDoc(Y.encodeStateAsUpdate(new Y.Doc()))).toEqual([]);
    const owner = createUser({ email: `lp${site}@t.local`, name: "Owner", password: "password1", role: "owner" });
    const page = createPage({ userId: owner.id, title: "Links" });
    expect(docToMarkdown(doc, page.id)).toBe(
      `<bookmark url="${at("1")}" title="One">Read this</bookmark>\n\nSee @[${site}.test/w/2](${at("2")})\n\n<embed url="${at("3")}" title="${site}.test/w/3"></embed>\n\n[plain](${at("4")})`,
    );
  });

  it("gives a page the title of its links once it's known", async () => {
    const url = `https://${site}.test/wiki/Kestra_(app)`;
    const owner = createUser({ email: `ln${site}@t.local`, name: "Owner", password: "password1", role: "owner" });
    const page = createPage({ userId: owner.id, title: "Links" });
    const doc = new Y.Doc();
    appendMarkdown(doc.getXmlFragment(FRAGMENT), `See @[x](${url})`);
    storeDoc(docName(page.id), Y.encodeStateAsUpdate(doc), doc);
    const text = () => (db.prepare("SELECT text FROM pages WHERE id = ?").get(page.id) as { text: string }).text;
    expect(text()).toContain(`${site}.test/wiki`);
    web({ [url]: { body: "<title>Kestra, the app</title>" } });
    onLinkNamed(refreshLinkText);
    await preview(url);
    expect(text()).toBe(`See @[Kestra, the app](${url})`);
  });
});
