import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { EmojiMartData } from "@emoji-mart/data";
import {
  Apple,
  Car,
  Clock,
  Flag,
  Hash,
  Lightbulb,
  Leaf,
  Shuffle,
  Smile,
  Volleyball,
  Search,
} from "lucide-react";
import { ICON_COLORS, LucideByName, lucideIcon, parseIcon, useIcons } from "./PageIcon";

// workspace icon picker: every Unicode emoji (search by name/keyword, skin
// tones, categories) and every Lucide icon in a choice of colours.

type Tab = "emoji" | "icons";

const CATEGORY_META: Record<string, { label: string; icon: ReactNode }> = {
  people: { label: "People", icon: <Smile size={16} /> },
  nature: { label: "Animals & nature", icon: <Leaf size={16} /> },
  foods: { label: "Food & drink", icon: <Apple size={16} /> },
  activity: { label: "Activity", icon: <Volleyball size={16} /> },
  places: { label: "Travel & places", icon: <Car size={16} /> },
  objects: { label: "Objects", icon: <Lightbulb size={16} /> },
  symbols: { label: "Symbols", icon: <Hash size={16} /> },
  flags: { label: "Flags", icon: <Flag size={16} /> },
};

const SKIN_TONES = ["✋", "✋🏻", "✋🏼", "✋🏽", "✋🏾", "✋🏿"];
const RECENT_KEY = "kv:icon-recent";
const TONE_KEY = "kv:emoji-tone";
const COLOR_KEY = "kv:icon-color";
const PAGE = 240; // grid items rendered per scroll step

function readLocal<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeLocal(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode: recents just don't stick */
  }
}

let emojiData: EmojiMartData | null = null;
function useEmojiData() {
  const [data, setData] = useState(emojiData);
  useEffect(() => {
    if (!data) void import("@emoji-mart/data").then((m) => setData((emojiData = m.default as EmojiMartData)));
  }, [data]);
  return data;
}

// "ArrowDown01" → "arrow down 0 1", for matching search words against names.
const words = (pascal: string) =>
  pascal
    .replace(/([a-z])([A-Z0-9])/g, "$1 $2")
    .replace(/([0-9])([A-Za-z])/g, "$1 $2")
    .toLowerCase();

