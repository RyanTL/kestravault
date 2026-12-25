import { defaultProps } from "@blocknote/core";
import { createReactBlockSpec, createReactInlineContentSpec } from "@blocknote/react";
import { AppWindow, Bookmark as BookmarkIcon, Captions, Ellipsis, ExternalLink, Globe, Link2 } from "lucide-react";
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { embedOf, hostOf, isVideo, shortAddress, webAddress, type Embed as EmbedInfo } from "../../shared/links.ts";
import { useOffline } from "../components/OfflineNotice";
import { copyText } from "../copyText";
import { linkTitle, previewPicture, useLinkPreview } from "../linkPreviews";
import { withScheme } from "./linkHref";
import { turnInline, type LinkForm } from "./linkForms";
import { openWhenAdded, useOpenWhenAdded } from "./openWhenAdded";
import type { Editor } from "./schema";
import { SyncedHostContext } from "./syncedHost";
import { useAnchored } from "./useAnchored";
import { useResize } from "./useResize";

// ── Links to the outside ─────────────────────────────────────────────────────
// three ways to show one besides a plain link: a bookmark (a card with
// the page's title, words and picture), an embed (the site itself in a frame,
// shared/links.ts) and a mention in a line of text. Each keeps only the
// address; what it leads to comes from ../linkPreviews.ts.

const ICON = { size: 18, strokeWidth: 1.6 };

/** A site's own icon, or a globe. */
function SiteIcon({ url, size = 16 }: { url: string; size?: number }) {
  const preview = useLinkPreview(url);
  const [broken, setBroken] = useState(false);
  if (!preview || preview === "loading" || !preview.icon || broken) return <Globe size={size} strokeWidth={1.6} className="kv-site-icon" />;
  return <img className="kv-site-icon" src={previewPicture(preview, "icon")} alt="" width={size} height={size} draggable={false} onError={() => setBroken(true)} />;
}

// ── The address ──

const ADDRESS = {
  bookmark: { empty: "Add a web bookmark", button: "Create bookmark", note: "Create a visual bookmark from a link." },
  embed: { empty: "Embed a video, a map, a document or a site", button: "Embed link", note: "Works with YouTube, Vimeo, Loom, Figma, Google Maps and Docs, Spotify, X and other sites that allow it." },
};

function AddressCard(props: { anchor: HTMLElement; kind: "bookmark" | "embed"; value: string; onSave: (url: string) => void; onClose: () => void }) {
  const { anchor, kind, onSave } = props;
  const ref = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(props.value);
  const [wrong, setWrong] = useState(false);
  const pos = useAnchored(anchor, ref, 4);
  const close = useRef(props.onClose);
  close.current = props.onClose;
  useEffect(() => {
    field.current?.focus({ preventScroll: true });
    field.current?.select();
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close.current();
    };
    document.addEventListener("mousedown", down, true);
    return () => document.removeEventListener("mousedown", down, true);
  }, []);
  return createPortal(
    <form
      ref={ref}
      className="kv-address"
      aria-label={ADDRESS[kind].empty}
      style={pos}
      onMouseDown={(e) => e.stopPropagation()}
      onSubmit={(e) => {
        e.preventDefault();
        const url = webAddress(withScheme(value));
        if (url) onSave(url);
        else setWrong(true);
      }}
    >
      <input
        ref={field}
        value={value}
        type="text"
        inputMode="url"
        placeholder="Paste in https://…"
        aria-label="Address"
        aria-invalid={wrong}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(e) => {
          setValue(e.target.value);
          setWrong(false);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            close.current();
          }
        }}
      />
      <button type="submit">{ADDRESS[kind].button}</button>
      <p className={wrong ? "is-error" : undefined}>{wrong ? "That isn't the address of a site." : ADDRESS[kind].note}</p>
    </form>,
    document.body,
  );
}

// ── What a bookmark and an embed share ──

interface LinkBlockProps {
  id: string;
  kind: "bookmark" | "embed";
  url: string;
  caption: string;
  editor: Editor;
}

