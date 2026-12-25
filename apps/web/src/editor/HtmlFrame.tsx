import { useEffect, useMemo, useRef, useState } from "react";
import { FRAME_ALLOW, FRAME_SANDBOX, HTML_HEIGHT, frameDocument, siteOf, type FrameLook } from "../../shared/html.ts";
import { api } from "../api";
import { getDirectory, useDirectory } from "../directory";
import { idbGet, idbSet } from "../offline/db";

// ── An HTML block's page, running ────────────────────────────────────────────
// Two sandboxed frames, one in the other (shared/html.ts says why). The block's
// page can only send messages, which are read here: how tall it is, what it
// stored, what stopped it, and what it asks the app for: only of the databases
// it was given, whatever it says.

export interface FrameSays {
  /** Something in its code went wrong. */
  onError: (message: string) => void;
  /** It wanted to load from a site it isn't allowed to. */
  onBlocked: (site: string) => void;
  /** A link in it was clicked. */
  onLink: (address: string) => void;
  onEscape: () => void;
}

/** A database it may use: `edit` when it may change it too. */
export interface Given {
  id: string;
  title: string;
  edit: boolean;
}

interface Kept {
  items: Record<string, string>;
  height: number;
}
const keptKey = (blockId: string) => `html:${blockId}`;
const MAX_KEPT = 200_000;
const MIN_HEIGHT = 48;
const MAX_ASKS = 300;

function lookOf(theme: "light" | "dark"): FrameLook {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  const dark = theme === "dark";
  return {
    dark,
    colors: {
      bg: v("--bg"),
      text: v("--text"),
      dim: v("--text-dim"),
      faint: v("--text-faint"),
      soft: v("--bg-hover"),
      border: v("--border"),
      accent: v("--accent"),
      "on-accent": dark ? "#191919" : "#ffffff",
      blue: dark ? "#5e9fe8" : "#2383e2",
      green: dark ? "#5fb384" : "#448361",
      orange: dark ? "#d9904f" : "#d9730d",
      red: dark ? "#e06c66" : "#d44c47",
      purple: dark ? "#a88bd4" : "#9065b0",
      font: v("--font-ui"),
      mono: v("--font-mono"),
    },
  };
}

export function HtmlFrame({ id, code, name, sites, databases, theme, height, focused, says }: { id: string; code: string; name: string; sites: string[]; databases: Given[]; theme: "light" | "dark"; /** Null when it's as tall as what it's in. */ height: number | null; focused: boolean; says: FrameSays }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [kept, setKept] = useState<Kept | null>(null);
  const [tall, setTall] = useState<number | null>(null);
  const latest = useRef(says);
  latest.current = says;
  const now = useRef<Kept>({ items: {}, height: 0 });

  useEffect(() => {
    let gone = false;
    void idbGet<Kept>(keptKey(id))
      .catch(() => undefined)
      .then((k) => {
        if (gone) return;
        now.current = k ?? { items: {}, height: 0 };
        setKept(now.current);
      });
    return () => void (gone = true);
  }, [id]);

  const look = useRef(theme);
  look.current = theme;
  const allowed = sites.join(" ");
  const given = JSON.stringify(databases);
  const mayUse = useRef(databases);
  mayUse.current = databases;
  // Made again only for new code or access: that starts it over. A new theme is only told.
  const page = useMemo(
    () => (kept ? frameDocument(code, { sites: allowed ? allowed.split(" ") : [], databases: JSON.parse(given) as Given[], look: lookOf(look.current), kept: now.current.items }) : null),
    [code, allowed, given, kept],
  );
  const inside = (): Window | undefined => {
    try {
      return frame.current?.contentWindow?.[0];
    } catch {
      return undefined; // it's still starting
    }
  };
  useEffect(() => inside()?.postMessage({ kestra: "look", look: lookOf(theme) }, "*"), [theme]);

  // Any change to a database it uses, here or elsewhere.
  const { ws } = useDirectory();
  const versions = databases.map((d) => `${d.id}:${ws?.dbVersion[d.id] ?? 0}`).join(" ");
  const told = useRef(versions);
  useEffect(() => {
    const before = new Set(told.current.split(" "));
    told.current = versions;
    for (const v of versions.split(" ")) if (v && !before.has(v)) inside()?.postMessage({ kestra: "changed", database: v.split(":")[0] }, "*");
  }, [versions]);

  useEffect(() => {
    let lately = 0;
    const calm = setInterval(() => (lately = 0), 60_000);
    const answer = async (said: { [k: string]: unknown }) => {
      const reply = (more: object) => inside()?.postMessage({ kestra: "answer", n: said.n, ...more }, "*");
      const database = mayUse.current.find((d) => d.id === said.database);
      if (!database) return reply({ error: "This block has no access to that database." });
      if (!database.edit && said.op !== "info" && said.op !== "rows") return reply({ error: `This block may only read "${database.title}". Name it in kestra:edits to change it.` });
      if (++lately > MAX_ASKS) return reply({ error: "That's too many requests in a minute." });
      try {
        reply({ value: (await api.post<{ value: unknown }>("/api/html-data", { op: said.op, database: database.id, args: said.args })).value });
      } catch (err) {
        reply({ error: (err as Error).message });
      }
    };
    const keep = (next: Partial<Kept>) => {
      now.current = { ...now.current, ...next };
      void idbSet(keptKey(id), now.current).catch(() => undefined);
    };
    const heard = (e: MessageEvent) => {
      if (!e.source || e.source !== inside()) return;
      const said = e.data as { kestra?: string; [k: string]: unknown } | null;
      switch (said?.kestra) {
        case "ready":
          // The theme may have changed while it was starting.
          return inside()?.postMessage({ kestra: "look", look: lookOf(look.current) }, "*");
        case "height": {
          const h = Math.round(Number(said.height));
          if (!Number.isFinite(h)) return;
          const fits = Math.min(HTML_HEIGHT, Math.max(MIN_HEIGHT, h));
          setTall(fits);
          if (fits !== now.current.height) keep({ height: fits });
          return;
        }
        case "keep": {
          const items = said.items;
          if (!items || typeof items !== "object" || JSON.stringify(items).length > MAX_KEPT) return;
          return keep({ items: Object.fromEntries(Object.entries(items).map(([k, v]) => [k, String(v)])) });
        }
        case "error":
          return latest.current.onError(String(said.message).slice(0, 300));
        case "blocked": {
          const site = siteOf(String(said.address));
          if (site && site !== location.hostname) latest.current.onBlocked(site);
          return;
        }
        case "link":
          return latest.current.onLink(String(said.address));
        case "ask":
          return void answer(said);
        case "open": {
          const page = getDirectory().pages.get(String(said.page));
          if (page && mayUse.current.some((d) => d.id === page.parentId)) getDirectory().navigate(`/p/${page.id}`);
          return;
        }
        case "escape":
          return latest.current.onEscape();
      }
    };
    addEventListener("message", heard);
    return () => {
      clearInterval(calm);
      removeEventListener("message", heard);
    };
  }, [id]);

  useEffect(() => {
    // The page itself, not the frame around it: keys go there, and Escape comes back.
    if (focused) inside()?.focus();
  }, [focused]);

  const px = height === null ? "100%" : height || tall || kept?.height || HTML_HEIGHT;
  return (
    <iframe
      ref={frame}
      className="kv-html-page"
      style={{ height: px }}
      title={name || "HTML"}
      sandbox={FRAME_SANDBOX}
      allow={FRAME_ALLOW}
      referrerPolicy="no-referrer"
      srcDoc={page ?? undefined}
    />
  );
}
