// ── Links to the outside ─────────────────────────────────────────────────────
// Three ways to show an address besides a plain link: a bookmark
// (a card), an embed (the site itself, in a frame) and a mention (its icon and
// title in a line of text). A page keeps only the address. What it leads to is
// read by the server (server/linkPreviews.ts) and kept there and on each device.

/** What an address leads to. */
export interface LinkPreview {
  /** Names its pictures: /api/link-previews/<id>/image and /icon. */
  id: string;
  title: string;
  description: string;
  /** Who made it or whose site it is, for the grey words before a mention's title. */
  site: string;
  image: boolean;
  icon: boolean;
  /** The site lets other pages show it in a frame. */
  embed: boolean;
}

/** An http(s) address and nothing else. */
export function webAddress(text: string): string | null {
  const url = text.trim();
  return /^https?:\/\/[^\s<>"]+$/i.test(url) && url.length <= 4000 && URL.canParse(url) ? url : null;
}

/** "example.com" of an address. */
export const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, "") : url);

/** An address as people read it: no scheme, no "www.", no slash at the end. */
export const shortAddress = (url: string): string => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");

// ── Embeds ───────────────────────────────────────────────────────────────────

export interface Embed {
  /** The site's name. */
  name: string;
  /** What goes in the frame. */
  src: string;
  /** Width over height, for a video: it grows and shrinks whole. */
  ratio?: number;
  /** How tall it starts, for the rest. */
  height?: number;
  /** The site only plays when it's told which site shows it. */
  referrer?: boolean;
}

const VIDEO = 16 / 9;

/** "1h2m3s", "95s" or "95" as seconds. */
function seconds(t: string | null): number {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(t ?? "");
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
}

type Read = (url: URL, path: string[]) => Omit<Embed, "name"> | null;

