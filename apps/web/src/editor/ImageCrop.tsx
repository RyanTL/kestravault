import { useEffect, useRef, useState } from "react";
import { uploadFile } from "../api";
import { FULL, centeredAspect, dragRect, isFull, pixelRect, type Handle, type Rect } from "./crop";

// Crop an image block in place: drag the box or its handles, optionally locked
// to a ratio, then Save. The cropped copy is uploaded as a new file and the
// block points at it, so undo brings back the original.

const ASPECTS: { label: string; ratio: number | null }[] = [
  { label: "Free", ratio: null },
  { label: "Square", ratio: 1 },
  { label: "4:3", ratio: 4 / 3 },
  { label: "16:9", ratio: 16 / 9 },
  { label: "Original", ratio: 0 }, // 0 = the image's own ratio
];

const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

// Formats a canvas can write back; anything else (GIF, SVG, HEIC…) becomes PNG.
const KEEP_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

interface Props {
  url: string;
  name: string;
  pageId: string;
  onClose: () => void;
  /** Called with the cropped copy's URL. */
  onDone: (url: string) => void;
}

export function ImageCropDialog({ url, name, pageId, onClose, onDone }: Props) {
  const [source, setSource] = useState<{ src: string; type: string } | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rect, setRect] = useState<Rect>(FULL);
  const [aspectLabel, setAspectLabel] = useState("Free");
  const [saving, setSaving] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const drag = useRef<{ handle: Handle; x: number; y: number; start: Rect } | null>(null);

  // Load the image as a local blob, so the canvas can read its pixels.
  useEffect(() => {
    let objectUrl: string | null = null;
    let alive = true;
    fetch(url, { credentials: "same-origin" })
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status));
        return res.blob();
      })
      .then((blob) => {
        if (!alive) return;
        objectUrl = URL.createObjectURL(blob);
        setSource({ src: objectUrl, type: blob.type });
      })
      .catch(
        () =>
          alive &&
          setError(
            "This image can't be loaded for cropping (images linked from other sites can't be edited).",
          ),
      );
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url]);

  // The locked ratio (pixels), and the same in fractional units for dragRect.
  const imageRatio = size ? size.w / size.h : 1;
  const chosen = ASPECTS.find((a) => a.label === aspectLabel)?.ratio ?? null;
  const ratio = chosen === 0 ? imageRatio : chosen;
  const frac = ratio && size ? ratio / imageRatio : undefined;

  const pickAspect = (label: string, r: number | null) => {
    if (!size) return;
    const px = r === 0 ? imageRatio : r;
    setAspectLabel(label);
    setRect(px ? centeredAspect(px, imageRatio) : FULL);
  };

  const onPointerDown = (handle: Handle) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { handle, x: e.clientX, y: e.clientY, start: rect };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const box = imgRef.current?.getBoundingClientRect();
    if (!d || !box) return;
    setRect(
      dragRect(
        d.start,
        d.handle,
        (e.clientX - d.x) / box.width,
        (e.clientY - d.y) / box.height,
        frac,
      ),
    );
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  async function save() {
    const img = imgRef.current;
    if (!img || !size || !source) return;
    setSaving(true);
    setError(null);
    try {
      const p = pixelRect(rect, size.w, size.h);
      const canvas = document.createElement("canvas");
      canvas.width = p.w;
      canvas.height = p.h;
      canvas.getContext("2d")!.drawImage(img, p.x, p.y, p.w, p.h, 0, 0, p.w, p.h);
      const type = KEEP_TYPES.has(source.type) ? source.type : "image/png";
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, type, 0.92));
      if (!blob) throw new Error("encode");
      const ext = (type.split("/")[1] ?? "png").replace("jpeg", "jpg");
      const base = name.replace(/\.[^.]+$/, "") || "image";
      onDone(await uploadFile(pageId, blob, `${base}.${ext}`));
    } catch {
      setError("Couldn't save the cropped image. Try again.");
      setSaving(false);
    }
  }

  const unchanged = !size || isFull(rect, size.w, size.h);
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      } else if (e.key === "Enter" && !unchanged && !saving) {
        e.preventDefault();
        void saveRef.current();
      }
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [onClose, unchanged, saving]);

  const pct = (v: number) => `${v * 100}%`;
  const dims = size && pixelRect(rect, size.w, size.h);

  return (
    <div className="modal-backdrop crop-backdrop" onMouseDown={onClose}>
      <div
        className="modal crop-modal"
        role="dialog"
        aria-label="Crop image"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="crop-stage">
          {source && (
            <div
              className="crop-frame"
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            >
              <img
                ref={imgRef}
                src={source.src}
                alt=""
                draggable={false}
                onLoad={(e) =>
                  setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
                }
              />
              {size && (
                <div
                  className="crop-box"
                  style={{
                    left: pct(rect.x),
                    top: pct(rect.y),
                    width: pct(rect.w),
                    height: pct(rect.h),
                  }}
                  onPointerDown={onPointerDown("move")}
                >
                  <div className="crop-grid" />
                  {HANDLES.filter((h) => !frac || h.length === 2).map((h) => (
                    <div
                      key={h}
                      className={`crop-handle crop-${h}`}
                      onPointerDown={onPointerDown(h)}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
          {!source && !error && <div className="crop-loading">Loading…</div>}
        </div>
        {error && <div className="crop-error">{error}</div>}
        <div className="crop-bar">
          <div className="crop-aspects">
            {ASPECTS.map((a) => (
              <button
                key={a.label}
                type="button"
                className={`crop-aspect${aspectLabel === a.label ? " is-on" : ""}`}
                disabled={!size}
                onClick={() => pickAspect(a.label, a.ratio)}
              >
                {a.label}
              </button>
            ))}
          </div>
          {dims && (
            <span className="crop-dims">
              {dims.w} × {dims.h}
            </span>
          )}
          <div className="crop-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={unchanged || saving}
              onClick={() => void save()}
            >
              {saving ? "Saving…" : "Crop"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
