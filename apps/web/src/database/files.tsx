import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowUpRight, Download, Ellipsis, File as FileIcon, FileText, Film, GripVertical, Link as LinkIcon, LoaderCircle, Maximize2, Music, Pencil, Plus, Trash2 } from "lucide-react";
import { uploadFile, type Property, type PropertyValue } from "../api";
import { FileViewer, isViewable } from "../components/FileViewer";
import { withScheme } from "../editor/linkHref";
import { MAX_FILES, fileKind, fileText, filesOf, isOwnFile, type FileItem, type FileKind } from "../../shared/dbfiles.ts";
import { Popover, anchorOf, type Anchor } from "./cells";

// ── Files & media ────────────────────────────────────────────────────────────
// pictures as small thumbnails and other files by name in the cell,
// and a list under it when it's clicked, to add, look at, reorder and remove
// them. Files can also be dropped on the cell, or pasted while the list is open.

const KIND_ICON: Record<FileKind, typeof FileIcon> = { image: FileIcon, video: Film, audio: Music, pdf: FileText, file: FileIcon, link: LinkIcon };

/** A picture, or the icon of what it is instead. */
function Face({ file, size }: { file: FileItem; size: number }) {
  const [broken, setBroken] = useState("");
  const kind = fileKind(file);
  if (kind === "image" && broken !== file.url) return <img src={file.url} alt={file.name} loading="lazy" draggable={false} onError={() => setBroken(file.url)} />;
  const Icon = KIND_ICON[kind];
  return <Icon size={size} strokeWidth={1.7} />;
}

/** A cell's files: thumbnails, and names for what has no picture. */
export function FileThumbs({ value }: { value: PropertyValue | undefined }) {
  return (
    <span className="db-files">
      {filesOf(value).map((f, i) =>
        fileKind(f) === "image" ? (
          <span key={i} className="db-file-thumb" title={f.name}>
            <Face file={f} size={16} />
          </span>
        ) : (
          <span key={i} className="db-file-chip" title={f.name}>
            <Face file={f} size={14} /> <span>{f.name}</span>
          </span>
        ),
      )}
    </span>
  );
}

