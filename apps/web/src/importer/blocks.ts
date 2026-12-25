// ── Import block vocabulary ──────────────────────────────────────────────────
// Importers (HTML/Markdown/ZIP archives and device backups) emit BlockNote
// blocks in this loose shape, which the editor schema then validates.
// Colors map to the editor's standard palette (gray … red, plus "_background"
// variants).

export type Styles = {
  bold?: true;
  italic?: true;
  underline?: true;
  strike?: true;
  code?: true;
  textColor?: string;
  backgroundColor?: string;
};
export type InlineText = { type: "text"; text: string; styles: Styles };
/** An @-mention (src/editor/Mention.tsx): a date, or in an export a page that came with it or a member with the same name. */
export type InlineMention = { type: "mention"; props: { kind: "date" | "page" | "user"; id: string; date: string } };
/** A mention of a page elsewhere: its address. */
export type InlineLinkMention = { type: "linkMention"; props: { url: string } };
export type InlineEquation = { type: "inlineEquation"; props: { expression: string } };
export type Inline = InlineText | { type: "link"; href: string; content: InlineText[] } | InlineMention | InlineEquation | InlineLinkMention;

export const isAtom = (i: Inline): i is InlineMention | InlineEquation | InlineLinkMention => i.type === "mention" || i.type === "inlineEquation" || i.type === "linkMention";

export interface ImportBlock {
  type: string;
  props?: Record<string, string | number | boolean>;
  content?: Inline[] | string | { type: "tableContent"; headerRows?: number; headerCols?: number; rows: { cells: (Inline[] | { type: "tableCell"; content: Inline[]; props: { rowspan?: number; colspan?: number; backgroundColor?: string; textColor?: string } })[] }[] };
  children?: ImportBlock[];
}

/** Multi-column layout (editor/columns.ts): `ratio` in any unit, equal when missing. One column, or nested columns, flatten to their blocks. */
export function columnBlocks(columns: { ratio: number; blocks: ImportBlock[] }[]): ImportBlock[] {
  const flat = (blocks: ImportBlock[]): ImportBlock[] => blocks.flatMap((b) => (b.type === "columnList" ? (b.children ?? []).flatMap((c) => c.children ?? []) : [b]));
  const kept = columns.map((c) => ({ ...c, blocks: flat(c.blocks) })).filter((c) => c.blocks.length);
  if (kept.length < 2) return kept[0]?.blocks ?? [];
  const known = kept.every((c) => c.ratio > 0);
  const total = kept.reduce((sum, c) => sum + c.ratio, 0);
  return [
    {
      type: "columnList",
      children: kept.map((c) => ({
        type: "column",
        props: { width: known ? Math.round(((c.ratio * kept.length) / total) * 1000) / 1000 : 1 },
        children: c.blocks,
      })),
    },
  ];
}

/** Bookmark, embed, or video block for a URL. An embed only renders where supported (LinkBlocks.tsx), so no check is needed here. */
export function linkBlock(type: string, url: string, caption: string, props: Record<string, string | number | undefined>): ImportBlock {
  if (/\.(mp4|mov|webm)(\?|$)/i.test(url)) return { type: "video", props: { url, caption } };
  const { textColor, backgroundColor, width } = props;
  const colors = { ...(textColor ? { textColor } : {}), ...(backgroundColor ? { backgroundColor } : {}) };
  return type === "bookmark" ? { type, props: { ...colors, url, caption } } : { type: "embed", props: { ...(width ? { width } : {}), url, caption } };
}

/** A table's cell: one merged over several places, or with a color, says so. */
export function cellOf<T>(content: T[], props: { rowspan?: number; colspan?: number; textColor?: string; backgroundColor?: string }) {
  const plain = (props.rowspan ?? 1) <= 1 && (props.colspan ?? 1) <= 1 && !props.textColor && !props.backgroundColor;
  return plain ? content : { type: "tableCell" as const, content, props };
}

const COLORS = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"];

/** "red" → text color, "red_background" → background color; "default" and unknown → nothing. */
export function blockColor(color: string | null | undefined): { textColor?: string; backgroundColor?: string } {
  if (!color) return {};
  const m = /^(\w+?)(?:_background|_bg)?$/.exec(color);
  const name = m?.[1] === "lightgray" ? "gray" : m?.[1];
  if (!name || !COLORS.includes(name)) return {};
  return /_(background|bg)$/.test(color) ? { backgroundColor: name } : { textColor: name };
}

