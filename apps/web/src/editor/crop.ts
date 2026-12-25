// Geometry for the image crop dialog. A crop is a rectangle in the image's own
// fractional coordinates (0–1 on each axis), so it doesn't depend on how large
// the image is drawn on screen.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What a drag moves: the whole box, one edge, or one corner (compass points). */
export type Handle = "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/** The smallest crop, as a fraction of each side, so the box never collapses. */
export const MIN_SIZE = 0.04;

export const FULL: Rect = { x: 0, y: 0, w: 1, h: 1 };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The largest box of `ratio` (width / height, in image pixels) centred in the
 * image. `imageRatio` is the image's own width / height.
 */
export function centeredAspect(ratio: number, imageRatio: number): Rect {
  // A fractional box of w×h covers w·W by h·H pixels, so its pixel ratio is (w/h)·imageRatio.
  const frac = ratio / imageRatio;
  const w = frac >= 1 ? 1 : frac;
  const h = frac >= 1 ? 1 / frac : 1;
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

/**
 * Drag `handle` of `start` by (dx, dy), both fractions of the image. With an
 * aspect (`frac` = the box's w/h in fractional units) only corners resize and
 * keep it. The result always stays inside the image and above MIN_SIZE.
 */
export function dragRect(start: Rect, handle: Handle, dx: number, dy: number, frac?: number): Rect {
  if (handle === "move") {
    return {
      ...start,
      x: clamp(start.x + dx, 0, 1 - start.w),
      y: clamp(start.y + dy, 0, 1 - start.h),
    };
  }
  let left = start.x;
  let top = start.y;
  let right = start.x + start.w;
  let bottom = start.y + start.h;
  if (handle.includes("w")) left = clamp(left + dx, 0, right - MIN_SIZE);
  if (handle.includes("e")) right = clamp(right + dx, left + MIN_SIZE, 1);
  if (handle.includes("n")) top = clamp(top + dy, 0, bottom - MIN_SIZE);
  if (handle.includes("s")) bottom = clamp(bottom + dy, top + MIN_SIZE, 1);

  if (frac && handle.length === 2) {
    // Keep the ratio: follow the width, anchored at the opposite corner, and
    // shrink both sides together if the height would leave the image.
    let w = right - left;
    let h = w / frac;
    const room = handle.includes("n") ? bottom : 1 - top;
    if (h > room) {
      h = room;
      w = h * frac;
    }
    if (handle.includes("w")) left = right - w;
    else right = left + w;
    if (handle.includes("n")) top = bottom - h;
    else bottom = top + h;
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** The crop in whole image pixels, at least 1×1 and inside the image. */
export function pixelRect(r: Rect, width: number, height: number): Rect {
  const x = clamp(Math.round(r.x * width), 0, width - 1);
  const y = clamp(Math.round(r.y * height), 0, height - 1);
  return {
    x,
    y,
    w: clamp(Math.round(r.w * width), 1, width - x),
    h: clamp(Math.round(r.h * height), 1, height - y),
  };
}

/** True when the crop leaves the image as it was (nothing to save). */
export function isFull(r: Rect, width: number, height: number): boolean {
  const p = pixelRect(r, width, height);
  return p.x === 0 && p.y === 0 && p.w === width && p.h === height;
}