const captionOf = (id: string) => `${id}:caption`;
/** Open a block's caption to write in, now or when it shows. */
export const editCaption = (id: string): void => openWhenAdded(captionOf(id));

export function Caption({ id, caption, editor }: Pick<LinkBlockProps, "id" | "caption" | "editor">) {
  const [draft, setDraft] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const writing = draft !== null;
  useOpenWhenAdded(captionOf(id), () => setDraft(caption));
  useEffect(() => {
    if (!writing) return;
    field.current?.focus();
    field.current?.setSelectionRange(field.current.value.length, field.current.value.length);
  }, [writing]);
  if (!writing && !caption) return null;
  if (!writing)
    return (
      <div className="kv-caption" onClick={() => editor.isEditable && setDraft(caption)}>
        {caption}
      </div>
    );
  const leave = (save: boolean) => {
    setDraft(null);
    const words = draft.trim();
    if (save && words !== caption) editor.updateBlock(id, { props: { caption: words } } as never);
  };
  return (
    // The text again, unseen, sets the height.
    <div className="kv-caption is-writing" data-value={`${draft} `}>
      <textarea
        ref={field}
        rows={1}
        value={draft}
        placeholder="Write a caption…"
        aria-label="Caption"
        onChange={(e) => setDraft(e.target.value.replace(/\n/g, " "))}
        onBlur={() => leave(true)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
          e.preventDefault();
          leave(e.key === "Enter");
          editor.focus();
        }}
      />
    </div>
  );
}

/** The buttons over a card or a frame: on hover, and always there on a phone, which has no ⋮⋮. */
function Tools({ id, kind, url, caption, editor }: LinkBlockProps) {
  const host = useContext(SyncedHostContext);
  if (!host) return null;
  return (
    <div className="kv-link-tools" onMouseDown={(e) => e.preventDefault()}>
      {editor.isEditable && !caption && (
        <button title="Caption" aria-label="Caption" onClick={() => editCaption(id)}>
          <Captions size={16} strokeWidth={1.8} />
        </button>
      )}
      {kind === "embed" && (
        <a title="View original" aria-label="View original" href={url} target="_blank" rel="noreferrer">
          <ExternalLink size={15} strokeWidth={1.8} />
        </a>
      )}
      <button title="More" aria-label="More" onClick={(e) => host.openMenu(id, e.currentTarget.getBoundingClientRect())}>
        <Ellipsis size={16} strokeWidth={1.8} />
      </button>
    </div>
  );
}

/** A bookmark or an embed: its address to fill in, or what it shows with its caption under it. */
function LinkBlock(props: LinkBlockProps & { children: ReactNode }) {
  const { id, kind, url, editor } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useOpenWhenAdded(id, () => editor.isEditable && setOpen(true));
  return (
    <div ref={ref} className={`kv-link-block is-${kind}`} contentEditable={false}>
      {url ? (
        <>
          {props.children}
          <Caption {...props} />
        </>
      ) : (
        <button type="button" className="kv-link-empty" disabled={!editor.isEditable} onClick={() => setOpen(true)}>
          {kind === "bookmark" ? <BookmarkIcon {...ICON} size={20} /> : <AppWindow {...ICON} size={20} />}
          {ADDRESS[kind].empty}
        </button>
      )}
      {open && ref.current && (
        <AddressCard
          anchor={ref.current}
          kind={kind}
          value={url}
          onClose={() => setOpen(false)}
          onSave={(next) => {
            setOpen(false);
            if (next !== url) editor.updateBlock(id, { props: { url: next } } as never);
            const below = editor.getNextBlock(id);
            if (below) editor.setTextCursorPosition(below.id, "start");
            editor.focus();
          }}
        />
      )}
    </div>
  );
}

// ── Bookmark ──

