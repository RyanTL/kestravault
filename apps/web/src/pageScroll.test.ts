// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachPageScroll,
  captureScroll,
  clearPageScrolls,
  hasSavedScroll,
  readPageScroll,
  writePageScroll,
} from "./pageScroll";

function makeScroller(opts: { clientHeight?: number; scrollHeight?: number } = {}) {
  const scroller = document.createElement("div");
  scroller.className = "page-scroll";
  let scrollHeight = opts.scrollHeight ?? 2000;
  let clientHeight = opts.clientHeight ?? 600;
  let scrollTop = 0;

  Object.defineProperties(scroller, {
    scrollHeight: { get: () => scrollHeight, configurable: true },
    clientHeight: { get: () => clientHeight, configurable: true },
    scrollTop: {
      get: () => scrollTop,
      set: (v: number) => {
        const max = Math.max(0, scrollHeight - clientHeight);
        scrollTop = Math.max(0, Math.min(v, max));
      },
      configurable: true,
    },
  });
  scroller.getBoundingClientRect = () =>
    ({ top: 44, bottom: 44 + clientHeight, left: 0, right: 800, width: 800, height: clientHeight, x: 0, y: 44, toJSON: () => ({}) }) as DOMRect;

  document.body.appendChild(scroller);
  return {
    scroller,
    setScrollHeight: (h: number) => {
      scrollHeight = h;
    },
    setClientHeight: (h: number) => {
      clientHeight = h;
    },
    addBlock: (id: string, docY: number, height: number) => {
      const outer = document.createElement("div");
      outer.className = "bn-block-outer";
      outer.dataset.id = id;
      const block = document.createElement("div");
      block.className = "bn-block";
      block.dataset.id = id;
      const content = document.createElement("div");
      content.className = "bn-block-content";
      let y = docY;
      let h = height;
      content.getBoundingClientRect = () => {
        const top = 44 + y - scroller.scrollTop;
        return { top, bottom: top + h, left: 0, right: 700, width: 700, height: h, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
      };
      block.appendChild(content);
      outer.appendChild(block);
      scroller.appendChild(outer);
      return {
        outer,
        block,
        content,
        setDocY: (nextY: number) => {
          y = nextY;
        },
        setHeight: (nextH: number) => {
          h = nextH;
        },
      };
    },
  };
}

describe("pageScroll", () => {
  beforeEach(() => {
    clearPageScrolls();
    document.body.innerHTML = "";
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 16));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearPageScrolls();
  });

  it("reads, writes, clears at top, and caps stored pages at 200 (LRU)", () => {
    expect(readPageScroll("p1")).toBeNull();
    expect(hasSavedScroll("p1")).toBe(false);

    writePageScroll("p1", { top: 420, blockId: "b2", offset: -12 });
    expect(readPageScroll("p1")).toEqual({ top: 420, blockId: "b2", offset: -12 });
    expect(hasSavedScroll("p1")).toBe(true);
    expect(localStorage.getItem("kv-page-scroll")).toContain("b2");

    // Scrolling back to top removes the entry.
    writePageScroll("p1", { top: 0 });
    expect(readPageScroll("p1")).toBeNull();
    expect(hasSavedScroll("p1")).toBe(false);

    // LRU cap: writing 205 distinct pages drops the 5 oldest, keeping recently touched ones.
    for (let i = 0; i < 205; i++) {
      writePageScroll(`page-${i}`, { top: 100 + i });
    }
    expect(readPageScroll("page-0")).toBeNull();
    expect(readPageScroll("page-4")).toBeNull();
    expect(readPageScroll("page-5")).toEqual({ top: 105 });
    expect(readPageScroll("page-204")).toEqual({ top: 304 });

    clearPageScrolls();
    expect(readPageScroll("page-204")).toBeNull();
  });

  it("captures block anchor when scrolled into the body, and pixel top otherwise", () => {
    const { scroller, addBlock } = makeScroller({ scrollHeight: 3000, clientHeight: 600 });
    addBlock("b1", 300, 40);
    addBlock("b2", 340, 0); // collapsed/hidden block should be skipped
    addBlock("b3", 340, 80);
    addBlock("b4", 420, 60);

    // At top: nothing to save.
    scroller.scrollTop = 0;
    expect(captureScroll(scroller)).toBeNull();

    // Scrolled into cover/title above the editor: pixel top only.
    scroller.scrollTop = 120;
    expect(captureScroll(scroller)).toEqual({ top: 120 });

    // Scrolled partway into b3 (365 -> b3 starts at -25px from scroller top, bottom at +55px).
    scroller.scrollTop = 365;
    expect(captureScroll(scroller)).toEqual({ top: 365, blockId: "b3", offset: -25 });
  });

  it("saves on scroll and flushes immediately on dispose", () => {
    const { scroller, addBlock } = makeScroller({ scrollHeight: 3000, clientHeight: 600 });
    addBlock("b1", 200, 50);
    addBlock("b2", 500, 50);

    const handle = attachPageScroll(scroller, "note-a");
    scroller.scrollTop = 515;
    scroller.dispatchEvent(new Event("scroll"));
    // Not written yet before debounce, unless disposed.
    expect(readPageScroll("note-a")).toBeNull();

    // Unmounting flushes right away while the DOM is still live.
    handle.dispose();
    expect(readPageScroll("note-a")).toEqual({ top: 515, blockId: "b2", offset: -15 });
  });

  it("clears the saved scroll when the user scrolls back to the top", () => {
    writePageScroll("note-a", { top: 800 });
    const { scroller } = makeScroller({ scrollHeight: 3000, clientHeight: 600 });
    const handle = attachPageScroll(scroller, "note-a");

    // Restored immediately since content is already tall enough.
    expect(scroller.scrollTop).toBe(800);
    vi.advanceTimersByTime(700);

    // User scrolls back to the very top.
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event("scroll"));
    vi.advanceTimersByTime(200);
    expect(readPageScroll("note-a")).toBeNull();

    handle.dispose();
  });

  it("restores once async content loads and re-anchors to the block if heights above shift", async () => {
    writePageScroll("note-long", { top: 900, blockId: "b20", offset: -10 });

    // Initially empty (before Yjs / IndexedDB loads): scrollHeight <= clientHeight.
    const { scroller, setScrollHeight, addBlock } = makeScroller({ scrollHeight: 400, clientHeight: 600 });
    const handle = attachPageScroll(scroller, "note-long");
    expect(scroller.scrollTop).toBe(0);

    // Yjs loads blocks, but an image above b20 hasn't loaded yet so b20 is at y=700 instead of 900.
    setScrollHeight(3000);
    const b20 = addBlock("b20", 700, 40);
    await Promise.resolve(); // flush MutationObserver microtask
    vi.advanceTimersByTime(20);
    // Lands directly on b20 with offset -10 -> scrollTop = 710.
    expect(scroller.scrollTop).toBe(710);

    // Image above loads 200ms later, pushing b20 down by 200px to y=900, and fires `load`.
    b20.setDocY(900);
    const img = document.createElement("img");
    scroller.appendChild(img);
    img.dispatchEvent(new Event("load"));
    await Promise.resolve();
    vi.advanceTimersByTime(20);
    // Re-anchored to b20 at offset -10 -> scrollTop = 910!
    expect(scroller.scrollTop).toBe(910);

    handle.dispose();
  });

  it("does not overwrite a saved position with 0 if unmounted before content finishes loading", () => {
    writePageScroll("note-slow", { top: 1400, blockId: "b40", offset: 0 });
    const { scroller } = makeScroller({ scrollHeight: 300, clientHeight: 600 });

    const handle = attachPageScroll(scroller, "note-slow");
    expect(scroller.scrollTop).toBe(0);
    // User switches away before the document even loaded.
    handle.dispose();

    expect(readPageScroll("note-slow")).toEqual({ top: 1400, blockId: "b40", offset: 0 });
  });

  it("cancels restoration immediately when the user scrolls manually", async () => {
    writePageScroll("note-b", { top: 1200, blockId: "b30", offset: 0 });
    const { scroller, setScrollHeight, addBlock } = makeScroller({ scrollHeight: 400, clientHeight: 600 });

    const handle = attachPageScroll(scroller, "note-b");
    setScrollHeight(3000);
    addBlock("b30", 1200, 40);
    await Promise.resolve();
    vi.advanceTimersByTime(20);
    expect(scroller.scrollTop).toBe(1200);

    // User scrolls up with the wheel during the settle window.
    scroller.dispatchEvent(new Event("wheel"));
    scroller.scrollTop = 300;
    scroller.dispatchEvent(new Event("scroll"));

    // Subsequent DOM mutations must NOT yank the user back to 1200.
    addBlock("b31", 1240, 40);
    await Promise.resolve();
    vi.advanceTimersByTime(200);
    expect(scroller.scrollTop).toBe(300);
    expect(readPageScroll("note-b")?.top).toBe(300);

    handle.dispose();
  });

  it("skips restoration when skipRestore is set (e.g. Inbox jump)", () => {
    writePageScroll("note-jump", { top: 1000 });
    const { scroller } = makeScroller({ scrollHeight: 3000, clientHeight: 600 });

    const handle = attachPageScroll(scroller, "note-jump", { skipRestore: true });
    expect(scroller.scrollTop).toBe(0);

    handle.dispose();
  });
});
