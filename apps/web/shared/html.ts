import { FRAME_SCRIPT } from "./htmlFrame.ts";

// ── HTML blocks ──────────────────────────────────────────────────────────────
// a page of HTML that runs inside a page (a calculator, a timer, a
// chart), written by an agent, pasted or uploaded. Its code is kept in the
// block, so it's there offline, in the page's versions and in its Markdown.
//
// It's someone else's program in the middle of a person's notes, so it runs
// shut in (`frameDocument`):
//   • in a sandboxed frame without an origin of its own: no cookies, no storage,
//     no way to the app around it, no pop-ups;
//   • under a policy that lets it load nothing, except from the sites the block
//     names and the person looking at it allowed;
//   • inside a second frame, whose policy stops it from sending itself to
//     another address with what it knows in it.
// What it may ask the app for, it asks with messages (htmlFrame.ts): the rows of
// the databases it names, once the person looking at it allowed that. The app
// answers for those only, and the server only with what that person may open.

/** The most code a block keeps: every device that opens the page gets it. */
export const MAX_HTML = 1_000_000;
export const HTML_HEIGHT = 500;

/** `cdn.example.com`, or null when it isn't a site's name. */
export function siteOf(address: string): string | null {
  const name = address.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/?#].*$/, "");
  return /^(?=.{4,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z][a-z0-9-]*[a-z0-9]$/.test(name) ? name : null;
}

/** The sites a block names, however an agent separated them. */
export const readSites = (written: unknown): string[] =>
  [...new Set(String(written ?? "").split(/[\s,]+/).map(siteOf).filter((s): s is string => !!s))].sort().slice(0, 20);
export const writeSites = (sites: string[]): string => readSites(sites.join(" ")).join(" ");
/** Google's fonts come from a second site, so allowing one is allowing both. */
export const withFonts = (sites: string[]): string[] => (sites.includes("fonts.googleapis.com") ? [...sites, "fonts.gstatic.com"] : sites);

const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** The databases a block names, apart by commas: ids, or titles that aren't looked up yet. An id wins over the title around it. */
export function readDatabases(written: unknown): string[] {
  const parts = String(written ?? "").split(",").map((p) => p.match(ID)?.map((id) => id.toLowerCase()) ?? [cleanName(p)]);
  return [...new Set(parts.flat().filter(Boolean))].slice(0, 10);
}

/** What the page itself says it uses, in `<meta name="kestra:reads" content="Tasks">` and the like. One that says nothing reads what its script opens by name: agents forget the tag. */
export function declaredIn(code: string): { network: string[]; reads: string[]; edits: string[] } {
  const said = (name: string) => {
    const tag = new RegExp(`<meta\\s[^>]*name=["']?kestra:${name}["']?[^>]*>`, "i").exec(code)?.[0] ?? "";
    return /content=(?:"([^"]*)"|'([^']*)')/i.exec(tag)?.slice(1).find((v) => v !== undefined) ?? "";
  };
  const [reads, edits] = [readDatabases(said("reads")), readDatabases(said("edits"))];
  const opened = reads.length || edits.length ? [] : [...code.matchAll(/\bkestra\.database\(\s*(["'])([^"'\n<>,]{1,200})\1\s*\)/g)].map((m) => m[2]);
  return { network: readSites(said("network")), reads: opened.length ? readDatabases(opened.join(",")) : reads, edits };
}

/** What it's called: the page's own title. */
export function htmlTitle(code: string): string {
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(code)?.[1] ?? "";
  const words: Record<string, string> = { amp: "&", lt: "", gt: "", quot: '"', "#39": "'", nbsp: " " };
  return cleanName(title.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, k: string) => words[k] ?? ""));
}
export const cleanName = (name: string): string => name.replace(/[<>\s]+/g, " ").trim().slice(0, 120);

export const looksLikeHtml = (text: string): boolean => /^\s*(<!doctype html|<!--|<(html|head|body|style|script|div|main|section|svg|h1|p|title|meta|link|table|canvas|form)[\s>])/i.test(text);

/** The page in what an AI answered: without a fence around it, or words before and after. */
export function htmlFrom(answer: string): string {
  const fenced = /```(?:html)?[^\n]*\n([\s\S]*?)(?:\n```\s*(?:\n[^`]*)?$|$)/i.exec(answer);
  let code = (fenced && looksLikeHtml(fenced[1]!) ? fenced[1]! : answer).trim();
  const start = code.search(/<!doctype html|<html[\s>]/i);
  if (start > 0) code = code.slice(start);
  const end = code.toLowerCase().lastIndexOf("</html>");
  return end > 0 ? code.slice(0, end + 7) : code;
}

function policyFor(sites: string[]): string {
  const from = withFonts(readSites(sites.join(" "))).map((s) => ` https://${s}`).join("");
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' blob:${from}`,
    `style-src 'unsafe-inline'${from}`,
    `img-src data: blob:${from}`,
    `font-src data:${from}`,
    `media-src data: blob:${from}`,
    `connect-src data: blob:${from}`,
    "worker-src blob:",
    "frame-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "upgrade-insecure-requests",
  ].join("; ");
}

const attribute = (s: string): string => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
/** Values in a script: never the end of it. */
const inScript = (v: unknown): string => JSON.stringify(v).replace(/</g, "\\u003c").replace(/[\u2028\u2029]/g, "");

export interface FrameLook {
  dark: boolean;
  /** The app's colors, as `--kestra-…`. */
  colors: Record<string, string>;
}

export interface FrameGiven {
  /** The sites it may load from. */
  sites: string[];
  look: FrameLook;
  /** The databases it may use, as `kestra.database()` finds them. */
  databases?: { id: string; title: string; edit: boolean }[];
  /** What it kept in localStorage last time. */
  kept?: Record<string, string>;
}

/** What goes in the outer frame's `srcdoc`. Both frames are sandboxed with FRAME_SANDBOX. */
export function frameDocument(code: string, { sites, look, databases, kept }: FrameGiven): string {
  // Its own <!doctype>, <html> and <head> still count after these.
  const inner = `<!doctype html><script>(${FRAME_SCRIPT})(${inScript({ look, databases: databases ?? [], kept: kept ?? {}, styled: usesLook(code) })})</script>${code}`;
  return (
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="${attribute(policyFor(sites))}">` +
    `<style>html{color-scheme:${look.dark ? "dark" : "light"}}html,body,iframe{display:block;margin:0;border:0;width:100%;height:100%;overflow:hidden}</style>` +
    `<iframe sandbox="${FRAME_SANDBOX}" allow="${FRAME_ALLOW}" title="HTML" srcdoc="${attribute(inner)}"></iframe>`
  );
}
/** Forms may run their scripts; the policy keeps them from being sent anywhere. */
export const FRAME_SANDBOX = "allow-scripts allow-forms";
export const FRAME_ALLOW = "clipboard-write *; autoplay *";

/** It's drawn with the app's colors, so it goes without a white sheet under it. */
export const usesLook = (code: string): boolean => /--kestra-/.test(code);