/** Option colors a database cell can have here (shared/dbschema.ts OPTION_COLORS). */
export function optionColor(color: string | null | undefined): string {
  const name = color === "lightgray" ? "gray" : color;
  return name && (COLORS.includes(name) || name === "default") ? name : "default";
}

// Map common SVG icon names ("/icons/briefcase_gray.svg") to matching Lucide
// icons in that color. Most names match directly; aliases cover the rest.
const ICON_ALIASES: Record<string, string> = {
  city: "Building2",
  building: "Building2",
  friends: "Users",
  people: "Users",
  user: "User",
  drafts: "NotebookPen",
  checklist: "ListChecks",
  "checkmark-square": "SquareCheck",
  checkmark: "Check",
  hashtag: "Hash",
  "playback-next": "SkipForward",
  "playback-play": "Play",
  "map-pin-alternate": "MapPin",
  "map-pin": "MapPin",
  document: "FileText",
  "document-text": "FileText",
  notebook: "NotebookText",
  "light-bulb": "Lightbulb",
  lightbulb: "Lightbulb",
  bookmark: "Bookmark",
  "bookmark-outline": "Bookmark",
  "clock-alternate": "Clock",
  clock: "Clock",
  "calendar-month": "CalendarDays",
  "calendar-day": "Calendar",
  "arrow-right-line": "ArrowRight",
  "chart-line": "ChartLine",
  "chart-pie": "ChartPie",
  "chart-bar": "ChartBar",
  "graduate-cap": "GraduationCap",
  "home-alternate": "House",
  home: "House",
  "sparkles-alternate": "Sparkles",
  "target-alternate": "Target",
  "cursor-click": "MousePointerClick",
  megaphone: "Megaphone",
  "computer-chip": "Cpu",
  "info-alternate": "Info",
  "warning-alternate": "TriangleAlert",
  "help-alternate": "CircleHelp",
  "dollar-sign": "DollarSign",
  money: "Banknote",
  "credit-card": "CreditCard",
  "thumbs-up": "ThumbsUp",
  "add-user": "UserPlus",
  "send-to": "Send",
  inbox: "Inbox",
  "row-stack": "Rows3",
  database: "Database",
  "grid-square": "LayoutGrid",
  "grid-wide-six": "LayoutGrid",
  "grid-square-four": "LayoutGrid",
  "grid": "Grid3x3",
  "movie-clapboard-play": "Clapperboard",
  "movie-clapboard": "Clapperboard",
  "movie": "Film",
  "film": "Film",
  "branch": "GitBranch",
  "git-branch": "GitBranch",
  "copy": "Copy",
  "user-circle": "CircleUser",
  "user-group": "Users",
  "group": "Users",
  "bullseye": "Target",
  "bullseye-arrow": "Target",
  "target": "Target",
  "compass": "Compass",
  "book-closed": "Book",
  "book-open": "BookOpen",
  "book": "Book",
  "books": "Library",
  "library": "Library",
  "mathematics": "Sigma",
  "math": "Sigma",
  "calculator": "Calculator",
  "chart-trend-up": "TrendingUp",
  "trend-up": "TrendingUp",
  "graph": "ChartLine",
  "description": "AlignLeft",
  "text-align-left": "AlignLeft",
  "arrow-northeast": "ArrowUpRight",
  "phone-call": "Phone",
  "envelope": "Mail",
  "envelope-open": "MailOpen",
  "chat-bubble": "MessageCircle",
  "chat": "MessageSquare",
  "comment": "MessageSquare",
  "world": "Globe",
  "location": "MapPin",
  "pushpin": "Pin",
  "gear": "Settings",
  "cog": "Settings",
  "tools": "Wrench",
  "storefront": "Store",
  "bank": "Landmark",
  "invoice": "Receipt",
  "photo": "Image",
  "picture": "Image",
  "microphone": "Mic",
  "video-camera": "Video",
  "tree": "TreePine",
  "plant": "Sprout",
  "fire": "Flame",
  "lightning": "Zap",
  "bolt": "Zap",
  "airplane": "Plane",
  "bicycle": "Bike",
  "train": "TrainFront",
  "globe-americas": "Earth",
  "run": "PersonStanding",
  "running": "PersonStanding",
  "food": "Utensils",
  "paw": "PawPrint",
  "pawprint": "PawPrint",
  "pen": "PenLine",
  "edit": "Pencil",
  "note": "StickyNote",
  "list-bullet": "List",
  "list-numbered": "ListOrdered",
  "checkbox": "SquareCheck",
  "checkmark-circle": "CircleCheck",
  "check-circle": "CircleCheck",
  "x-circle": "CircleX",
  "question-mark": "CircleHelp",
  "help": "CircleHelp",
  "warning": "TriangleAlert",
  "alert": "TriangleAlert",
  "page": "FileText",
  "document-blank": "File",
  "announcement": "Megaphone",
  "attachment": "Paperclip",
  "magnifying-glass": "Search",
  "stopwatch": "Timer",
  "alarm": "AlarmClock",
  "refresh": "RefreshCw",
  "magic-wand": "WandSparkles",
  "robot": "Bot",
  "idea": "Lightbulb",
  "paint-brush": "Paintbrush",
  "stack": "Layers",
  "computer": "Monitor",
  "desktop": "Monitor",
  "mobile": "Smartphone",
  "chip": "Cpu",
  "share": "Share2",
  "trash": "Trash2",
  "smiley": "Smile",
  "face": "Smile",
  "diamond": "Gem",
  "flask": "FlaskConical",
  "planet": "Orbit",
  "office": "Building",
  "house": "House",
  "kanban": "SquareKanban",
  "board": "SquareKanban",
  "timeline": "ChartGantt",
  "gantt": "ChartGantt",
  "pie-chart": "ChartPie",
  "bar-chart": "ChartBar",
  "line-chart": "ChartLine",
  "dashboard": "LayoutDashboard",
  "shopping-cart": "ShoppingCart",
  "shopping-bag": "ShoppingBag",
  "heart-pulse": "HeartPulse",
  "sticky-note": "StickyNote",
  "clipboard-check": "ClipboardCheck",
  "folder-open": "FolderOpen",
  "hard-drive": "HardDrive",
  "graduation-cap": "GraduationCap",
  "coffee": "Coffee",
};

