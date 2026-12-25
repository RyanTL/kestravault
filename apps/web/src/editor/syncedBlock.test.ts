// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { syncedHtml, syncedIdInHtml } from "./SyncedBlock";

it("a copied synced block is known by its id, and is its words anywhere else", () => {
  const html = syncedHtml("abc-1", "Status: <green>\n\nTwo & three");
  expect(html).toContain("<p>Status: &lt;green&gt;</p><p>Two &amp; three</p>");
  expect(syncedIdInHtml(html)).toBe("abc-1");
  // As the clipboard gives it back.
  expect(syncedIdInHtml(`<html><head><meta charset="utf-8"></head><body><!--StartFragment-->${html}<!--EndFragment--></body></html>`)).toBe("abc-1");
  // Copied with other blocks, it's pasted with them as text.
  expect(syncedIdInHtml(`${html}<p>After</p>`)).toBeNull();
  expect(syncedIdInHtml("<p>data-kv-synced</p>")).toBeNull();
});
