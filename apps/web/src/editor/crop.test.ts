import { describe, expect, it } from "vitest";
import { FULL, MIN_SIZE, centeredAspect, dragRect, isFull, pixelRect } from "./crop";

const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 6);

describe("dragRect", () => {
  it("moves the box but keeps it inside the image", () => {
    const r = dragRect({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, "move", 0.6, -0.5);
    expect(r).toEqual({ x: 0.5, y: 0, w: 0.5, h: 0.5 });
  });

  it("drags one edge without touching the others", () => {
    const r = dragRect({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, "e", 0.1, 0.3);
    close(r.x, 0.2);
    close(r.y, 0.2);
    close(r.w, 0.6);
    close(r.h, 0.5);
  });

  it("never shrinks below the minimum or past the opposite edge", () => {
    const r = dragRect({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, "nw", 2, 2);
    close(r.w, MIN_SIZE);
    close(r.h, MIN_SIZE);
    close(r.x + r.w, 0.7);
    close(r.y + r.h, 0.7);
  });

  it("stops at the image's edges", () => {
    expect(dragRect(FULL, "se", 0.5, 0.5)).toEqual(FULL);
  });

  it("keeps the aspect on a corner drag, anchored at the opposite corner", () => {
    const r = dragRect({ x: 0.5, y: 0.5, w: 0.2, h: 0.2 }, "nw", -0.2, 0, 1);
    close(r.w, 0.4);
    close(r.h, 0.4);
    close(r.x + r.w, 0.7);
    close(r.y + r.h, 0.7);
  });

  it("shrinks a locked box to fit when the height would leave the image", () => {
    const r = dragRect({ x: 0, y: 0.6, w: 0.2, h: 0.2 }, "se", 0.8, 0, 1);
    close(r.h, 0.4);
    close(r.w, 0.4);
    close(r.y + r.h, 1);
  });
});

describe("centeredAspect", () => {
  it("fits a square in a landscape image", () => {
    const r = centeredAspect(1, 2);
    expect(r).toEqual({ x: 0.25, y: 0, w: 0.5, h: 1 });
  });

  it("fits a wide box in a square image", () => {
    const r = centeredAspect(2, 1);
    expect(r).toEqual({ x: 0, y: 0.25, w: 1, h: 0.5 });
  });
});

describe("pixelRect", () => {
  it("rounds to whole pixels inside the image", () => {
    expect(pixelRect({ x: 0.25, y: 0.5, w: 0.5, h: 0.5 }, 200, 100)).toEqual({
      x: 50,
      y: 50,
      w: 100,
      h: 50,
    });
    expect(pixelRect({ x: 0.999, y: 0, w: 0.001, h: 1 }, 10, 10)).toEqual({
      x: 9,
      y: 0,
      w: 1,
      h: 10,
    });
  });

  it("knows an untouched crop", () => {
    expect(isFull(FULL, 640, 480)).toBe(true);
    expect(isFull({ x: 0, y: 0, w: 0.5, h: 1 }, 640, 480)).toBe(false);
  });
});
