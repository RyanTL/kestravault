import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";

// ── Fetching what a page links to ────────────────────────────────────────────
// Pictures an agent adds (imageIngest.ts) and link previews (linkPreviews.ts)
// are fetched by this server, which sits on a home network or a tailnet. So an
// address is only fetched when it's public: every name is looked up first, any
// private address refuses it, the connection goes to the address that was
// checked, and each redirect is checked again. Size, time and redirects are capped.

const FETCH_TIMEOUT_MS = 10_000;
/** For the whole answer: a site that sends a byte now and then would never go idle. */
const TOTAL_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 3;

export interface PublicResponse {
  status: number;
  location: string | null;
  body: Uint8Array;
  headers?: http.IncomingHttpHeaders;
}

export interface FetchWant {
  accept: string;
  maxBytes: number;
  /** Past the limit, stop reading and use what came; without it the fetch fails. */
  cut?: boolean;
  /** Send this as a POST instead of a GET. */
  post?: { body: string; headers: Record<string, string> };
}

export interface FetchDeps {
  /** Hostname → addresses. Defaults to DNS. An address that isn't public refuses the fetch. */
  lookup?: (hostname: string) => Promise<{ address: string }[]>;
  /** One GET that does not follow redirects. `address` is the public address to connect to. */
  fetch?: (url: URL, address: string, want?: FetchWant) => Promise<PublicResponse>;
}

const bareHost = (hostname: string): string =>
  hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;

/** IPv4 written as ::ffff:7f00:1 or ::ffff:127.0.0.1, else null. */
function ipv4FromMapped(ip: string): string | null {
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (dotted) return dotted[1]!;
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (!hex) return null;
  const hi = parseInt(hex[1]!, 16);
  const lo = parseInt(hex[2]!, 16);
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

function isBlockedIPv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const a = parts[0]!;
  const b = parts[1]!;
  const c = parts[2]!;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local, including the cloud metadata address
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier NAT
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function isBlockedIPv6(ip: string): boolean {
  if (ip === "::" || ip === "::1") return true;
  const first = ip.startsWith("::") ? 0 : parseInt(ip.split(":")[0] || "0", 16);
  if (!Number.isFinite(first)) return true;
  if (first >= 0xfc00 && first <= 0xfdff) return true; // unique local
  if (first >= 0xfe80 && first <= 0xfebf) return true; // link-local
  if (first >= 0xff00) return true; // multicast
  if (first < 0x2000 || first > 0x3fff) return true; // not global unicast
  if (ip === "2001:db8" || ip.startsWith("2001:db8:")) return true;
  return false;
}

/** True for loopback, private, link-local, metadata and other non-public addresses. */
export function isBlockedAddress(address: string): boolean {
  const ip = bareHost(address.trim()).toLowerCase();
  const mapped = ipv4FromMapped(ip);
  if (mapped) return isBlockedIPv4(mapped);
  if (isIP(ip) === 4) return isBlockedIPv4(ip);
  if (isIP(ip) === 6) return isBlockedIPv6(ip);
  return true;
}

function blockedName(hostname: string): boolean {
  const host = bareHost(hostname).toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host === "metadata.google.internal" || host === "metadata.google.com") return true;
  return false;
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

async function defaultLookup(hostname: string): Promise<{ address: string }[]> {
  return dnsLookup(hostname, { all: true, verbatim: true });
}

function publicHttpUrl(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("unsupported url");
  if (url.username || url.password) throw new Error("url has credentials");
  if (!url.hostname || blockedName(url.hostname)) throw new Error("blocked host");
  const host = bareHost(url.hostname);
  if (isIP(host) && isBlockedAddress(host)) throw new Error("blocked address");
  return url;
}

async function publicAddress(url: URL, deps: FetchDeps): Promise<string> {
  const host = bareHost(url.hostname);
  if (isIP(host)) return host;
  const records = await withTimeout((deps.lookup ?? defaultLookup)(host), FETCH_TIMEOUT_MS);
  const addresses = records.map((r) => r.address).filter(Boolean);
  // Any private address rejects the name, so a public record can't hide a loopback one.
  if (!addresses.length || addresses.some((address) => isBlockedAddress(address))) throw new Error("blocked address");
  return addresses[0]!;
}

const ANY: FetchWant = { accept: "*/*", maxBytes: 25 * 1024 * 1024 };

/**
 * GET `url` but connect to `address` (the address we already checked), so a
 * DNS change between the check and the connection can't point at a private host.
 */
export function fetchPinned(url: URL, address: string, want: FetchWant = ANY): Promise<PublicResponse> {
  const lib = url.protocol === "https:" ? https : http;
  const family = isIP(address) === 6 ? 6 : 4;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: want.post ? "POST" : "GET",
        headers: {
          Accept: want.accept,
          "User-Agent": "Mozilla/5.0 (compatible; KestraVault)",
          ...(want.post && { ...want.post.headers, "Content-Length": Buffer.byteLength(want.post.body) }),
        },
        lookup: (_hostname, options, callback) => {
          const cb = (typeof options === "function" ? options : callback) as (
            err: NodeJS.ErrnoException | null,
            address: string | { address: string; family: number }[],
            family?: number,
          ) => void;
          const all = typeof options === "object" && options !== null && "all" in options && Boolean(options.all);
          if (all) cb(null, [{ address, family }]);
          else cb(null, address, family);
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        const done = () =>
          resolve({
            status: res.statusCode ?? 0,
            location: res.headers.location ?? null,
            headers: res.headers,
            body: new Uint8Array(Buffer.concat(chunks).subarray(0, want.maxBytes)),
          });
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          chunks.push(chunk);
          if (total <= want.maxBytes) return;
          if (want.cut) done();
          else reject(new Error(`larger than ${Math.round(want.maxBytes / 1024 / 1024)} MB`));
          res.destroy();
        });
        res.on("end", done);
        res.on("error", reject);
      },
    );
    const late = () => req.destroy(new Error("timeout"));
    const timer = setTimeout(late, TOTAL_TIMEOUT_MS);
    req.setTimeout(FETCH_TIMEOUT_MS, late);
    req.on("close", () => clearTimeout(timer));
    req.on("error", reject);
    req.end(want.post?.body);
  });
}

