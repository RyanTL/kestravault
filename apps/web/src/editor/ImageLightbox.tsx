import { useEffect } from "react";
import { Download, X } from "lucide-react";

// Full-screen lightbox for viewing an image block at full size.
// Opened by double-clicking an image or selecting it and pressing Space;
// closed by Escape, Space, clicking the backdrop, or the close button.

interface Props {
  url: string;
  alt: string;
  caption?: string;
  onClose: () => void;
}

export function ImageLightbox({ url, alt, caption, onClose }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || (e.key === " " && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey)) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={alt || "Image preview"}
      onMouseDown={onClose}
    >
      <div className="lightbox-bar" onMouseDown={(e) => e.stopPropagation()}>
        <a
          className="lightbox-btn"
          href={url}
          download={alt || true}
          target="_blank"
          rel="noopener noreferrer"
          title="Download"
          aria-label="Download image"
        >
          <Download size={18} strokeWidth={1.75} />
        </a>
        <button type="button" className="lightbox-btn" onClick={onClose} title="Close (Esc)" aria-label="Close">
          <X size={18} strokeWidth={1.75} />
        </button>
      </div>
      <div className="lightbox-body" onMouseDown={(e) => e.stopPropagation()}>
        <img className="lightbox-img" src={url} alt={alt} draggable={false} />
        {caption && <div className="lightbox-caption">{caption}</div>}
      </div>
    </div>
  );
}