function Card({ url }: { url: string }) {
  const preview = useLinkPreview(url);
  const [broken, setBroken] = useState(false);
  const read = preview === "loading" ? null : preview;
  return (
    <a className={`kv-bookmark${preview === "loading" ? " is-loading" : ""}`} href={url} target="_blank" rel="noreferrer" draggable={false}>
      {read?.image && !broken && (
        <span className="kv-bookmark-image">
          <img src={previewPicture(read, "image")} alt="" loading="lazy" draggable={false} onError={() => setBroken(true)} />
        </span>
      )}
      <span className="kv-bookmark-words">
        <SiteIcon url={url} size={20} />
        <span className="kv-bookmark-title">{read?.title || (preview === "loading" ? " " : hostOf(url))}</span>
        {preview === "loading" ? <span className="kv-bookmark-text"> </span> : read?.description && <span className="kv-bookmark-text">{read.description}</span>}
        <span className="kv-bookmark-address">{shortAddress(url)}</span>
      </span>
    </a>
  );
}

const linkText = (url: string, caption: string) => (
  <p>
    <a href={url}>{linkTitle(url)}</a>
    {caption && ` ${caption}`}
  </p>
);

export const Bookmark = createReactBlockSpec(
  {
    type: "bookmark",
    propSchema: { textColor: defaultProps.textColor, backgroundColor: defaultProps.backgroundColor, url: { default: "" }, caption: { default: "" } },
    content: "none",
  },
  {
    render: ({ block, editor }) => {
      const props: LinkBlockProps = { id: block.id, kind: "bookmark", url: block.props.url, caption: block.props.caption, editor: editor as unknown as Editor };
      return (
        <LinkBlock {...props}>
          <div className="kv-link-body">
            <Card url={props.url} />
            <Tools {...props} />
          </div>
        </LinkBlock>
      );
    },
    toExternalHTML: ({ block }) => linkText(block.props.url, block.props.caption),
  },
);

// ── Embed ──

function Frame({ embed, url, width, height, editable, onResize, children }: { embed: EmbedInfo; url: string; width: number; height: number; editable: boolean; onResize: (size: { width?: number; height?: number }) => void; children?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const { size, grips } = useResize(box, onResize);
  /** A post on X says how tall it is once it's drawn. */
  const [said, setSaid] = useState(0);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (embed.name !== "X") return;
    const heard = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.origin !== "https://platform.twitter.com") return;
      const call = (e.data as { "twttr.embed"?: { method?: string; params?: { height?: number }[] } } | null)?.["twttr.embed"];
      const tall = call?.method === "twttr.private.resize" ? Number(call.params?.[0]?.height) : 0;
      if (tall > 0) setSaid(Math.min(tall, 3000));
    };
    addEventListener("message", heard);
    return () => removeEventListener("message", heard);
  }, [embed.name]);

  const wide = size?.width ?? width;
  const tall = size?.height ?? (height || said || embed.height);
  const dark = document.documentElement.dataset.theme !== "light";
  // A short is a tall video: as wide as the page it would be taller than the screen.
  const most = embed.ratio && embed.ratio < 1 ? 340 : embed.name === "X" ? 550 : undefined;
  return (
    <div
      ref={box}
      className={`kv-embed${size ? " is-resizing" : ""}${loaded ? "" : " is-loading"}`}
      style={{ width: wide || undefined, maxWidth: wide ? "100%" : most, ...(embed.ratio ? { aspectRatio: embed.ratio } : { height: tall }) }}
    >
      <iframe
        ref={frame}
        src={embed.name === "X" && dark ? `${embed.src}&theme=dark` : embed.src}
        title={linkTitle(url)}
        loading="lazy"
        sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-presentation"
        allow="fullscreen; picture-in-picture; encrypted-media; clipboard-write; web-share"
        allowFullScreen
        referrerPolicy={embed.referrer ? "strict-origin-when-cross-origin" : "no-referrer"}
        onLoad={() => setLoaded(true)}
      />
      {children}
      {editable && grips(!embed.ratio)}
    </div>
  );
}