// Suffix variants stripped before matching Lucide names.
const ICON_SUFFIXES = /-(alternate|alt|outline|filled|fill|solid|small|large|\d+)$/;

const ICON_COLOR: Record<string, string> = { lightgray: "gray", gray: "gray" };

/**
 * Convert an imported icon value (an emoji or an `/icons/<name>_<color>.svg`
 * path) into this app's format (emoji or "lucide:Name:color"). `hasIcon` says
 * which Lucide names exist. Custom image icons return null so they upload as files.
 */
export function mapIcon(icon: string | null | undefined, hasIcon: (name: string) => boolean): string | null {
  if (!icon) return null;
  const path = /\/icons\/([\w-]+?)(?:_(\w+))?\.svg/.exec(icon);
  if (!path) return /^https?:|^\/|\.(png|jpe?g|gif|svg|webp)$/i.test(icon) ? null : icon.trim() || null;
  const [, base = "", tint = "gray"] = path;
  const pascal = (s: string) => s.replace(/(^|-)(\w)/g, (_, _d, c: string) => c.toUpperCase());
  const plain = base.replace(ICON_SUFFIXES, "");
  const name = [ICON_ALIASES[base], ICON_ALIASES[plain], pascal(base), pascal(plain), `${pascal(plain)}2`].find((n) => n && hasIcon(n));
  if (!name) return null;
  const color = ICON_COLOR[tint] ?? (COLORS.includes(tint) ? tint : "gray");
  return `lucide:${name}:${color}`;
}

/**
 * Imported property type names → this app's property types.
 * "" means "infer from the values" (a computed column showing a number, date,
 * or text). Unknown types fall back to text.
 */
export function propertyType(rawType: string): string {
  const t = rawType.replace(/-/g, "_");
  const same = ["text", "number", "select", "multi_select", "status", "date", "checkbox", "url", "email", "relation"];
  if (same.includes(t)) return t;
  if (t === "file" || t === "files") return "files";
  if (t === "auto_increment_id" || t === "unique_id") return "unique_id";
  if (t === "phone_number" || t === "phone") return "phone";
  // Its address, without a point on the map: the export doesn't say where it is.
  if (t === "place") return "place";
  if (t === "title") return "title";
  // A created / edited time is a fixed date once imported (here it would be the import's time).
  if (t === "created_time" || t === "last_edited_time") return "date";
  if (t === "formula" || t === "rollup") return "";
  return "text";
}

