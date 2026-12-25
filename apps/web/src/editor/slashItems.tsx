import { insertOrUpdateBlockForSlashMenu } from "@blocknote/core";
import { getDefaultReactSlashMenuItems } from "@blocknote/react";
import { Code, CodeXml, Film, Heading1, Heading2, Heading3, Heading4, Lightbulb, List, ListCollapse, ListOrdered, Minus, Music, Paperclip, Quote, SquareCheck, Table, Type, AppWindow, Image as ImageIcon, TableOfContents as TableOfContentsIcon, Bookmark as BookmarkIcon } from "lucide-react";
import { TURN_INTO, isMac, setToggleOpen } from "./blockActions";
import { BreadcrumbIcon, ButtonIcon, COLUMNS_ICONS, EquationIcon, InlineEquationIcon, TabsIcon } from "./blockIcons";
import { MAX_COLUMNS, canColumn, insertColumns } from "./columns";
import { addInlineEquation } from "./Equation";
import { openWhenAdded } from "./openWhenAdded";
import type { Editor } from "./schema";
import type { SlashItem } from "./SlashMenu";
import { insertTabs } from "./Tabs";

export const ico = { size: 18, strokeWidth: 1.5 };

// ── What the slash menu can put in any editor ────────────────────────────────
// The blocks that need nothing but the editor itself: a page offers them with
// its own (sub-pages, databases, synced blocks: PageEditor.tsx), and a button's
// "Insert blocks" offers just these.

export const BASIC = "Basic blocks";
export const MEDIA = "Media";
export const DATABASE = "Database";
export const ADVANCED = "Advanced blocks";