/** Sites whose links have another address made to be framed. */
const SITES: { name: string; host: RegExp; read: Read }[] = [
  {
    name: "YouTube",
    host: /^((www|m|music)\.)?youtube(-nocookie)?\.com$|^youtu\.be$/,
    read: (url, path) => {
      const list = url.searchParams.get("list");
      const id = url.hostname === "youtu.be" ? path[0] : ["shorts", "live", "embed", "v"].includes(path[0] ?? "") ? path[1] : url.searchParams.get("v");
      const extra = new URLSearchParams({ rel: "0" });
      if (list && /^[\w-]+$/.test(list)) extra.set("list", list);
      const start = seconds(url.searchParams.get("t") ?? url.searchParams.get("start"));
      if (start) extra.set("start", String(start));
      const ratio = path[0] === "shorts" ? 9 / 16 : VIDEO;
      if (id && /^[\w-]{11}$/.test(id)) return { src: `https://www.youtube-nocookie.com/embed/${id}?${extra}`, ratio, referrer: true };
      return path[0] === "playlist" && extra.has("list") ? { src: `https://www.youtube-nocookie.com/embed/videoseries?${extra}`, ratio, referrer: true } : null;
    },
  },
  {
    name: "Vimeo",
    host: /^((www|player)\.)?vimeo\.com$/,
    read: (_url, path) => {
      const at = path.findIndex((p) => /^\d{5,}$/.test(p));
      const key = /^[\da-f]{8,}$/.exec(path[at + 1] ?? "")?.[0];
      return at < 0 ? null : { src: `https://player.vimeo.com/video/${path[at]}${key ? `?h=${key}` : ""}`, ratio: VIDEO, referrer: true };
    },
  },
  { name: "Loom", host: /^(www\.)?loom\.com$/, read: (_url, [kind, id]) => (/^(share|embed)$/.test(kind ?? "") && id ? { src: `https://www.loom.com/embed/${id}`, ratio: VIDEO } : null) },
  { name: "TikTok", host: /^(www\.)?tiktok\.com$/, read: (_url, [, kind, id]) => (kind === "video" && id ? { src: `https://www.tiktok.com/embed/v2/${id}`, height: 740 } : null) },
  {
    name: "Figma",
    host: /^(www\.)?figma\.com$/,
    read: (url, [kind]) => {
      if (!/^(file|design|proto|board|slides|deck)$/.test(kind ?? "")) return null;
      const to = new URL(url.href);
      to.hostname = "embed.figma.com";
      to.pathname = to.pathname.replace(/^\/file\//, "/design/");
      to.searchParams.set("embed-host", "kestra");
      return { src: to.href, height: 450 };
    },
  },
  {
    name: "Google Maps",
    host: /^(maps|www)\.google\.[a-z.]+$|^google\.[a-z.]+$/,
    read: (url, path) => {
      if (path[0] !== "maps" && !url.hostname.startsWith("maps.")) return null;
      if (path[1] === "embed") return { src: url.href, height: 450 };
      const at = /@(-?[\d.]+),(-?[\d.]+)(?:,([\d.]+)z)?/.exec(url.pathname);
      const named = /\/(?:place|search)\/([^/@]+)/.exec(url.pathname)?.[1];
      const place = named ? decodeURIComponent(named.replace(/\+/g, " ")) : (url.searchParams.get("q") ?? url.searchParams.get("query"));
      if (!place && !at) return null;
      const to = new URLSearchParams({ q: place ?? `${at![1]},${at![2]}`, output: "embed" });
      if (at) to.set("ll", `${at[1]},${at[2]}`);
      if (at?.[3]) to.set("z", String(Math.round(Number(at[3]))));
      return { src: `https://maps.google.com/maps?${to}`, height: 450 };
    },
  },
  {
    name: "Google Drive",
    host: /^(docs|drive)\.google\.com$/,
    read: (url, path) => {
      const at = path.indexOf("d");
      const id = path[at + 1];
      if (at < 0 || !id) return null;
      const kind = path[0] === "a" ? path.at(at - 1) : path[0];
      if (kind === "forms") return { src: `https://docs.google.com/forms/${path.slice(1, at + 2 + (id === "e" ? 1 : 0)).join("/")}/viewform?embedded=true`, height: 600 };
      const key = url.searchParams.get("resourcekey");
      const rest = key ? `?resourcekey=${encodeURIComponent(key)}` : "";
      if (kind === "file") return { src: `https://drive.google.com/file/d/${id}/preview${rest}`, height: 480 };
      if (kind === "presentation") return { src: `https://docs.google.com/presentation/d/${id}/embed${rest}`, ratio: VIDEO };
      return kind === "document" || kind === "spreadsheets" ? { src: `https://docs.google.com/${kind}/d/${id}/preview${rest}`, height: 600 } : null;
    },
  },
  {
    name: "X",
    host: /^((www|mobile)\.)?(twitter|x)\.com$/,
    read: (_url, [, kind, id]) => (kind === "status" && /^\d+$/.test(id ?? "") ? { src: `https://platform.twitter.com/embed/Tweet.html?dnt=true&id=${id}`, height: 400 } : null),
  },
  { name: "Instagram", host: /^(www\.)?instagram\.com$/, read: (_url, [kind, id]) => (/^(p|reel|tv)$/.test(kind ?? "") && id ? { src: `https://www.instagram.com/${kind}/${id}/embed`, height: 640 } : null) },
  {
    name: "Spotify",
    host: /^open\.spotify\.com$/,
    read: (_url, path) => {
      const [kind, id] = path[0]?.startsWith("intl-") || path[0] === "embed" ? path.slice(1) : path;
      if (!/^(track|album|playlist|artist|episode|show)$/.test(kind ?? "") || !id) return null;
      return { src: `https://open.spotify.com/embed/${kind}/${id}`, height: 352 };
    },
  },
  { name: "SoundCloud", host: /^((www|m)\.)?soundcloud\.com$/, read: (url, path) => (path.length > 1 ? { src: `https://w.soundcloud.com/player/?url=${encodeURIComponent(`https://soundcloud.com/${path.join("/")}${url.search}`)}`, height: 166 } : null) },
  { name: "Apple Music", host: /^(music|podcasts)\.apple\.com$/, read: (url, path) => (path.length > 2 ? { src: `https://embed.${url.hostname}${url.pathname}${url.search}`, height: url.searchParams.has("i") ? 175 : 450 } : null) },
  { name: "CodePen", host: /^codepen\.io$/, read: (_url, path) => {
      const at = path.findIndex((p) => /^(pen|details|full|embed)$/.test(p));
      return at > 0 && path[at + 1] ? { src: `https://codepen.io/${path.slice(0, at).join("/")}/embed/${path[at + 1]}?default-tab=result`, height: 400 } : null;
    } },
  { name: "CodeSandbox", host: /^codesandbox\.io$/, read: (_url, path) => {
      const id = /^(s|embed)$/.test(path[0] ?? "") ? path[1] : path[0] === "p" ? path[2] : undefined;
      return id ? { src: `https://codesandbox.io/embed/${id}`, height: 500 } : null;
    } },
  { name: "Miro", host: /^(www\.)?miro\.com$/, read: (_url, [app, kind, id]) => (app === "app" && /^(board|live-embed)$/.test(kind ?? "") && id ? { src: `https://miro.com/app/live-embed/${id}/`, height: 450 } : null) },
  { name: "Whimsical", host: /^(www\.)?whimsical\.com$/, read: (_url, path) => {
      const id = /([A-Za-z\d]{16,})$/.exec(path.at(-1) ?? "")?.[1];
      return id ? { src: `https://whimsical.com/embed/${id}`, height: 450 } : null;
    } },
  { name: "Airtable", host: /^(www\.)?airtable\.com$/, read: (_url, path) => {
      const id = path.find((p) => p.startsWith("shr"));
      return id ? { src: `https://airtable.com/embed/${id}`, height: 533 } : null;
    } },
  { name: "Typeform", host: /^[\w-]+\.typeform\.com$/, read: (url, [kind, id]) => (kind === "to" && id ? { src: `${url.origin}/to/${id}`, height: 500 } : null) },
];

/** What to put in a frame for a link to one of the sites above; null for any other. */
export function embedOf(address: string): Embed | null {
  if (!webAddress(address)) return null;
  const url = new URL(address);
  if (url.port || url.username) return null;
  const site = SITES.find((s) => s.host.test(url.hostname));
  try {
    const found = site?.read(url, url.pathname.split("/").filter(Boolean));
    return found ? { name: site!.name, ...found } : null;
  } catch {
    return null; // a % that isn't one
  }
}

/** A site you go to for one video: YouTube, Vimeo, Loom. */
export const isVideo = (embed: Embed | null): boolean => embed?.ratio !== undefined && embed.name !== "Google Drive";
