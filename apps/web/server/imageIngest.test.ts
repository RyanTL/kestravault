import http from "node:http";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createUser } from "./auth.ts";
import { MAX_FILE_BYTES, readFile, saveFile } from "./files.ts";
import { ingestMarkdownImages } from "./imageIngest.ts";
import { createPage } from "./pages.ts";
import { fetchPinned, isBlockedAddress, type PublicResponse } from "./publicFetch.ts";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const owner = createUser({ email: `img${stamp}@t.local`, name: "Owner", password: "password1", role: "owner" });
const PNG = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"),
);

function ok(body: Uint8Array, status = 200): PublicResponse {
  return { status, location: null, body };
}

describe("isBlockedAddress", () => {
  it("rejects loopback, private, link-local and mapped addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.0.5", "169.254.169.254", "0.0.0.0", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:7f00:1", "::ffff:127.0.0.1"])
      expect(isBlockedAddress(ip), ip).toBe(true);
    expect(isBlockedAddress("1.1.1.1")).toBe(false);
    expect(isBlockedAddress("8.8.8.8")).toBe(false);
    expect(isBlockedAddress("2001:4860:4860::8888")).toBe(false);
  });
});

describe("ingestMarkdownImages", () => {
  it("stores an http image, once, and reads the same bytes back", async () => {
    const page = createPage({ userId: owner.id, title: "Remote" });
    const fetched: string[] = [];
    const fetch = async (url: URL, address: string): Promise<PublicResponse> => {
      fetched.push(`${address} ${url.href}`);
      return ok(PNG);
    };
    const md = await ingestMarkdownImages(
      "![Board](https://cdn.example/board.png)\n![Again](https://cdn.example/board.png)",
      page.id,
      owner.id,
      { lookup: async () => [{ address: "1.1.1.1" }], fetch },
    );
    expect(fetched).toEqual(["1.1.1.1 https://cdn.example/board.png"]);
    const ids = [...md.matchAll(/\/api\/files\/([0-9a-f-]{36})/g)].map((m) => m[1]);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
    expect(md).toBe(`![Board](/api/files/${ids[0]})\n![Again](/api/files/${ids[0]})`);
    const file = readFile(ids[0]!, owner.id);
    expect(file?.mime).toBe("image/png");
    expect(file?.data).toEqual(PNG);
  });

  it("follows a redirect only when the next address is public", async () => {
    const page = createPage({ userId: owner.id, title: "Redirect" });
    const fetched: string[] = [];
    const fetch = async (url: URL): Promise<PublicResponse> => {
      fetched.push(url.hostname);
      if (url.hostname === "cdn.example") return { status: 302, location: "http://127.0.0.1/x.png", body: new Uint8Array() };
      return ok(PNG);
    };
    const blocked = await ingestMarkdownImages("![x](https://cdn.example/a.png)", page.id, owner.id, {
      lookup: async () => [{ address: "1.1.1.1" }],
      fetch,
    });
    expect(blocked).toBe("Image not loaded: x (https://cdn.example/a.png)");
    expect(fetched).toEqual(["cdn.example"]);

    fetched.length = 0;
    const fetchOk = async (url: URL): Promise<PublicResponse> => {
      fetched.push(url.hostname);
      if (url.hostname === "cdn.example") return { status: 302, location: "https://images.example/a.png", body: new Uint8Array() };
      return ok(PNG);
    };
    const stored = await ingestMarkdownImages("![x](https://cdn.example/a.png)", page.id, owner.id, {
      lookup: async () => [{ address: "8.8.8.8" }],
      fetch: fetchOk,
    });
    expect(stored).toMatch(/^!\[x\]\(\/api\/files\//);
    expect(fetched).toEqual(["cdn.example", "images.example"]);
  });

  it("does not fetch a private, local or credentialed address, and still keeps the other lines", async () => {
    const page = createPage({ userId: owner.id, title: "Blocked" });
    let fetches = 0;
    let lookups = 0;
    const deps = {
      lookup: async () => {
        lookups += 1;
        return [{ address: "10.0.0.1" }];
      },
      fetch: async (): Promise<PublicResponse> => {
        fetches += 1;
        return ok(PNG);
      },
    };
    const lines = [
      "Keep",
      "![loop](http://127.0.0.1/a.png)",
      "![decimal](http://2130706433/a.png)",
      "![meta](http://169.254.169.254/latest/meta-data)",
      "![lan](http://192.168.1.5/a.png)",
      "![v6](http://[::1]/a.png)",
      "![mapped](http://[::ffff:7f00:1]/a.png)",
      "![creds](https://user:pass@1.1.1.1/a.png)",
      "![name](http://localhost/a.png)",
      "![split](https://cdn.example/a.png)",
      "![script](file:///etc/passwd)",
      "![rel](images/shot.png)",
      "Still",
    ];
    const md = await ingestMarkdownImages(lines.join("\n"), page.id, owner.id, deps);
    expect(fetches).toBe(0);
    expect(lookups).toBe(1); // only the hostname; literals and blocked names never resolve
    expect(md.split("\n")).toEqual([
      "Keep",
      "Image not loaded: loop (http://127.0.0.1/a.png)",
      "Image not loaded: decimal (http://2130706433/a.png)",
      "Image not loaded: meta (http://169.254.169.254/latest/meta-data)",
      "Image not loaded: lan (http://192.168.1.5/a.png)",
      "Image not loaded: v6 (http://[::1]/a.png)",
      "Image not loaded: mapped (http://[::ffff:7f00:1]/a.png)",
      "Image not loaded: creds (https://user:pass@1.1.1.1/a.png)",
      "Image not loaded: name (http://localhost/a.png)",
      "Image not loaded: split (https://cdn.example/a.png)",
      "Image not loaded: script (file:///etc/passwd)",
      "![rel](images/shot.png)",
      "Still",
    ]);
  });

  it("turns a failed or non-image response into a placeholder", async () => {
    const page = createPage({ userId: owner.id, title: "Fail" });
    const md = await ingestMarkdownImages(
      ["![missing](https://cdn.example/no.png)", "![page](https://cdn.example/index.html)", "![big](https://cdn.example/big.png)", "After"].join("\n"),
      page.id,
      owner.id,
      {
        lookup: async () => [{ address: "1.1.1.1" }],
        fetch: async (url) => {
          if (url.pathname.endsWith("no.png")) return ok(new Uint8Array(), 404);
          if (url.pathname.endsWith("index.html")) return ok(new TextEncoder().encode("<html>nope</html>"));
          return ok(new Uint8Array(MAX_FILE_BYTES + 1));
        },
      },
    );
    expect(md).toBe(
      [
        "Image not loaded: missing (https://cdn.example/no.png)",
        "Image not loaded: page (https://cdn.example/index.html)",
        "Image not loaded: big (https://cdn.example/big.png)",
        "After",
      ].join("\n"),
    );
  });

  it("stores a data image and leaves a code fence untouched", async () => {
    const page = createPage({ userId: owner.id, title: "Data" });
    const fence = "```\n![x](https://cdn.example/a.png)\n```";
    const md = await ingestMarkdownImages(`${fence}\n![dot](data:image/png;base64,${Buffer.from(PNG).toString("base64")})`, page.id, owner.id, {
      fetch: async () => {
        throw new Error("a code fence must not be fetched");
      },
    });
    expect(md.startsWith(fence)).toBe(true);
    expect(md).toMatch(/!\[dot\]\(\/api\/files\/[0-9a-f-]{36}\)$/);
    expect(md).not.toContain("data:image");
  });

  it("keeps a file already on the page and copies one from another page the caller can open", async () => {
    const source = createPage({ userId: owner.id, title: "Source", private: true });
    const file = saveFile({ id: randomUUID(), pageId: source.id, userId: owner.id, name: "flow.png", data: PNG });
    const same = await ingestMarkdownImages(`![here](${file.url})`, source.id, owner.id);
    expect(same).toBe(`![here](${file.url})`);

    const dest = createPage({ userId: owner.id, title: "Dest" });
    const copied = await ingestMarkdownImages(`![there](https://kv.test${file.url})`, dest.id, owner.id);
    const id = /\/api\/files\/([0-9a-f-]{36})/.exec(copied)?.[1];
    expect(id).toBeTruthy();
    expect(id).not.toBe(file.id);
    expect(readFile(id!, owner.id)?.pageId).toBe(dest.id);
    expect(readFile(id!, owner.id)?.data).toEqual(PNG);

    const stranger = createUser({ email: `str${stamp}@t.local`, name: "Stranger", password: "password1", role: "member" });
    const other = createPage({ userId: stranger.id, title: "Other" });
    const refused = await ingestMarkdownImages(`![nope](${file.url})`, other.id, stranger.id);
    expect(refused).toBe(`Image not loaded: nope (${file.url})`);
    expect(readFile(file.id, stranger.id)).toBeNull();
  });
});

describe("fetchPinned", () => {
  it("downloads from the address it was given, not from the name in the url", async () => {
    const server = http.createServer((_req, res) => {
      res.statusCode = 200;
      res.end(Buffer.from(PNG));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;
    try {
      const res = await fetchPinned(new URL(`http://cdn.example:${port}/a.png`), "127.0.0.1");
      expect(res.status).toBe(200);
      expect(res.body).toEqual(PNG);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
