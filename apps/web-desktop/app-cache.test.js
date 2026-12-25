// Run with `node --test` (the package's test script).
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import {
  appCache,
  cachePath,
  classify,
  emptyState,
  extractRefs,
  isCacheable,
  originKey,
  promote,
  prunable,
  rollback,
  versionId,
} from "./app-cache.js";

const ORIGIN = "http://192.168.1.10:3000";
const tmpRoots = [];
const tmpRoot = () => {
  const d = mkdtempSync(join(tmpdir(), "kv-app-cache-"));
  tmpRoots.push(d);
  return d;
};
after(() => tmpRoots.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("classify", () => {
  it("sends server paths and other origins to the network", () => {
    for (const p of ["/api/pages", "/api", "/collab", "/collab/abc", "/mcp", "/oauth/token", "/.well-known/openid-configuration"])
      assert.equal(classify(`${ORIGIN}${p}`, ORIGIN), "passthrough", p);
    assert.equal(classify("https://example.com/assets/a.js", ORIGIN), "passthrough");
    assert.equal(classify("http://192.168.1.10:3001/", ORIGIN), "passthrough");
    assert.equal(classify("not a url", ORIGIN), "passthrough");
  });

  it("recognises hashed assets, root files and app routes", () => {
    assert.equal(classify(`${ORIGIN}/assets/index-B8daON6M.js`, ORIGIN), "asset");
    assert.equal(classify(`${ORIGIN}/favicon.svg`, ORIGIN), "static");
    assert.equal(classify(`${ORIGIN}/`, ORIGIN), "document");
    assert.equal(classify(`${ORIGIN}/p/123?x=1`, ORIGIN), "document");
    assert.equal(classify(`${ORIGIN}/apiary`, ORIGIN), "document");
  });
});

describe("cachePath", () => {
  it("only allows flat asset and root file names", () => {
    assert.equal(cachePath("/assets/a-1.js"), "assets/a-1.js");
    assert.equal(cachePath("/favicon.svg"), "favicon.svg");
    assert.equal(cachePath("/index.html"), "index.html");
    for (const bad of ["/assets/../x.js", "/../etc/passwd", "/assets/a/b.js", "/p/123", "/", "/assets/", "/..", "/a..js", "assets/a.js"])
      assert.equal(cachePath(bad), null, bad);
  });
});

describe("extractRefs", () => {
  it("finds what Vite's index.html links", () => {
    const html = `<link rel="icon" type="image/svg+xml" href="/favicon.svg" />
      <script type="module" crossorigin src="/assets/index-B8daON6M.js"></script>
      <link rel="stylesheet" crossorigin href="/assets/index-nNNIWir5.css">
      <a href="https://example.com/x.js">`;
    assert.deepEqual(extractRefs(html, "html").sort(), ["/assets/index-B8daON6M.js", "/assets/index-nNNIWir5.css", "/favicon.svg"]);
  });

  it("finds lazy chunks and fonts inside JS and CSS", () => {
    const js = `const m=["assets/module-RjUF93sV.js","assets/x-1.css"];import("./native-48B9X9Wg.js");fetch("/api/x.json")`;
    assert.deepEqual(extractRefs(js, "asset").sort(), [
      "/assets/module-RjUF93sV.js",
      "/assets/native-48B9X9Wg.js",
      "/assets/x-1.css",
    ]);
    const css = `@font-face{src:url(/assets/inter-100-BQDzDElq.woff2) format("woff2"),url(./inter-100-46Mq0mOp.woff)}`;
    assert.deepEqual(extractRefs(css, "asset").sort(), ["/assets/inter-100-46Mq0mOp.woff", "/assets/inter-100-BQDzDElq.woff2"]);
  });
});

describe("isCacheable", () => {
  const res = (status, headers = {}, url = `${ORIGIN}/`) => ({ status, url, headers: new Headers(headers) });
  it("accepts a plain same-origin 200", () => assert.ok(isCacheable(res(200), ORIGIN)));
  it("rejects errors, redirects, cookies, no-store and other origins", () => {
    assert.ok(!isCacheable(res(404), ORIGIN));
    assert.ok(!isCacheable(res(302, { location: "/login" }), ORIGIN));
    assert.ok(!isCacheable(res(200, { "set-cookie": "kv_session=abc" }), ORIGIN));
    assert.ok(!isCacheable(res(200, { "cache-control": "private, no-store" }), ORIGIN));
    assert.ok(!isCacheable(res(200, {}, "https://evil.example/"), ORIGIN));
  });
});

describe("version state", () => {
  it("promotes, keeps one previous version and rolls back", () => {
    let s = emptyState();
    s = promote(s, "a");
    assert.deepEqual(s, { current: "a", previous: null, bad: [] });
    s = promote(s, "b");
    assert.deepEqual(s, { current: "b", previous: "a", bad: [] });
    assert.deepEqual(promote(s, "b"), s); // idempotent
    s = rollback(s);
    assert.deepEqual(s, { current: "a", previous: null, bad: ["b"] });
    s = rollback(s);
    assert.deepEqual(s, { current: null, previous: null, bad: ["b", "a"] });
    assert.deepEqual(rollback(s), s);
    // A version that later runs fine from the server is no longer "bad".
    assert.deepEqual(promote(s, "b").bad, ["a"]);
  });

  it("prunes all but current and previous", () => {
    assert.deepEqual(prunable({ current: "b", previous: "a", bad: [] }, ["a", "b", "c", "d.tmp"]), ["c", "d.tmp"]);
  });

  it("keys origins safely", () => {
    assert.match(originKey("http://192.168.1.10:3000/some/path"), /^192\.168\.1\.10_3000-[0-9a-f]{8}$/);
    assert.notEqual(originKey("http://a.test"), originKey("https://a.test"));
    assert.equal(versionId("x").length, 16);
  });
});

// ── Store, against a fake server ─────────────────────────────────────────────

function fakeServer(build) {
  const log = [];
  /** @param {string} url */
  const fetchImpl = async (url, init) => {
    log.push({ url, init });
    const path = new URL(url).pathname;
    const f = build.files[path];
    if (!f) return new Response("Not found", { status: 404 });
    const headers = new Headers({ "content-type": f.type, ...(f.headers ?? {}) });
    const res = new Response(f.body, { status: f.status ?? 200, headers });
    Object.defineProperty(res, "url", { value: url });
    return res;
  };
  return { fetchImpl, log };
}

const html = (v) => `<!doctype html><link rel="icon" href="/favicon.svg">
<script type="module" src="/assets/index-${v}.js"></script><link rel="stylesheet" href="/assets/index-${v}.css">`;

function build(v, extra = {}) {
  return {
    files: {
      "/": { type: "text/html; charset=UTF-8", body: html(v) },
      "/favicon.svg": { type: "image/svg+xml", body: "<svg/>" },
      [`/assets/index-${v}.js`]: { type: "text/javascript", body: `import("./lazy-${v}.js");const d=["assets/gone-${v}.js"]` },
      [`/assets/lazy-${v}.js`]: { type: "text/javascript", body: `export default "${v}"` },
      [`/assets/index-${v}.css`]: { type: "text/css", body: `body{font:url(/assets/font-${v}.woff2)}` },
      [`/assets/font-${v}.woff2`]: { type: "font/woff2", body: "FONT" },
      ...extra,
    },
  };
}

describe("appCache", () => {
  it("has nothing usable before the first refresh", () => {
    const c = appCache(tmpRoot(), ORIGIN);
    assert.equal(c.usableVersion(), null);
    assert.equal(c.read("0000000000000000", "/", "document"), null);
  });

  it("downloads index.html and every reachable asset, without cookies", async () => {
    const c = appCache(tmpRoot(), ORIGIN);
    const server = fakeServer(build("v1"));
    const id = await c.refresh(server.fetchImpl);
    assert.equal(id, versionId(html("v1")));
    assert.equal(c.usableVersion(), id);
    assert.equal(c.read(id, "/p/anything", "document")?.body.toString(), html("v1"));
    assert.equal(c.read(id, "/p/anything", "document")?.type, "text/html; charset=UTF-8");
    assert.equal(c.read(id, "/assets/lazy-v1.js")?.body.toString(), `export default "v1"`);
    assert.equal(c.read(id, "/assets/font-v1.woff2")?.type, "font/woff2");
    assert.equal(c.read(id, "/favicon.svg", "static")?.body.toString(), "<svg/>");
    assert.equal(c.read(id, "/assets/gone-v1.js"), null); // 404 for a JS-only ref is skipped
    for (const { url, init } of server.log) {
      assert.ok(url.startsWith(ORIGIN) && !new URL(url).pathname.startsWith("/api"), url);
      assert.equal(init?.credentials, "omit");
      assert.equal(init?.redirect, "manual");
    }
    // Same build again: nothing new is downloaded.
    const before = server.log.length;
    assert.equal(await c.refresh(server.fetchImpl), id);
    assert.equal(server.log.length, before + 1);
  });

  it("keeps the previous version, rolls back to it, and prunes older ones", async () => {
    const c = appCache(tmpRoot(), ORIGIN);
    const v1 = await c.refresh(fakeServer(build("v1")).fetchImpl);
    const v2 = await c.refresh(fakeServer(build("v2")).fetchImpl);
    assert.deepEqual(c.readState(), { current: v2, previous: v1, bad: [] });
    // Hashed assets of either kept version are served whichever is current.
    assert.ok(c.read(v2, "/assets/index-v1.js"));

    const v3 = await c.refresh(fakeServer(build("v3")).fetchImpl);
    assert.deepEqual(readdirSync(join(c.dir, "versions")).sort(), [v2, v3].sort());

    assert.equal(c.rollback(), v2);
    assert.deepEqual(c.readState(), { current: v2, previous: null, bad: [v3] });
    assert.equal(c.read(v2, "/", "document")?.body.toString(), html("v2"));
    assert.equal(c.rollback(), null);
  });

  it("doesn't promote an incomplete download", async () => {
    const c = appCache(tmpRoot(), ORIGIN);
    const v1 = await c.refresh(fakeServer(build("v1")).fetchImpl);
    const broken = build("v2");
    delete broken.files["/assets/index-v2.css"];
    assert.equal(await c.refresh(fakeServer(broken).fetchImpl), v1);
    assert.deepEqual(c.readState(), { current: v1, previous: null, bad: [] });
    assert.deepEqual(readdirSync(join(c.dir, "versions")), [v1]);
  });

  it("never caches responses that set cookies or redirect", async () => {
    const c = appCache(tmpRoot(), ORIGIN);
    const withCookie = build("v1");
    withCookie.files["/"].headers = { "set-cookie": "kv_session=secret" };
    assert.equal(await c.refresh(fakeServer(withCookie).fetchImpl), null);
    const redirect = build("v1");
    redirect.files["/"] = { type: "text/html", body: "", status: 302, headers: { location: "/login" } };
    assert.equal(await c.refresh(fakeServer(redirect).fetchImpl), null);
    assert.equal(existsSync(join(c.dir, "versions")), false);
  });

  it("treats a damaged current version as failed", async () => {
    const c = appCache(tmpRoot(), ORIGIN);
    const v1 = await c.refresh(fakeServer(build("v1")).fetchImpl);
    const v2 = await c.refresh(fakeServer(build("v2")).fetchImpl);
    rmSync(join(c.dir, "versions", v2, "files", "assets", "index-v2.js"));
    assert.equal(c.usableVersion(), v1);
  });

  it("keeps each server origin separate", async () => {
    const root = tmpRoot();
    await appCache(root, ORIGIN).refresh(fakeServer(build("v1")).fetchImpl);
    assert.equal(appCache(root, "http://other.test").usableVersion(), null);
  });
});