function EmbedView(props: LinkBlockProps & { width: number; height: number }) {
  const { id, url, editor } = props;
  const { offline } = useOffline();
  const preview = useLinkPreview(url);
  // Only on a page itself: an AI's answer being written, or a small preview, draws it again and again.
  const onPage = !!useContext(SyncedHostContext);
  const known = embedOf(url);
  const read = preview === "loading" ? null : preview;
  // Never this app within itself: a frame of the same site could reach into the page around it.
  const embed: EmbedInfo | null = known ?? (read?.embed && new URL(url).origin !== location.origin ? { name: hostOf(url), src: url, height: 480 } : null);
  if (embed && onPage && !offline)
    return (
      <Frame embed={embed} url={url} width={props.width} height={props.height} editable={editor.isEditable} onResize={(size) => editor.updateBlock(id, { props: size } as never)}>
        <Tools {...props} />
      </Frame>
    );
  return (
    <>
      <div className="kv-link-body">
        <Card url={url} />
        <Tools {...props} />
      </div>
      {onPage && preview !== "loading" && (
        <div className="kv-embed-note">{offline || !read ? "Shows here once you're connected." : `${hostOf(url)} doesn't let other pages show it, so here's a link to it.`}</div>
      )}
    </>
  );
}

export const Embed = createReactBlockSpec(
  {
    type: "embed",
    propSchema: {
      url: { default: "" },
      caption: { default: "" },
      /** In pixels; 0 is as wide as the page, and as tall as the site asks for. */
      width: { default: 0 },
      height: { default: 0 },
    },
    content: "none",
  },
  {
    render: ({ block, editor }) => {
      const { url, caption, width, height } = block.props;
      const props: LinkBlockProps = { id: block.id, kind: "embed", url, caption, editor: editor as unknown as Editor };
      return (
        <LinkBlock {...props}>
          <EmbedView {...props} width={width} height={height} />
        </LinkBlock>
      );
    },
    toExternalHTML: ({ block }) => linkText(block.props.url, block.props.caption),
  },
);

// ── Mention ──

/** "- Wikipedia" after a grey "Wikipedia" says it twice. */
const withoutSite = (title: string, site: string): string => {
  const end = title.length - site.length;
  if (!site || end < 1 || title.slice(end).toLowerCase() !== site.toLowerCase()) return title;
  return /^(.*\S)\s*[-–—|·:]\s*$/.exec(title.slice(0, end))?.[1] ?? title;
};

export const FORMS: { form: LinkForm; label: string }[] = [
  { form: "mention", label: "Mention" },
  { form: "bookmark", label: "Bookmark" },
  { form: "embed", label: "Embed" },
  { form: "url", label: "URL" },
];
/** The forms in the order they're offered: a video plays first. */
export const formsFor = (url: string): typeof FORMS =>
  isVideo(embedOf(url)) ? [FORMS[0]!, { form: "embed", label: "Embed video" }, FORMS[1]!, FORMS[3]!] : FORMS;