/** GET a public http(s) address, following a few redirects. Throws for anything but a 2xx with a body. */
export async function fetchPublic(raw: string, want: FetchWant, deps: FetchDeps = {}): Promise<PublicResponse & { url: URL }> {
  let current = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const url = publicHttpUrl(current);
    const address = await publicAddress(url, deps);
    const res = await (deps.fetch ?? fetchPinned)(url, address, want);
    if (res.status >= 300 && res.status < 400) {
      if (!res.location || hop === MAX_REDIRECTS) throw new Error("redirect");
      current = new URL(res.location, url).href;
      continue;
    }
    if (res.status < 200 || res.status >= 300) throw new Error(`status ${res.status}`);
    if (!res.body.byteLength || res.body.byteLength > want.maxBytes) throw new Error("size");
    return { ...res, url };
  }
  throw new Error("redirect");
}

/** Hosts a webhook may reach though they aren't public (Home Assistant, n8n on the same network), from KV_WEBHOOK_HOSTS. */
const ownHosts = (): string[] => (process.env.KV_WEBHOOK_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);

/** POST to an address: a public one, or one the server's owner named. A redirect isn't followed. Returns the status. */
export async function postOut(raw: string, body: string, headers: Record<string, string>, deps: FetchDeps = {}): Promise<number> {
  const given = new URL(raw);
  const own = (given.protocol === "http:" || given.protocol === "https:") && ownHosts().includes(given.hostname.toLowerCase());
  const url = own ? given : publicHttpUrl(raw);
  const host = bareHost(url.hostname);
  const address = own ? (isIP(host) ? host : (await withTimeout((deps.lookup ?? defaultLookup)(host), FETCH_TIMEOUT_MS))[0]!.address) : await publicAddress(url, deps);
  return (await (deps.fetch ?? fetchPinned)(url, address, { accept: "*/*", maxBytes: 64 * 1024, cut: true, post: { body, headers } })).status;
}
