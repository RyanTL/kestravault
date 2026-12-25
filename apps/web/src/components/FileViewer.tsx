import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, ChevronLeft, ChevronRight, Download, LoaderCircle, X } from "lucide-react";
import { fileKind, isOwnFile, type FileItem } from "../../shared/dbfiles.ts";

// ── File viewer ──────────────────────────────────────────────────────────────
// Files over the whole window: pictures, video, sound and PDFs, with arrows
// between the ones that came together.

/** Whether a file shows here; the others open or download. */
export function isViewable(file: FileItem): boolean {
  const kind = fileKind(file);
  return kind === "image" || kind === "video" || kind === "audio" || (kind === "pdf" && isOwnFile(file.url));
}

export function FileViewer({ files, start, onClose }: { files: FileItem[]; start: number; onClose: () => void }) {
  const [at, setAt] = useState(start);
  const file = files[at] ?? files[0]!;
  const many = files.length > 1;
  const step = (by: number) => setAt((i) => (i + by + files.length) % files.length);
  const latest = useRef({ step, onClose, many });
  latest.current = { step, onClose, many };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const arrow = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
      const media = e.target instanceof HTMLMediaElement;
      if (e.key === "Escape" || (e.key === " " && !media)) latest.current.onClose();
      else if (arrow && latest.current.many && !media) latest.current.step(arrow);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, []);
  const own = isOwnFile(file.url);
  return createPortal(
    <div className="modal-backdrop lightbox-backdrop" role="dialog" aria-modal="true" aria-label={file.name} onMouseDown={onClose} onClick={(e) => e.stopPropagation()}>
      <div className="lightbox-bar" onMouseDown={(e) => e.stopPropagation()}>
        <a className="lightbox-btn" href={file.url} {...(own ? { download: file.name, title: "Download" } : { target: "_blank", title: "View original" })} rel="noopener noreferrer" aria-label={own ? "Download" : "View original"}>
          {own ? <Download size={18} strokeWidth={1.75} /> : <ArrowUpRight size={18} strokeWidth={1.75} />}
        </a>
        <button type="button" className="lightbox-btn" onClick={onClose} title="Close (Esc)" aria-label="Close">
          <X size={18} strokeWidth={1.75} />
        </button>
      </div>
      {many &&
        ([-1, 1] as const).map((by) => (
          <button
            key={by}
            type="button"
            className={`lightbox-btn lightbox-step ${by < 0 ? "is-back" : "is-next"}`}
            title={by < 0 ? "Previous (←)" : "Next (→)"}
            aria-label={by < 0 ? "Previous" : "Next"}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => step(by)}
          >
            {by < 0 ? <ChevronLeft size={20} /> : <ChevronRight size={20} />}
          </button>
        ))}
      <div className="lightbox-body" onMouseDown={(e) => e.stopPropagation()}>
        <Shown key={file.url} file={file} />
        <div className="lightbox-caption">
          {file.name}
          {many && ` · ${at + 1} of ${files.length}`}
        </div>
      </div>
    </div>,
    document.querySelector(".app") ?? document.body,
  );
}

function Shown({ file }: { file: FileItem }) {
  const kind = fileKind(file);
  // The server sends files with a policy that keeps a PDF viewer from starting, and whole rather
  // than in the pieces Safari plays media from: these are read here first.
  const read = kind !== "image" && isOwnFile(file.url);
  const [src, setSrc] = useState(read ? "" : file.url);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!read) return;
    let url = "";
    const stop = new AbortController();
    fetch(file.url, { signal: stop.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error();
        url = URL.createObjectURL(await r.blob());
        setSrc(url);
      })
      .catch(() => !stop.signal.aborted && setFailed(true));
    return () => {
      stop.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [read, file.url]);
  if (failed) return <div className="lightbox-note">This file can’t be shown here.</div>;
  if (!src) return <LoaderCircle size={26} className="spin lightbox-note" />;
  const props = { src, onError: () => setFailed(true) };
  if (kind === "video") return <video className="lightbox-img" controls autoPlay playsInline {...props} />;
  if (kind === "audio") return <audio controls autoPlay {...props} />;
  if (kind === "pdf") return <iframe className="lightbox-pdf" src={src} title={file.name} />;
  return <img className="lightbox-img" alt={file.name} draggable={false} {...props} />;
}