function HoverCard(props: { anchor: HTMLElement; url: string; onTurn?: (form: LinkForm) => void; onEnter: () => void; onLeave: () => void; onClose: () => void }) {
  const { anchor, url } = props;
  const ref = useRef<HTMLDivElement>(null);
  const pos = useAnchored(anchor, ref, 4);
  const preview = useLinkPreview(url);
  const [menu, setMenu] = useState(false);
  const [broken, setBroken] = useState(false);
  const read = preview === "loading" ? null : preview;
  const close = useRef(props.onClose);
  close.current = props.onClose;
  useEffect(() => {
    const away = (e: Event) => {
      if (!(e.target instanceof Node) || !ref.current?.contains(e.target)) close.current();
    };
    const types = ["pointerdown", "keydown", "wheel"];
    for (const type of types) document.addEventListener(type, away, { capture: true, passive: true });
    return () => {
      for (const type of types) document.removeEventListener(type, away, { capture: true });
    };
  }, []);
  return createPortal(
    <div ref={ref} className="kv-link-card" style={pos} onPointerEnter={props.onEnter} onPointerLeave={props.onLeave} onMouseDown={(e) => e.preventDefault()}>
      <a href={url} target="_blank" rel="noreferrer" onClick={props.onClose}>
        {read?.image && !broken && <img src={previewPicture(read, "image")} alt="" onError={() => setBroken(true)} />}
        <span className="kv-link-card-title">{preview === "loading" ? "Loading…" : read?.title || shortAddress(url)}</span>
        {read?.description && <span className="kv-link-card-text">{read.description}</span>}
      </a>
      <div className="kv-link-card-foot">
        <SiteIcon url={url} size={14} />
        <span>{hostOf(url)}</span>
        <button title="More" aria-label="More" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
          <Ellipsis size={16} strokeWidth={1.8} />
        </button>
      </div>
      {menu && (
        <div className="kv-link-card-menu">
          <button
            onClick={() => {
              copyText(url);
              props.onClose();
            }}
          >
            <Link2 size={16} strokeWidth={1.7} /> Copy link
          </button>
          {props.onTurn &&
            formsFor(url)
              .filter((f) => f.form !== "mention")
              .map((f) => (
                <button key={f.form} onClick={() => props.onTurn!(f.form)}>
                  {f.form === "bookmark" ? <BookmarkIcon size={16} strokeWidth={1.7} /> : f.form === "embed" ? <AppWindow size={16} strokeWidth={1.7} /> : <Globe size={16} strokeWidth={1.7} />}
                  Turn into {f.form === "url" ? "URL" : f.label.toLowerCase()}
                </button>
              ))}
        </div>
      )}
    </div>,
    document.body,
  );
}

export function LinkMentionView({ url, onTurn }: { url: string; onTurn?: (form: LinkForm) => void }) {
  const preview = useLinkPreview(url);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const soon = (run: () => void, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(run, ms);
  };
  const read = preview === "loading" ? null : preview;
  const site = read?.title ? read.site : "";
  return (
    <>
      <a
        className={`kv-mention kv-mention-link${read?.title ? "" : " is-plain"}`}
        href={url}
        target="_blank"
        rel="noreferrer"
        draggable={false}
        onPointerEnter={(e) => {
          const el = e.currentTarget;
          if (e.pointerType === "mouse" && !e.buttons) soon(() => el.isConnected && setAnchor(el), 350);
        }}
        onPointerLeave={() => soon(() => setAnchor(null), 200)}
        onClick={() => {
          clearTimeout(timer.current);
          setAnchor(null);
        }}
      >
        <SiteIcon url={url} size={16} />
        {site && <span className="kv-mention-site">{site}</span>}
        <span className="kv-mention-page-title">{read?.title ? withoutSite(read.title, site) : shortAddress(url)}</span>
      </a>
      {anchor && (
        <HoverCard
          anchor={anchor}
          url={url}
          onTurn={
            onTurn &&
            ((form) => {
              setAnchor(null);
              onTurn(form);
            })
          }
          onEnter={() => clearTimeout(timer.current)}
          onLeave={() => soon(() => setAnchor(null), 200)}
          onClose={() => {
            clearTimeout(timer.current);
            setAnchor(null);
          }}
        />
      )}
    </>
  );
}

export const LinkMention = createReactInlineContentSpec(
  { type: "linkMention", propSchema: { url: { default: "" } }, content: "none" },
  {
    render: ({ inlineContent, editor, getPos }) => {
      const { url } = inlineContent.props;
      const turn = (form: LinkForm) => {
        const from = getPos();
        if (from !== undefined) turnInline(editor as unknown as Editor, { from, to: from + 1, url }, form, true);
      };
      return <LinkMentionView url={url} onTurn={editor.isEditable ? turn : undefined} />;
    },
    toExternalHTML: ({ inlineContent }) => <a href={inlineContent.props.url}>{linkTitle(inlineContent.props.url)}</a>,
  },
);