export function FilesCell(props: { prop: Property; value: PropertyValue | undefined; className?: string; pageId: string | undefined; onChange: (value: PropertyValue | null) => void }) {
  const { value, pageId, onChange } = props;
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const [viewing, setViewing] = useState<{ files: FileItem[]; start: number } | null>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // Several files can finish uploading one after another: each is added to what's there by then.
  const latest = useRef<string[]>([]);
  latest.current = Array.isArray(value) ? value : [];
  const cell = useRef<HTMLDivElement>(null);

  const put = (next: string[]) => {
    latest.current = next;
    onChange(next.length ? next : null);
  };
  const add = (file: FileItem) => {
    const text = fileText(file);
    if (text && latest.current.length < MAX_FILES) put([...latest.current, text]);
  };
  const upload = async (files: File[]) => {
    if (!pageId || !files.length) return;
    setError(null);
    if (!anchor && cell.current) setAnchor(anchorOf(cell.current));
    setBusy((n) => n + files.length);
    for (const file of files) {
      try {
        const name = file.name || "Image.png";
        add({ url: await uploadFile(pageId, file, name), name });
      } catch (err) {
        setError(`${file.name || "The file"} wasn’t added: ${(err as Error).message}`);
      } finally {
        setBusy((n) => n - 1);
      }
    }
  };
  const drop = {
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      e.stopPropagation();
      setOver(true);
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => {
      setOver(false);
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      e.stopPropagation();
      void upload([...e.dataTransfer.files]);
    },
  };
  return (
    <>
      <div ref={cell} className={`db-cell is-pick is-files${over ? " is-drop" : ""} ${props.className ?? ""}`} onClick={(e) => setAnchor(anchorOf(e.currentTarget))} {...drop}>
        <FileThumbs value={value} />
      </div>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} width={320} className="db-files-menu">
          <div {...drop}>
            <FilesPicker
              files={filesOf(value)}
              busy={busy}
              error={error}
              onOrder={(from, to) => {
                const next = [...latest.current];
                next.splice(to, 0, ...next.splice(from, 1));
                put(next);
              }}
              onRename={(i, name) => put(latest.current.map((t, j) => (j === i ? (fileText({ url: filesOf([t])[0]!.url, name }) ?? t) : t)))}
              onRemove={(i) => put(latest.current.filter((_, j) => j !== i))}
              onLink={add}
              onUpload={(files) => void upload(files)}
              onView={(i) => {
                const all = filesOf(value);
                const file = all[i]!;
                if (!isViewable(file)) return void window.open(file.url, "_blank", "noopener,noreferrer");
                const files = all.filter(isViewable);
                setAnchor(null);
                setViewing({ files, start: files.indexOf(file) });
              }}
            />
          </div>
        </Popover>
      )}
      {viewing && <FileViewer {...viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

interface PickerProps {
  files: FileItem[];
  /** How many are uploading. */
  busy: number;
  error: string | null;
  onOrder: (from: number, to: number) => void;
  onRename: (i: number, name: string) => void;
  onRemove: (i: number) => void;
  onLink: (file: FileItem) => void;
  onUpload: (files: File[]) => void;
  onView: (i: number) => void;
}

function FilesPicker(props: PickerProps) {
  const { files, busy } = props;
  const [adding, setAdding] = useState(!files.length);
  // One dropped or pasted has been added: back to the list.
  const [count, setCount] = useState(files.length);
  if (count !== files.length) {
    setCount(files.length);
    setAdding(!files.length);
  }
  const [menu, setMenu] = useState<{ i: number; anchor: Anchor } | null>(null);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const { onUpload } = props;

  // A picture pasted while this is open goes in, wherever the cursor is.
  useEffect(() => {
    const onPaste = (e: globalThis.ClipboardEvent) => {
      const pasted = [...(e.clipboardData?.files ?? [])];
      if (!pasted.length) return;
      e.preventDefault();
      e.stopPropagation();
      onUpload(pasted);
    };
    addEventListener("paste", onPaste, true);
    return () => removeEventListener("paste", onPaste, true);
  });
  // The cursor in the page behind would take what's typed.
  useEffect(() => root.current?.focus({ preventScroll: true }), []);

  const grab = (e: ReactPointerEvent, from: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    let to = from;
    const move = (ev: PointerEvent) => {
      const rows = [...(list.current?.children ?? [])];
      to = rows.reduce((n, row, i) => {
        const r = row.getBoundingClientRect();
        return i !== from && ev.clientY > r.top + r.height / 2 ? n + 1 : n;
      }, 0);
      setDrag({ from, to });
    };
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", up);
      setDrag(null);
      if (to !== from) props.onOrder(from, to);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
  };
  const order = files.map((_, i) => i);
  if (drag) order.splice(drag.to, 0, ...order.splice(drag.from, 1));
  const chosen = menu && files[menu.i];

  return (
    <div className="db-files-picker" ref={root} tabIndex={-1}>
      <div ref={list}>
        {order.map((i) => {
          const f = files[i]!;
          return (
            <div key={`${i}:${f.url}`} className={`db-file-row${drag?.from === i ? " is-dragged" : ""}`}>
              <button type="button" className="db-file-grip" title="Drag to move" aria-label={`Move ${f.name}`} onPointerDown={(e) => grab(e, i)}>
                <GripVertical size={14} />
              </button>
              {renaming === i ? (
                <input
                  className="db-menu-input"
                  autoFocus
                  aria-label="File name"
                  defaultValue={f.name}
                  onFocus={(e) => e.target.select()}
                  onBlur={(e) => {
                    setRenaming(null);
                    if (e.target.value.trim() && e.target.value.trim() !== f.name) props.onRename(i, e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                    if (e.key !== "Escape") return;
                    e.stopPropagation();
                    setRenaming(null);
                  }}
                />
              ) : (
                <button type="button" className={`db-file-face is-${fileKind(f)}`} title={f.name} onClick={() => props.onView(i)}>
                  <Face file={f} size={16} />
                  {fileKind(f) !== "image" && <span>{f.name}</span>}
                </button>
              )}
              <button type="button" className="icon-btn db-file-more" title="More" aria-label={`More for ${f.name}`} aria-haspopup="menu" onClick={(e) => setMenu({ i, anchor: { ...anchorOf(e.currentTarget), width: undefined } })}>
                <Ellipsis size={15} />
              </button>
            </div>
          );
        })}
      </div>
      {busy > 0 && (
        <div className="db-file-busy" role="status">
          <LoaderCircle size={14} className="spin" /> Uploading{busy > 1 ? ` ${busy} files` : ""}…
        </div>
      )}
      {props.error && (
        <div className="db-file-error" role="alert">
          {props.error}
        </div>
      )}
      {files.length >= MAX_FILES ? (
        <div className="db-picker-hint">A cell holds up to {MAX_FILES} files.</div>
      ) : adding ? (
        <AddFile
          onUpload={(picked) => {
            setAdding(false);
            props.onUpload(picked);
          }}
          onLink={(file) => {
            setAdding(false);
            props.onLink(file);
          }}
        />
      ) : (
        <button type="button" className="menu-item db-file-add" onClick={() => setAdding(true)}>
          <Plus size={15} /> Add a file or image
        </button>
      )}
      {menu && chosen && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={190}>
          {isViewable(chosen) && (
            <button className="menu-item" onClick={() => props.onView(menu.i)}>
              <Maximize2 size={15} /> Full screen
            </button>
          )}
          <a className="menu-item" href={chosen.url} rel="noopener noreferrer" {...(isOwnFile(chosen.url) ? { download: chosen.name } : { target: "_blank" })} onClick={() => setMenu(null)}>
            {isOwnFile(chosen.url) ? (
              <>
                <Download size={15} /> Download
              </>
            ) : (
              <>
                <ArrowUpRight size={15} /> View original
              </>
            )}
          </a>
          <button
            className="menu-item"
            onClick={() => {
              setRenaming(menu.i);
              setMenu(null);
            }}
          >
            <Pencil size={15} /> Rename
          </button>
          <button
            className="menu-item danger"
            onClick={() => {
              props.onRemove(menu.i);
              setMenu(null);
            }}
          >
            <Trash2 size={15} /> Delete
          </button>
        </Popover>
      )}
    </div>
  );
}

function AddFile(props: { onUpload: (files: File[]) => void; onLink: (file: FileItem) => void }) {
  const [tab, setTab] = useState<"upload" | "link">("upload");
  const [url, setUrl] = useState("");
  const [wrong, setWrong] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const link = (raw: string) => {
    const address = withScheme(raw.trim());
    if (!raw.trim()) return;
    if (!/^https?:\/\/[^\s/]+\.[^\s]+/i.test(address) || !fileText({ url: address })) return setWrong(true);
    props.onLink({ url: address, name: "" });
  };
  return (
    <div className="db-file-new">
      <div className="db-file-tabs" role="tablist">
        {(["upload", "link"] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? "is-on" : ""} onClick={() => setTab(t)}>
            {t === "upload" ? "Upload" : "Link"}
          </button>
        ))}
      </div>
      {tab === "upload" ? (
        <>
          <button type="button" className="btn btn-primary" onClick={() => input.current?.click()}>
            Upload file
          </button>
          <div className="db-file-tip">or paste an image, or drop files on the cell</div>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const picked = [...(e.target.files ?? [])];
              if (picked.length) props.onUpload(picked);
            }}
          />
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            link(url);
          }}
        >
          <input
            className="db-menu-input"
            autoFocus
            inputMode="url"
            placeholder="Paste in https://…"
            aria-label="Link"
            aria-invalid={wrong}
            value={url}
            onChange={(e) => {
              setWrong(false);
              setUrl(e.target.value);
            }}
            onPaste={(e: ClipboardEvent) => e.stopPropagation()}
          />
          {wrong && <div className="db-file-error">That isn’t a web address.</div>}
          <button type="submit" className="btn btn-primary" disabled={!url.trim()}>
            Link
          </button>
        </form>
      )}
    </div>
  );
}
