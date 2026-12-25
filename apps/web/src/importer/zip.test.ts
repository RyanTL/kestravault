import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { readZip } from "./zip";

/** A minimal zip writer for tests: stored or deflated entries, central directory, end record. */
function makeZip(entries: { name: string; data: Uint8Array; deflate?: boolean }[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = new TextEncoder().encode(e.name);
    const body = e.deflate ? new Uint8Array(deflateRawSync(e.data)) : e.data;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(8, e.deflate ? 8 : 0, true);
    local.setUint32(18, body.length, true);
    local.setUint32(22, e.data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, body);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(10, e.deflate ? 8 : 0, true);
    cd.setUint32(20, body.length, true);
    cd.setUint32(24, e.data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + body.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  const all = [...chunks, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of all) out.set(c, (at += c.length) - c.length);
  return out;
}

const text = (s: string) => new TextEncoder().encode(s);

describe("readZip", () => {
  it("reads stored and deflated entries, and opens zips inside the zip", async () => {
    const inner = makeZip([{ name: "Part 2/Page b.html", data: text("<p>inner</p>"), deflate: true }]);
    const zip = makeZip([
      { name: "Page a.html", data: text("<p>hello</p>".repeat(50)), deflate: true },
      { name: "img/x.png", data: new Uint8Array([1, 2, 3]) },
      { name: "folder/", data: new Uint8Array() },
      { name: "Export-Part-2.zip", data: inner },
    ]);
    const files = await readZip(zip);
    expect([...files.keys()].sort()).toEqual(["Page a.html", "Part 2/Page b.html", "img/x.png"]);
    expect(new TextDecoder().decode(files.get("Page a.html"))).toBe("<p>hello</p>".repeat(50));
    expect([...files.get("img/x.png")!]).toEqual([1, 2, 3]);
  });

  it("says so when the file isn't a zip", async () => {
    await expect(readZip(text("<!doctype html>"))).rejects.toThrow(/isn't a zip/);
  });
});