export function EmojiPicker(props: {
  anchor: { top: number; left: number };
  /** For a reaction: emoji only, and nothing to remove. */
  reaction?: boolean;
  onPick: (icon: string | null) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<Tab>("emoji");
  const [q, setQ] = useState("");
  const [tone, setTone] = useState<number>(() => readLocal(TONE_KEY, 0));
  const [toneOpen, setToneOpen] = useState(false);
  const [color, setColor] = useState<string>(() => readLocal(COLOR_KEY, "default"));
  const [recent, setRecent] = useState<string[]>(() => readLocal(RECENT_KEY, []));
  const [limit, setLimit] = useState(PAGE);
  const data = useEmojiData();
  const icons = useIcons(tab === "icons");

  const { onClose } = props;
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("mousedown", onDown, true);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("mousedown", onDown, true);
      removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  useEffect(() => {
    searchRef.current?.focus();
    scrollRef.current?.scrollTo({ top: 0 });
    setLimit(PAGE);
  }, [tab, q]);

  const pick = (icon: string) => {
    const next = [icon, ...recent.filter((r) => r !== icon)].slice(0, 36);
    writeLocal(RECENT_KEY, next);
    setRecent(next);
    props.onPick(icon);
  };

  const native = (id: string) => {
    const e = data?.emojis[id];
    if (!e) return null;
    return (e.skins[tone] ?? e.skins[0])?.native ?? null;
  };

  // Emoji sections: recents, then each category; a search flattens to one list.
  const emojiSections = useMemo(() => {
    if (!data) return [];
    const query = q.trim().toLowerCase();
    if (query) {
      const terms = query.split(/\s+/);
      const first = terms[0] ?? "";
      const hits = Object.values(data.emojis).filter((e) => {
        const hay = `${e.id} ${e.name.toLowerCase()} ${e.keywords.join(" ")}`;
        return terms.every((t) => hay.includes(t));
      });
      // Name matches first, then keyword-only matches.
      hits.sort((a, b) => Number(!a.name.toLowerCase().includes(first)) - Number(!b.name.toLowerCase().includes(first)));
      return [{ id: "results", label: hits.length ? "Results" : "No results", ids: hits.map((e) => e.id) }];
    }
    const recentIds = recent
      .filter((r) => !parseIcon(r))
      .map((r) => Object.values(data.emojis).find((e) => e.skins.some((s) => s.native === r))?.id)
      .filter((id): id is string => !!id);
    return [
      ...(recentIds.length ? [{ id: "recent", label: "Recent", ids: recentIds.slice(0, 24) }] : []),
      ...data.categories.map((c) => ({ id: c.id, label: CATEGORY_META[c.id]?.label ?? c.id, ids: c.emojis })),
    ];
  }, [data, q, recent]);

  const iconSections = useMemo(() => {
    if (!icons) return [];
    const names = Object.keys(icons);
    const query = q.trim().toLowerCase();
    if (query) {
      const terms = query.split(/\s+/);
      const first = terms[0] ?? "";
      const hits = names.filter((n) => {
        const w = words(n);
        return terms.every((t) => w.includes(t));
      });
      hits.sort((a, b) => Number(!words(a).startsWith(first)) - Number(!words(b).startsWith(first)));
      return [{ id: "results", label: hits.length ? "Results" : "No results", ids: hits }];
    }
    const recentNames = recent
      .map(parseIcon)
      .filter((p): p is { name: string; color: string } => !!p && p.name in icons)
      .map((p) => p.name);
    return [
      ...(recentNames.length ? [{ id: "recent", label: "Recent", ids: [...new Set(recentNames)].slice(0, 24) }] : []),
      { id: "all", label: "Icons", ids: names },
    ];
  }, [icons, q, recent]);

  const sections = tab === "emoji" ? emojiSections : iconSections;

  // Render incrementally: thousands of items at once makes opening sluggish.
  let budget = limit;
  const shown = sections.map((s) => {
    const ids = s.ids.slice(0, Math.max(0, budget));
    budget -= ids.length;
    return { ...s, ids };
  });
  const total = sections.reduce((n, s) => n + s.ids.length, 0);

  const [jump, setJump] = useState<string | null>(null);
  const jumpTo = (id: string) => {
    // Make sure everything up to and including that category is rendered,
    // then scroll once it's on screen (the effect below).
    let need = 0;
    for (const s of sections) {
      need += s.ids.length;
      if (s.id === id) break;
    }
    setLimit((l) => Math.max(l, need));
    setJump(id);
  };
  useEffect(() => {
    if (!jump) return;
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-section="${jump}"]`);
    if (el && scrollRef.current) scrollRef.current.scrollTo({ top: el.offsetTop });
    setJump(null);
  }, [jump, limit]);

  const random = () => {
    if (tab === "emoji" && data) {
      const all = data.categories.flatMap((c) => c.emojis);
      const n = native(all[Math.floor(Math.random() * all.length)] ?? "");
      if (n) pick(n);
    } else if (icons) {
      const names = Object.keys(icons);
      const name = names[Math.floor(Math.random() * names.length)];
      if (name) pick(lucideIcon(name, color));
    }
  };

  const left = Math.max(8, Math.min(props.anchor.left, innerWidth - 420));
  const top = Math.max(8, Math.min(props.anchor.top, innerHeight - 440));

  return (
    <div className="popover emoji-picker" ref={ref} style={{ top, left }}>
      {!props.reaction && (
      <div className="emoji-tabs">
        <button className={tab === "emoji" ? "is-on" : ""} onClick={() => setTab("emoji")}>
          Emoji
        </button>
        <button className={tab === "icons" ? "is-on" : ""} onClick={() => setTab("icons")}>
          Icons
        </button>
        <span style={{ flex: 1 }} />
        <button className="emoji-remove" onClick={() => props.onPick(null)}>
          Remove
        </button>
      </div>
      )}

      <div className="emoji-toolbar">
        <label className="emoji-search">
          <Search size={14} />
          <input
            ref={searchRef}
            value={q}
            placeholder="Filter…"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              const first = shown.find((s) => s.ids.length)?.ids[0];
              if (!first) return;
              if (tab === "emoji") {
                const n = native(first);
                if (n) pick(n);
              } else pick(lucideIcon(first, color));
            }}
          />
        </label>
        <button className="emoji-tool" title="Random" onClick={random}>
          <Shuffle size={16} />
        </button>
        {tab === "emoji" ? (
          <div className="emoji-tone-wrap">
            <button className="emoji-tool emoji-tone" title="Skin tone" onClick={() => setToneOpen((o) => !o)}>
              {SKIN_TONES[tone]}
            </button>
            {toneOpen && (
              <div className="emoji-tone-menu">
                {SKIN_TONES.map((t, i) => (
                  <button
                    key={t}
                    className={i === tone ? "is-on" : ""}
                    onClick={() => {
                      setTone(i);
                      writeLocal(TONE_KEY, i);
                      setToneOpen(false);
                    }}
                  >
                    {t}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </div>

      {tab === "icons" && (
        <div className="icon-colors">
          {ICON_COLORS.map((c) => (
            <button
              key={c.id}
              title={c.label}
              className={`icon-color${c.id === color ? " is-on" : ""}`}
              style={{ background: c.hex ?? "var(--text)" }}
              onClick={() => {
                setColor(c.id);
                writeLocal(COLOR_KEY, c.id);
              }}
            />
          ))}
        </div>
      )}

      <div
        className="emoji-scroll"
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (limit < total && el.scrollTop + el.clientHeight > el.scrollHeight - 300) setLimit((l) => l + PAGE);
        }}
      >
        {!(tab === "emoji" ? data : icons) && <div className="emoji-empty">Loading…</div>}
        {shown.map((s) =>
          s.ids.length || s.label === "No results" ? (
            <section key={s.id} data-section={s.id}>
              <div className="emoji-section">{s.label}</div>
              <div className={`emoji-grid${tab === "icons" ? " is-icons" : ""}`}>
                {tab === "emoji"
                  ? s.ids.map((id) => {
                      const n = native(id);
                      return n ? (
                        <button key={id} title={data?.emojis[id]?.name} onClick={() => pick(n)}>
                          {n}
                        </button>
                      ) : null;
                    })
                  : s.ids.map((name) => (
                      <button key={name} title={words(name)} onClick={() => pick(lucideIcon(name, color))}>
                        <LucideByName name={name} color={color} size={20} />
                      </button>
                    ))}
              </div>
            </section>
          ) : null,
        )}
      </div>

      {tab === "emoji" && !q.trim() && data && (
        <div className="emoji-cats">
          {recent.some((r) => !parseIcon(r)) && (
            <button title="Recent" onClick={() => jumpTo("recent")}>
              <Clock size={16} />
            </button>
          )}
          {data.categories.map((c) => (
            <button key={c.id} title={CATEGORY_META[c.id]?.label ?? c.id} onClick={() => jumpTo(c.id)}>
              {CATEGORY_META[c.id]?.icon ?? <Smile size={16} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