/** `current` is the block the cursor is in. */
export function blockItems(editor: Editor): SlashItem[] {
  const current = () => editor.getTextCursorPosition().block;
  // BlockNote's own items, by key, restyled: workspace names and icons,
  // the markdown shortcut as the hint, and no descriptions.
  const defaults = new Map(
    getDefaultReactSlashMenuItems(editor).map((d) => [(d as { key?: string }).key ?? d.title, d]),
  );
  const block = (
    key: string,
    title: string,
    icon: React.ReactNode,
    group: string,
    hint?: string,
    aliases: string[] = [],
  ): SlashItem[] => {
    const d = defaults.get(key);
    return d
      ? [{ id: key, title, group, hint, icon: <>{icon}</>, aliases: [...(d.aliases ?? []), ...aliases], onItemClick: d.onItemClick }]
      : [];
  };
  return [
    ...block("paragraph", "Text", <Type {...ico} />, BASIC, undefined, ["text", "plain"]),
    ...block("heading", "Heading 1", <Heading1 {...ico} />, BASIC, "#"),
    ...block("heading_2", "Heading 2", <Heading2 {...ico} />, BASIC, "##"),
    ...block("heading_3", "Heading 3", <Heading3 {...ico} />, BASIC, "###"),
    ...block("heading_4", "Heading 4", <Heading4 {...ico} />, BASIC, "####"),
    ...block("bullet_list", "Bulleted list", <List {...ico} />, BASIC, "-", ["bulleted"]),
    ...block("numbered_list", "Numbered list", <ListOrdered {...ico} />, BASIC, "1."),
    ...block("check_list", "To-do list", <SquareCheck {...ico} />, BASIC, "[]", [
      "todo",
      "to-do",
      "task",
      "check",
      "checkbox",
    ]),
    ...block("toggle_list", "Toggle list", <ListCollapse {...ico} />, BASIC, ">", ["toggle"]),
    {
      id: "callout",
      title: "Callout",
      aliases: ["callout", "note", "tip", "info"],
      group: BASIC,
      icon: <Lightbulb {...ico} />,
      onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "callout" }),
    },
    ...block("quote", "Quote", <Quote {...ico} />, BASIC, '"'),
    ...block("table", "Table", <Table {...ico} />, BASIC, undefined, ["grid", "simple table"]),
    ...block("divider", "Divider", <Minus {...ico} />, BASIC, "---", ["hr", "line", "separator"]),
    ...block("code_block", "Code", <Code {...ico} />, BASIC, "```"),
    ...TURN_INTO.filter((t) => t.kind.toggle).map(
      ({ label, kind, Icon }): SlashItem => ({
        id: `toggle_heading_${kind.level}`,
        title: label,
        aliases: ["toggle", "heading", `toggle h${kind.level}`, "collapsible"],
        group: ADVANCED,
        icon: <Icon {...ico} />,
        onItemClick: () => {
          setToggleOpen(current().id); // the empty line it replaces keeps its id
          insertOrUpdateBlockForSlashMenu(editor, { type: "heading", props: { level: kind.level, isToggleable: true } } as never);
        },
      }),
    ),
    {
      id: "table_of_contents",
      title: "Table of contents",
      aliases: ["toc", "contents", "outline", "headings", "index"],
      group: ADVANCED,
      icon: <TableOfContentsIcon {...ico} />,
      onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "tableOfContents" }),
    },
    {
      id: "breadcrumb",
      title: "Breadcrumb",
      aliases: ["breadcrumb", "path", "location", "parents"],
      group: ADVANCED,
      icon: <BreadcrumbIcon {...ico} />,
      onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "breadcrumb" }),
    },
    {
      id: "button",
      title: "Button",
      aliases: ["button", "action", "automation", "click", "template"],
      group: ADVANCED,
      icon: <ButtonIcon {...ico} />,
      onItemClick: () => openWhenAdded(insertOrUpdateBlockForSlashMenu(editor, { type: "button" } as never).id),
    },
    {
      id: "equation",
      title: "Block equation",
      aliases: ["equation", "block equation", "math", "tex", "latex", "katex", "formula"],
      group: ADVANCED,
      icon: <EquationIcon {...ico} />,
      onItemClick: () => openWhenAdded(insertOrUpdateBlockForSlashMenu(editor, { type: "equation" }).id),
    },
    {
      id: "inline_equation",
      title: "Inline equation",
      aliases: ["equation", "inline equation", "math", "tex", "latex", "katex", "formula"],
      group: ADVANCED,
      hint: isMac() ? "⌘⇧E" : "Ctrl+Shift+E",
      icon: <InlineEquationIcon {...ico} />,
      onItemClick: () => void addInlineEquation(editor),
    },
    {
      id: "tabs",
      title: "Tabs",
      aliases: ["tab", "tabs", "tabbed", "sections"],
      group: ADVANCED,
      icon: <TabsIcon {...ico} />,
      onItemClick: () => insertTabs(editor, current().id),
    },
    ...(canColumn(editor, [current()])
      ? Array.from({ length: MAX_COLUMNS - 1 }, (_, i): SlashItem => {
          const count = i + 2;
          const Icon = COLUMNS_ICONS[count]!;
          return {
            id: `columns_${count}`,
            title: `${count} columns`,
            aliases: ["columns", "layout", "side by side", `columns ${count}`],
            group: ADVANCED,
            icon: <Icon {...ico} />,
            onItemClick: () => insertColumns(editor, current().id, count),
          };
        })
      : []),
    ...block("image", "Image", <ImageIcon {...ico} />, MEDIA),
    ...block("video", "Video", <Film {...ico} />, MEDIA),
    ...block("audio", "Audio", <Music {...ico} />, MEDIA),
    ...block("file", "File", <Paperclip {...ico} />, MEDIA),
    {
      id: "bookmark",
      title: "Web bookmark",
      aliases: ["bookmark", "web bookmark", "link preview", "card", "url", "website"],
      group: MEDIA,
      icon: <BookmarkIcon {...ico} />,
      onItemClick: () => openWhenAdded(insertOrUpdateBlockForSlashMenu(editor, { type: "bookmark" }).id),
    },
    {
      id: "embed",
      title: "Embed",
      aliases: ["embed", "iframe", "youtube", "vimeo", "loom", "figma", "google maps", "google drive", "google docs", "tweet", "x", "spotify", "codepen", "miro", "typeform", "website"],
      group: MEDIA,
      icon: <AppWindow {...ico} />,
      onItemClick: () => openWhenAdded(insertOrUpdateBlockForSlashMenu(editor, { type: "embed" }).id),
    },
    {
      id: "html",
      title: "HTML",
      aliases: ["html", "code", "widget", "app", "calculator", "chart", "timer", "quiz", "slides", "game", "interactive", "custom"],
      group: MEDIA,
      icon: <CodeXml {...ico} />,
      onItemClick: () => openWhenAdded(insertOrUpdateBlockForSlashMenu(editor, { type: "html" } as never).id),
    },
  ];
}

/** `more` right after the item called `id`. */
export function after(items: SlashItem[], id: string, ...more: SlashItem[]): SlashItem[] {
  const at = items.findIndex((i) => i.id === id);
  return at < 0 ? [...items, ...more] : [...items.slice(0, at + 1), ...more, ...items.slice(at + 1)];
}