/** Export code language labels ("Python", "Plain Text", "C++") → BlockNote's ids. */
export function codeLanguage(language: string | null | undefined): string {
  const l = (language ?? "").trim().toLowerCase();
  const map: Record<string, string> = {
    "plain text": "text",
    "c++": "cpp",
    "c#": "csharp",
    "f#": "fsharp",
    "objective-c": "objective-c",
    shell: "shellscript",
    bash: "shellscript",
    "vb.net": "vb",
    "visual basic": "vb",
    javascript: "javascript",
    typescript: "typescript",
    "java/c/c++/c#": "java",
  };
  return map[l] ?? (l.replace(/\s+/g, "") || "text");
}

/** Merge adjacent text runs with identical styles. */
export function tidyInline(items: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const item of items) {
    if (item.type === "text" && !item.text) continue;
    const last = out[out.length - 1];
    if (item.type === "text" && last?.type === "text" && sameStyles(last.styles, item.styles)) last.text += item.text;
    else out.push(item.type === "link" ? { ...item, content: tidyInline(item.content) as InlineText[] } : { ...item });
  }
  return out;
}

const sameStyles = (a: Styles, b: Styles) => {
  const ka = Object.keys(a) as (keyof Styles)[];
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
};

export const plainText = (items: Inline[]): string =>
  items.map((i) => (i.type === "text" ? i.text : isAtom(i) ? (i.type === "mention" ? `@${i.props.date}` : i.type === "linkMention" ? i.props.url : i.props.expression) : i.content.map((c) => c.text).join(""))).join("");

const EMOJI_LEAD = /^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)\s*/u;

/**
 * Clean up parsed HTML/Markdown blocks: "[ ] item" bullets become checklist
 * items, and paragraphs wrapped in literal "<aside>" / "</aside>" tags become
 * callout blocks.
 */
export function normalizeImportedBlocks<B extends ImportBlock>(blocks: B[]): ImportBlock[] {
  const out: ImportBlock[] = [];
  const first = (b: ImportBlock) => (Array.isArray(b.content) ? (b.content[0] as Inline | undefined) : undefined);
  const textOf = (b: ImportBlock) => (Array.isArray(b.content) ? b.content.map((i) => (i.type === "text" ? i.text : "")).join("") : "");
  for (let i = 0; i < blocks.length; i++) {
    const b: ImportBlock = { ...blocks[i]!, children: normalizeImportedBlocks(blocks[i]!.children ?? []) };
    const head = first(b);
    const todo = b.type === "bulletListItem" && head?.type === "text" ? /^\[([ xX])\]\s+/.exec(head.text) : null;
    if (todo && head?.type === "text") {
      const content = [{ ...head, text: head.text.slice(todo[0].length) }, ...(b.content as Inline[]).slice(1)];
      out.push({ ...b, type: "checkListItem", props: { ...(b.props ?? {}), checked: todo[1] !== " " }, content });
      continue;
    }
    const open = b.type === "paragraph" ? /^<aside>\s*(.*)$/s.exec(textOf(b)) : null;
    const close = open ? blocks.findIndex((x, j) => j > i && x.type === "paragraph" && textOf(x).trim() === "</aside>") : -1;
    if (open && close > i) {
      const inner = normalizeImportedBlocks(blocks.slice(i + 1, close));
      let emoji = open[1]!.trim();
      const firstInline = inner[0]?.type === "paragraph" && Array.isArray(inner[0].content) ? (inner[0].content[0] as Inline | undefined) : undefined;
      const lead = !emoji && firstInline?.type === "text" ? EMOJI_LEAD.exec(firstInline.text) : null;
      if (lead && firstInline?.type === "text") {
        emoji = lead[1]!;
        const rest = firstInline.text.slice(lead[0].length);
        inner[0] = { ...inner[0]!, content: rest ? [{ ...firstInline, text: rest }, ...(inner[0]!.content as Inline[]).slice(1)] : (inner[0]!.content as Inline[]).slice(1) };
        if (!(inner[0].content as Inline[]).length) inner.shift();
      }
      const line = inner[0]?.type === "paragraph" && Array.isArray(inner[0].content) ? inner.shift()!.content : [];
      out.push({ type: "callout", props: { emoji: emoji || "💡", backgroundColor: "gray" }, content: line, children: inner });
      i = close;
      continue;
    }
    out.push(b);
  }
  return out;
}
