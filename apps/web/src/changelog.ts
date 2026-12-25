// ── What's new ───────────────────────────────────────────────────────────────
// The release notes behind "What's new?" (sidebar help menu on desktop, the
// account menu on a phone) and the "KestraVault was updated" toast. Newest
// first, one entry per update people will notice: when a push to main changes
// something, add an entry at the top with the time it ships. The first time
// someone opens the app after the newest id changes, they get the toast.

export type ChangeKind = "new" | "improved" | "fixed";

export interface Release {
  /** When it shipped, as an ISO date and time with its offset ("2026-10-18T22:30-04:00"). Unique; the newest decides whether the toast shows. */
  id: string;
  /** A few words. */
  title: string;
  /** Each change as a short line, with an optional sentence of detail under it. */
  changes: { kind: ChangeKind; text: string; detail?: string }[];
}

export const RELEASES: Release[] = [
  {
    id: "2026-12-24T16:51-04:00",
    title: "Page links open in the same window",
    changes: [{ kind: "fixed", text: "A link to one of your pages opens in the window you're in", detail: "Hold ⌘ (or Ctrl) while clicking to open it in a new window. Links to other sites still open in your browser." }],
  },
  {
    id: "2026-12-24T01:17-04:00",
    title: "Start an automation from outside",
    changes: [{ kind: "new", text: "“Webhook received”, a trigger for automations", detail: "It gives you a private address. Have an iPhone Shortcut or a script post to it, and use what it sends in the actions." }],
  },
  {
    id: "2026-12-24T01:15-04:00",
    title: "Columns that fill themselves in",
    changes: [
      { kind: "new", text: "AI Autofill for text, select and multi-select properties", detail: "Column menu → Edit property → AI Autofill. Say what to write, like a summary, or how to choose, and it's filled in from each page and again after edits. Pages locked from AI are skipped." },
      { kind: "new", text: "Copy calendar feed", detail: "In a calendar or timeline view's menu. Subscribe to it in Apple Calendar and the view's pages show there as events." },
    ],
  },
  {
    id: "2026-12-24T01:10-04:00",
    title: "Present, print and lock a page",
    changes: [
      { kind: "new", text: "Present, in a page's ••• menu", detail: "The page as slides, split at its dividers, or at its headings when it has none. Arrows move and Esc leaves. ⋮⋮ → Present from here starts at a block." },
      { kind: "new", text: "Lock page", detail: "Nobody can edit it, AI included, until someone unlocks it." },
      { kind: "new", text: "Export as PDF", detail: "Or press ⌘P: the page prints by itself, in light colors." },
      { kind: "new", text: "High contrast, in Settings" },
    ],
  },
  {
    id: "2026-12-24T01:06-04:00",
    title: "Databases that look after themselves",
    changes: [
      {
        kind: "new",
        text: "Automations, under ⚡ above a database",
        detail: "When a page is added, a property changes or a time comes round, edit properties, add or archive pages, notify people or send a webhook. Each one has a switch and shows how its last run went.",
      },
      { kind: "new", text: "“Archive pages in…”, a new action for buttons and automations" },
    ],
  },
  {
    id: "2026-12-23T22:58-04:00",
    title: "Put a database on the map",
    changes: [
      {
        kind: "new",
        text: "Map, a view with a pin for each row",
        detail: "For trips, clients, restaurants or homes to visit. Add it with + beside a database's tabs, or type /map. Point at a pin to see the row, and click it to open it.",
      },
      {
        kind: "new",
        text: "Place, a property that holds an address",
        detail: "Search for a location or use where you are. Forms can ask for one too.",
      },
    ],
  },
  {
    id: "2026-12-23T22:42-04:00",
    title: "Read a database as a feed",
    changes: [
      {
        kind: "new",
        text: "Feed, a view with each row as a post",
        detail: "Good for updates, journals and announcements: who wrote it, its text, and room for reactions and comments. Add it with + beside a database's tabs, or type /feed.",
      },
    ],
  },
  {
    id: "2026-12-23T22:32-04:00",
    title: "Plan your week by the hour",
    changes: [
      {
        kind: "new",
        text: "A calendar can show a week with its hours",
        detail: "Choose Week over the calendar. Drag a row to a time, drag its edge to change how long it takes, or drag over empty hours to add one. On a phone, hold a row, then drag.",
      },
      {
        kind: "new",
        text: "Conditional color: give rows a background by what's in them",
        detail: "For example, red when Due is before today. It's in the menu of a view's tab, for tables, boards, lists, galleries, timelines and calendars. In a table it can color only one property.",
      },
      { kind: "new", text: "Hide weekends in a calendar, or place its rows by another date", detail: "Both are in the menu of the calendar's tab." },
      { kind: "improved", text: "A row added on a calendar's day opens right away, so you can name it" },
    ],
  },
  {
    id: "2026-12-23T22:14-04:00",
    title: "Edit many rows at once",
    changes: [
      {
        kind: "new",
        text: "Pick rows in a table with the boxes beside them, then set a property on all of them",
        detail: "Hold Shift to pick a range. The bar also moves them to Trash, duplicates them (\u2318D), moves them to another page (\u2318\u21e7P), changes their icon and copies their links. On a phone, long-press a row and choose Select.",
      },
      {
        kind: "new",
        text: "Say what a property is for: the \u24d8 beside its name, in its menu",
        detail: "It shows as an \u24d8 on the column and on each row's page.",
      },
      {
        kind: "new",
        text: "View tabs that don't fit go in a \"3 more\u2026\" menu, where you can search them and put them in order",
        detail: "Tabs also drag into order. A tab's menu has Duplicate view, Copy link to view, and Display as, to show only its icon or its name on this device.",
      },
      { kind: "new", text: "Formulas and rollups take number formats: dollars, euros, percent and the rest" },
      { kind: "fixed", text: "Rows of a database inside a page can be dragged by their handle again" },
    ],
  },
  {
    id: "2026-12-23T21:49-04:00",
    title: "CSV in and out",
    changes: [
      { kind: "new", text: "Turn a CSV into a database", detail: "Type /csv, or choose the file with Import in the sidebar. You see the table and pick what each column becomes first." },
      { kind: "new", text: "Merge with CSV", detail: "In a database's ••• menu: adds a file's rows to it, matching columns by name. It says which cells don't fit, and you can undo it." },
      { kind: "new", text: "Export a database as CSV", detail: "The view you're on or everything, with each row's page as Markdown if you want." },
    ],
  },
  {
    id: "2026-12-23T21:19-04:00",
    title: "Templates that repeat",
    changes: [
      { kind: "new", text: "A template can add its page by itself", detail: "For a daily journal or a weekly review: New ▾, a template's ••• menu, then Duplicate every…" },
      { kind: "new", text: "Today, Now and Me in templates", detail: "In a date or person property, and with @ in the title and text. They're filled in when the page is made." },
      { kind: "new", text: "Drag templates into order, or duplicate one" },
      { kind: "improved", text: "The / and @ menus work inside a template" },
      { kind: "improved", text: "Escape closes one menu at a time in databases" },
    ],
  },
  {
    id: "2026-12-23T20:55-04:00",
    title: "Forms",
    changes: [
      { kind: "new", text: "Forms that fill a database", detail: "Type /form, or choose Form under a database's +. Each response becomes a row." },
      { kind: "new", text: "Share a form with anyone on the web", detail: "They answer without an account and see nothing else. The person who runs the server turns this on with ./kv public on." },
      { kind: "new", text: "Questions that depend on an earlier answer", detail: "In a question's ••• menu, under Add conditional logic." },
      { kind: "new", text: "Hear about each response in your Inbox", detail: "In a form's settings." },
      { kind: "new", text: "Agents can build forms too", detail: "Only a person can put one on the web." },
    ],
  },
  {
    id: "2026-12-23T20:17-04:00",
    title: "Files, IDs and buttons in databases",
    changes: [
      { kind: "new", text: "Files & media properties", detail: "Upload, paste, drop or link several files on a row. Pictures, video, sound and PDFs open full screen." },
      { kind: "new", text: "IDs for rows, like TASK-42", detail: "They count up by themselves and are never reused. Search finds a row by its ID, and /TASK-42 opens it." },
      { kind: "new", text: "Button columns", detail: "One click changes the row, adds or edits other pages, notifies someone or messages Kestra AI." },
      { kind: "new", text: "Created by and Last edited by", detail: "Filter, sort and group rows by who made or changed them." },
      { kind: "improved", text: "Gallery cards can show a file or the page itself", detail: "In a gallery's Layout menu, under Card preview. Fit media shows the whole picture instead of cropping it." },
      { kind: "improved", text: "Archive imports bring files and IDs in" },
    ],
  },
  {
    id: "2026-12-23T18:07-04:00",
    title: "Find and replace, merged cells and page fonts",
    changes: [
      { kind: "new", text: "⌘F finds and replaces in a page", detail: "It looks in the title, tables, synced blocks, and closed toggles and tabs too. On a phone it's Find in page, in the ••• menu." },
      { kind: "new", text: "Merge cells in a table", detail: "Select them and click the blue dot. It also colors and clears cells, and takes merged ones apart." },
      { kind: "improved", text: "Row and column menus in tables", detail: "Click the grip beside a row or over a column to insert, duplicate, color, clear or delete it." },
      { kind: "new", text: "Appearance & layout, in a page's ••• menu", detail: "Choose a Serif or Mono font, small text and full width. Everyone who opens the page sees it the same way." },
      { kind: "new", text: "Type /breadcrumb to show the path to the page" },
      { kind: "new", text: "A page's word count, at the bottom of its ••• menu" },
      { kind: "improved", text: "Typing in very long pages is much faster" },
    ],
  },
  {
    id: "2026-12-23T17:30-04:00",
    title: "HTML blocks",
    changes: [
      { kind: "new", text: "Type /html to put a small interactive page in your page", detail: "A calculator, a chart, a timer, a quiz, a game: describe it and Kestra AI builds it, or upload an HTML file or write the code." },
      { kind: "new", text: "Change one by asking", detail: "Edit with AI is above the block, with Undo. If something in its code breaks, a red triangle offers the fix." },
      { kind: "new", text: "HTML blocks can use your databases, live", detail: "Ask for a chart of your expenses or a form that adds tasks. Each person who opens the page chooses whether to allow it." },
      { kind: "new", text: "They run in a sandbox", detail: "A block can't see your workspace or reach the internet unless you let it." },
    ],
  },
  {
    id: "2026-12-23T16:53-04:00",
    title: "Buttons",
    changes: [
      { kind: "new", text: "Type /button to make a button that does things for you", detail: "It can insert blocks, add or edit pages in a database, notify people, ask before going on, open a page or link, message Kestra AI or send a webhook, one after the other." },
      { kind: "new", text: "Use @ for what's only known when it's clicked", detail: "Today, now, whoever clicked, this page, its properties, and variables you define." },
      { kind: "new", text: "Give a button a style, a color, an icon or confetti", detail: "From its block menu." },
      { kind: "new", text: "Agents can make buttons too" },
    ],
  },
  {
    id: "2026-12-23T16:13-04:00",
    title: "Tabs inside a page",
    changes: [
      { kind: "new", text: "Type /tabs to keep several sets of blocks in one place", detail: "One tab shows at a time. Click the open one to rename it, give it an icon, copy its link or delete it, and drag to reorder." },
      { kind: "new", text: "Agents read and write every tab" },
      { kind: "improved", text: "Archive imports keep tabs" },
    ],
  },
  {
    id: "2026-12-23T15:50-04:00",
    title: "Links that show what they are",
    changes: [
      { kind: "new", text: "Paste a link and choose how it shows", detail: "Mention it in the line with its icon and title, make it a bookmark card, or embed it in the page." },
      { kind: "new", text: "Videos, maps, designs and posts work inside a page", detail: "YouTube, Vimeo, Loom, Figma, Google Maps and Docs, X, Spotify and more. Drag the edges to resize." },
      { kind: "new", text: "/bookmark and /embed" },
      { kind: "new", text: "Hover a link's mention to see its picture and first lines" },
      { kind: "improved", text: "Archive imports keep bookmarks, embeds and link mentions" },
      { kind: "fixed", text: "Web addresses with parentheses in them stay whole when an agent edits the page" },
    ],
  },
  {
    id: "2026-12-23T15:22-04:00",
    title: "Table of contents",
    changes: [
      { kind: "new", text: "Type /table of contents to list a page's headings", detail: "It follows your edits. Click a heading to go to it." },
      { kind: "new", text: "An outline at the right edge of long pages", detail: "Hover the short lines to see the headings. The ••• menu hides it on a page." },
      { kind: "improved", text: "Archive imports keep tables of contents" },
    ],
  },
  {
    id: "2026-12-23T15:11-04:00",
    title: "Link and make pages as you type",
    changes: [
      { kind: "new", text: "Type [[ or + to link a page", detail: "If it isn't there yet, make it from the same menu, inside this page or somewhere else. @ does it too." },
      { kind: "new", text: "Paste a page's link and choose Mention or URL" },
      { kind: "improved", text: "A mention of a page in Trash keeps its title", detail: "It says In Trash. Hover it to see who moved it there and when." },
      { kind: "improved", text: "Archive imports keep mentions of pages and people", detail: "People are matched by name with the members of your workspace." },
    ],
  },
  {
    id: "2026-12-23T13:39-04:00",
    title: "Reminders",
    changes: [
      {
        kind: "new",
        text: "Type @remind friday 9am to be reminded",
        detail: "It goes to your Inbox, with a notification while the app is open. Mention someone in the same line and it reminds them instead.",
      },
      {
        kind: "new",
        text: "Remind in every date's picker, in databases too",
        detail: "At the time, or from 5 minutes to a week before. Change the date and the reminder moves with it.",
      },
      { kind: "new", text: "Notifications on the iPhone with the app closed", detail: "They come with the next version of the app." },
    ],
  },
  {
    id: "2026-12-23T13:01-04:00",
    title: "Page previews",
    changes: [
      {
        kind: "new",
        text: "Hover a link to a page to see what's in it",
        detail: "Rest the mouse on a mention, a sub-page or a link for a card with its first lines, or a database's first rows.",
      },
      { kind: "fixed", text: "A mention of a page with a long title wraps instead of running off the screen" },
    ],
  },
  {
    id: "2026-12-23T12:52-04:00",
    title: "Backlinks",
    changes: [
      {
        kind: "new",
        text: "See every page that links to this one",
        detail: "“2 backlinks” under the title lists them with the lines that link here. Click a line to go there, keep the list open, or hide it from the page's ••• menu.",
      },
      {
        kind: "new",
        text: "Ask Kestra AI or a connected agent what happened to a page",
        detail: "It can read the page's history and earlier versions, put one back, and bring pages back from Trash.",
      },
    ],
  },
  {
    id: "2026-12-23T12:46-04:00",
    title: "Routines",
    changes: [
      {
        kind: "new",
        text: "Have Kestra AI do something on a schedule",
        detail: "Ask in the chat: “every weekday at 8, tell me what's due”. It runs with every app closed, and the answer waits in your Inbox. Reply to it to keep going.",
      },
      {
        kind: "new",
        text: "A Routines screen",
        detail: "Next to Skills: see when each one runs next, pause it, run it now, or change what it does and when. Every run shows how much of your plan it used.",
      },
      { kind: "improved", text: "Kestra AI knows today's date, the time and your time zone" },
      { kind: "fixed", text: "Links inside bold or italic text work in the chat" },
    ],
  },
  {
    id: "2026-12-23T12:29-04:00",
    title: "Memory",
    changes: [
      {
        kind: "new",
        text: "Tell one AI something, and they all know it",
        detail: "Say “remember that I prefer short answers” to Kestra AI, Claude Code or any agent you connected. It goes in Memories, a private database you can read, correct and delete from.",
      },
      {
        kind: "new",
        text: "A prompt that makes other agents use it by themselves",
        detail: "Copy it from Settings › MCP server › Memory.",
      },
    ],
  },
  {
    id: "2026-12-23T12:25-04:00",
    title: "Skills",
    changes: [
      {
        kind: "new",
        text: "Teach Kestra AI how you like things done",
        detail: "A skill is a page of instructions. Pick Use as AI skill in any page's ••• menu, or make one under Skills in the sidebar's More menu.",
      },
      {
        kind: "new",
        text: "Run a skill with /",
        detail: "In the chat, or on a line of a page. Skills are in Edit with AI and the block menu too, and Kestra AI uses one by itself when your request fits its description.",
      },
      {
        kind: "new",
        text: "The same skills in Claude Code and other agents",
        detail: "Connected agents see the ones you turned on. You can also upload a SKILL.md, or download a skill with its files.",
      },
      {
        kind: "improved",
        text: "Type to search the AI menu",
        detail: "In Edit with AI, the list narrows to what you type.",
      },
    ],
  },
  {
    id: "2026-12-23T12:10-04:00",
    title: "Suggested edits",
    changes: [
      {
        kind: "new",
        text: "Suggest edits instead of making them",
        detail: "Press ⌘⇧⌥X, or pick Suggest edits in the page's ••• menu. New text shows in blue, deleted text struck through, until someone accepts it.",
      },
      {
        kind: "new",
        text: "Accept, reject or discuss each one",
        detail: "Every suggestion has a card beside the text with replies and reactions. Discussions has Accept all and Reject all, and ⌘Z takes either back.",
      },
      {
        kind: "new",
        text: "Ask AI to suggest instead of change",
        detail: "Kestra AI and connected agents can propose edits for you to go through.",
      },
    ],
  },
  {
    id: "2026-12-23T11:31-04:00",
    title: "Dashboards",
    changes: [
      {
        kind: "new",
        text: "Put several views side by side in a dashboard",
        detail: "Add one with + beside the view tabs, or type /dash on a page. Each widget is a chart, table, board or any other view, from this database or another.",
      },
      {
        kind: "new",
        text: "Arrange it your way",
        detail: "Click Edit to drag widgets around, resize them, duplicate or delete them.",
      },
      {
        kind: "new",
        text: "Filter the whole dashboard at once",
        detail: "Its filter reaches every widget whose database has a property with the same name and type.",
      },
      { kind: "fixed", text: "A small donut chart with a single slice keeps its hole" },
    ],
  },
  {
    id: "2026-12-23T11:30-04:00",
    title: "Comment threads",
    changes: [
      {
        kind: "new",
        text: "Comments sit beside the words they're about",
        detail: "Select some text and press ⌘⇧M, or choose Comment in a block's menu. Threads have replies, reactions and mentions, and Resolve puts them away. On a phone they open as a sheet.",
      },
      {
        kind: "new",
        text: "Ask Kestra AI in a comment",
        detail: "Mention @Kestra AI and it answers in the thread. When you ask for a change it makes it, with Undo and Keep right there.",
      },
      {
        kind: "new",
        text: "Discuss a whole page",
        detail: "Add comment, above the title. Every thread on the page is under Discussions, in the header.",
      },
    ],
  },
  {
    id: "2026-12-23T11:15-04:00",
    title: "Dependencies in timelines",
    changes: [
      {
        kind: "new",
        text: "Say which rows wait for others",
        detail: "Click the open view's tab, then Turn on dependencies. In a timeline, drag the dot after a bar onto the row that waits for it, and an arrow joins them.",
      },
      {
        kind: "new",
        text: "Moving one date can move the ones after it",
        detail: "Blocked rows move only when dates overlap, always, or never, and can keep off weekends. You choose in the Dependencies menu.",
      },
    ],
  },
  {
    id: "2026-12-23T11:08-04:00",
    title: "Sub-groups and frozen columns",
    changes: [
      {
        kind: "new",
        text: "Boards can have sub-groups",
        detail: "Click Group on a board, then Sub-group. A second property splits the cards into rows, and you can drag cards between them.",
      },
      {
        kind: "new",
        text: "Freeze columns in a table",
        detail: "Click a column's name, then Freeze. It stays in place with the ones before it while the rest scroll.",
      },
      {
        kind: "new",
        text: "Duplicate a column",
        detail: "Click its name, then Duplicate property. Its settings and values come along.",
      },
    ],
  },
  {
    id: "2026-12-23T02:10-04:00",
    title: "Synced blocks",
    changes: [
      {
        kind: "new",
        text: "The same content on several pages",
        detail: "Type /synced block, or choose Turn into, then Synced block in a block's menu. Copy and sync puts it on your clipboard: paste it on another page, and an edit in one place shows in all of them.",
      },
      {
        kind: "new",
        text: "Unsync, for this page or everywhere",
        detail: "In the block's ••• menu, or ⌘⇧G. Each page keeps the content as blocks of its own.",
      },
      {
        kind: "fixed",
        text: "A page could be saved empty while it was still loading",
      },
    ],
  },
  {
    id: "2026-12-23T01:40-04:00",
    title: "Duplicate everything, blocks to rows",
    changes: [
      {
        kind: "improved",
        text: "Duplicate copies everything inside",
        detail: "A database comes with its rows and templates, and a page with its sub-pages. For just the columns and views, use Duplicate without content in the database's ••• menu.",
      },
      {
        kind: "new",
        text: "Move blocks into a database",
        detail: "Move to now lists databases too: each block becomes a row, with what's nested in it as the row's page.",
      },
      { kind: "new", text: "Turn into, then Page in, makes the page inside any other page" },
    ],
  },
  {
    id: "2026-12-23T01:15-04:00",
    title: "Equations",
    changes: [
      {
        kind: "new",
        text: "Write maths in your pages",
        detail: "Type /equation for a block, or $$x^2$$ inside a line (or select text and press ⌘⇧E). Click one to edit its TeX.",
      },
      {
        kind: "new",
        text: "Equations in Kestra AI's answers are drawn as maths",
      },
      {
        kind: "fixed",
        text: "Edit with AI keeps mentions, callouts and toggles instead of dropping them",
      },
    ],
  },
  {
    id: "2026-12-23T00:55-04:00",
    title: "Columns",
    changes: [
      {
        kind: "new",
        text: "Put blocks side by side",
        detail: "Drag a block by ⋮⋮ to the left or right of another, or type /2 columns (up to 5). Drag the gap between columns to resize them. On a phone they stack.",
      },
      {
        kind: "new",
        text: "Turn selected blocks into columns from the ⋮⋮ menu",
      },
      {
        kind: "improved",
        text: "Imported pages keep their multi-column layouts",
      },
    ],
  },
  {
    id: "2026-12-23T00:47-04:00",
    title: "Sub-items in databases",
    changes: [
      {
        kind: "new",
        text: "Rows can sit under other rows",
        detail: "Click the open view's tab, then Turn on sub-items. Unfold a row with its arrow, add under it, or drag rows between parents. Works in tables and lists.",
      },
      {
        kind: "fixed",
        text: "Duplicating a row keeps its properties",
        detail: "The copy used to come out with empty columns. A row's sub-items are copied with it too.",
      },
    ],
  },
  {
    id: "2026-12-23T00:46-04:00",
    title: "Charts",
    changes: [
      {
        kind: "new",
        text: "A database view can be a chart",
        detail: "Bars, a line, a donut or one big number, from a row count or a property's total or average. Add one with + beside the view tabs, or type /chart on a page.",
      },
      {
        kind: "new",
        text: "Split, sort and style a chart from its Chart button",
        detail: "Split bars by a second property, run a running total, pick a color and height. Click a bar or slice to see its rows.",
      },
    ],
  },
  {
    id: "2026-12-23T00:45-04:00",
    title: "Toggle headings",
    changes: [
      {
        kind: "new",
        text: "Fold a section under its heading",
        detail: "Type > and a space at the start of a heading, or use /toggle heading or Turn into. Everything below it, up to the next heading of the same size, goes inside.",
      },
      {
        kind: "improved",
        text: "> and a space at the start of a line makes a toggle list",
        detail: "A quotation mark and a space makes a quote.",
      },
      {
        kind: "fixed",
        text: "Toggles and callouts stay as they are when an AI agent rewrites a page",
      },
    ],
  },
  {
    id: "2026-12-23T00:26-04:00",
    title: "Advanced filters, wrapping and board totals",
    changes: [
      {
        kind: "new",
        text: "Advanced filters mix “and” with “or”",
        detail: "Filter → Add advanced filter. Rules can sit in groups up to three levels deep: open, and either urgent or due this week.",
      },
      {
        kind: "new",
        text: "Board columns can show a total instead of a card count",
        detail: "Click the number by a column's name and pick a property, like the sum of each stage's deals.",
      },
      {
        kind: "new",
        text: "Choose which table columns wrap",
        detail: "Wrap content is in each column's menu, and Wrap all content in the view's menu.",
      },
      {
        kind: "improved",
        text: "A column's menu does more",
        detail: "Filter, sort, group or calculate by it, or insert a column to its left or right. Its type and options are under Edit property.",
      },
      { kind: "fixed", text: "Escape closes a menu while you're typing in it" },
    ],
  },
  {
    id: "2026-12-23T00:25-04:00",
    title: "Ask AI about what you selected",
    changes: [
      {
        kind: "new",
        text: "Select text and press ⌘J to ask Kestra AI about it",
        detail: "The chat opens with your selection attached, and follows it as you select something else. ⋮⋮ → Ask AI does the same with whole blocks. The sent message links back to the text.",
      },
      {
        kind: "improved",
        text: "The button that rewrites selected text in place is now called Edit with AI",
      },
    ],
  },
  {
    id: "2026-12-23T00:15-04:00",
    title: "Tidier table footers",
    changes: [
      {
        kind: "improved",
        text: "“Calculate” no longer repeats under every column of a table",
        detail:
          "It shows only under the column you point at. You can also pick a calculation from a column's own menu, which is the way to do it on a phone, and the choices are sorted into sections.",
      },
      { kind: "improved", text: "“+ New” sits right under a table's last row, with the calculations below it" },
    ],
  },
  {
    id: "2026-12-23T00:11-04:00",
    title: "Kestra AI remembers what it did",
    changes: [
      {
        kind: "new",
        text: "Correct Kestra AI in a follow-up, and it fixes its own changes",
        detail: "Say \"leave the workspace ones out\" or \"put the titles back\": it knows which pages it changed and what they were before, and can undo just part of it.",
      },
      {
        kind: "new",
        text: "Ask Kestra AI what it changed, even in earlier chats",
      },
      {
        kind: "improved",
        text: "Kestra AI knows your sidebar: which pages are Private, Workspace or Favorites",
      },
      {
        kind: "fixed",
        text: "Undoing a move puts a private page back in Private",
      },
    ],
  },
  {
    id: "2026-12-23T00:10-04:00",
    title: "A full menu for every block",
    changes: [
      {
        kind: "new",
        text: "Click ⋮⋮ beside a block, or press ⌘/, for everything you can do with it",
        detail:
          "Search actions, turn a block into another type or a page, color it, duplicate it, comment or ask AI. It works on several selected blocks at once, and the bottom shows who last edited the block and its word count. On touch screens, ••• on the keyboard toolbar opens it.",
      },
      {
        kind: "new",
        text: "Move blocks to another page",
        detail: "Move to (⌘⇧P) takes the blocks with their sub-pages, comments and images, and offers Undo.",
      },
      {
        kind: "new",
        text: "Copy a link to one block",
        detail: "⌘⌃L copies it. Opening the link scrolls the page to that block and highlights it.",
      },
      {
        kind: "new",
        text: "Shortcuts for blocks",
        detail: "⌘D duplicates, ⌘⇧H applies the last color you used, and ⌘⇧M comments, on the block you're in or the ones you selected.",
      },
    ],
  },
  {
    id: "2026-12-11T21:40-04:00",
    title: "Pages keep your scroll position",
    changes: [
      {
        kind: "improved",
        text: "Switching away from a note and coming back returns you to where you left off",
        detail: "Each page remembers where you were scrolled instead of resetting to the top.",
      },
    ],
  },
  {
    id: "2026-11-28T02:00-04:00",
    title: "Mentions in titles, and a real calendar",
    changes: [
      {
        kind: "new",
        text: "@-mention people, pages and dates in a page's title",
        detail: "Type @ in the title, as in the page. The sidebar, tabs and search read it as words (\"1:1 with @Max @December 1, 2026\"), and a page mentioned there keeps its new name when it's renamed.",
      },
      {
        kind: "improved",
        text: "Dates are picked on an interactive calendar",
        detail:
          "Date mentions and database dates open the same picker: type a date (\"dec 1\", \"tomorrow\") or click one on the month calendar, with today circled, an End date switch that shades the range, Include time, and Clear.",
      },
    ],
  },
  {
    id: "2026-11-27T23:55-04:00",
    title: "@-mention people, pages and dates",
    changes: [
      {
        kind: "new",
        text: "Type @ to mention a person, a page or a date",
        detail:
          "The @ menu searches people, pages and dates as you type (\"tomorrow 3pm\", \"dec 1\", \"friday\"). A page mention shows its icon and title and follows renames; a date reads \"Today\" or \"Tomorrow\" near today, and a click changes it, adds an end date or a time.",
      },
      {
        kind: "new",
        text: "Your Inbox tells you when someone mentions you",
        detail: "With the line you're in; a click opens the page at that line. Someone who can't open the page isn't told.",
      },
      {
        kind: "improved",
        text: "Imported dates stay structured date mentions",
        detail: "AI agents read and write mentions too, as @[name](…) in Markdown.",
      },
    ],
  },
  {
    id: "2026-11-25T12:00-04:00",
    title: "Four heading sizes, and a tidier side panel",
    changes: [
      {
        kind: "fixed",
        text: "Heading 4 is smaller than heading 3",
        detail:
          "Headings come in four sizes, and Heading 4 is in the / menu. Heading 4 previously showed at heading 1's size; heading 5 and 6 are gone from the menus, and existing ones show as heading 4.",
      },
      {
        kind: "improved",
        text: "Kestra AI and Comments line up with the tabs",
        detail: "The side panel's header is the same height and color as the tab strip, so the top of the window is one even row.",
      },
    ],
  },
  {
    id: "2026-10-31T02:00-04:00",
    title: "See what each edit changed",
    changes: [
      {
        kind: "new",
        text: "Open an edit in a page's activity to see what changed",
        detail: "Click a line under “Edited 7m ago” to see the lines it added and removed, with the text around them and the heading they're under. Click a change to jump to it on the page.",
      },
    ],
  },
  {
    id: "2026-10-31T01:30-04:00",
    title: "See who edited a page, and with which AI",
    changes: [
      {
        kind: "new",
        text: "“Edited 7m ago” in the page header",
        detail: "Shows when the page last changed, with an AI mark when an agent made the change. Click it for the page's activity: who edited it and with which agent, MCP client or app (“Edited by Alex with Claude”), down to who created it.",
      },
    ],
  },
  {
    id: "2026-10-26T13:00-04:00",
    title: "A wider Kestra AI",
    changes: [
      {
        kind: "new",
        text: "Resize the Kestra AI panel",
        detail: "Drag its left edge to make it wider or narrower; it remembers the width. Double-click the edge to reset it.",
      },
      {
        kind: "improved",
        text: "Clearer answers about a database's title column",
        detail: "Every database keeps its title column. Kestra AI explains this and offers to give the column a use, such as holding each row's date, instead of trying to delete or hide it. The Properties menu shows its eye greyed out.",
      },
    ],
  },
  {
    id: "2026-10-26T12:30-04:00",
    title: "Colored boards and side peek",
    changes: [
      {
        kind: "new",
        text: "A database row opens in a side peek",
        detail: "Click a card or a row's Open and it slides in on the right with its properties and page. Esc or » closes it; ⤢ opens it as a full page.",
      },
      {
        kind: "improved",
        text: "Board cards take their column's color",
        detail: "Cards are a deeper shade of the column's color (white in light mode), and each column ends in an outlined New page button.",
      },
      {
        kind: "fixed",
        text: "A long link on a card no longer stretches its board column",
      },
    ],
  },
  {
    id: "2026-10-26T11:23-04:00",
    title: "Date ranges and Timeline view",
    changes: [
      { kind: "new", text: "Dates can have an end date", detail: "Turn on End date in a date's picker for a range like Oct 1 → Oct 5; Include time adds times." },
      {
        kind: "new",
        text: "Timeline view",
        detail: "Rows as bars on a time axis, by day, week or month. Drag a bar to move it, drag its ends to change when it starts or ends, and hide the table of titles.",
      },
      { kind: "improved", text: "A calendar shows a range on every day it covers, and dragging keeps its length" },
    ],
  },
  {
    id: "2026-10-26T11:21-04:00",
    title: "Formulas",
    changes: [
      {
        kind: "new",
        text: "Formula properties with rich expression support",
        detail: 'Compute a value from a row\'s other properties, like prop("Points") * 2 or dateBetween(prop("Due"), today(), "days"). The editor previews the result as you type and explains errors; formulas filter, sort, group and calculate like the number, text, checkbox or date they give.',
      },
    ],
  },
  {
    id: "2026-10-26T01:30-04:00",
    title: "Linked views and row templates",
    changes: [
      { kind: "new", text: "Linked view of database: show an existing database in any page, with its own filters, sorts and layout" },
      { kind: "new", text: "Templates for new rows: the New button's ▾ lists them, and one can be the default" },
    ],
  },
  {
    id: "2026-10-25T23:45-04:00",
    title: "Colored boards and a view's layout",
    changes: [
      {
        kind: "new",
        text: "Board columns take their status or option's color",
        detail: "Turn it off with Color columns in the board's Group menu.",
      },
      {
        kind: "new",
        text: "Change a view's layout",
        detail: "Click a view's tab and pick Table, Board, Calendar, Gallery or List. Its filters and sorts stay.",
      },
      {
        kind: "improved",
        text: "Agents importing structured tables make real databases",
        detail: "When an agent writes a table that looks like a database, Kestra tells it to turn it into one, and statuses such as Published or Editing land in the right group.",
      },
      {
        kind: "fixed",
        text: "A page that starts with a database no longer opens with it highlighted",
      },
    ],
  },
  {
    id: "2026-10-25T19:15-04:00",
    title: "New rows at the top",
    changes: [
      {
        kind: "improved",
        text: "A database's New button adds the row at the top",
        detail: "New rows and pages moved into a database appear at the top. The + New button under the rows still adds after the last one.",
      },
    ],
  },
  {
    id: "2026-10-25T19:00-04:00",
    title: "Glass and haptics in the iPhone app",
    changes: [
      {
        kind: "improved",
        text: "The iPhone app is made of Liquid Glass",
        detail: "The Home, Chats and Inbox pills, the buttons at the bottom, the account menu, search and a page's bar are glass, and lists scroll under them. The pills spring open as you switch.",
      },
      {
        kind: "new",
        text: "Haptics in the iPhone app",
        detail: "Buttons, the editor's toolbar and the chat's controls tap back, as they did in the older app.",
      },
      {
        kind: "new",
        text: "Open in app opens the iPhone app",
        detail: "kestravault-pages:// links connect it to a server or open a page.",
      },
    ],
  },
  {
    id: "2026-10-25T18:30-04:00",
    title: "Database icons line up",
    changes: [
      {
        kind: "fixed",
        text: "A row's icon sits on its title's line",
        detail: "In tables, boards, galleries and lists, an icon was drawn a little above its title. It's centered on the line now, with the same gap before every title.",
      },
    ],
  },
  {
    id: "2026-10-25T00:30-04:00",
    title: "Line breaks stay put",
    changes: [
      {
        kind: "fixed",
        text: "A line break in a paragraph stays a line break",
        detail:
          "Text written with a single newline, like a sentence and then a Long-term line, no longer runs together when the page is saved. A blank line before a heading or after a bold line stays too.",
      },
    ],
  },
  {
    id: "2026-10-24T21:45-04:00",
    title: "Refined tables and typography",
    changes: [
      {
        kind: "new",
        text: "Turn a table into a database",
        detail: "In a table's ⋮⋮ menu. Its columns become Status, Select, Date, Number, URL and other properties, read from what's in them, and each row a page.",
      },
      {
        kind: "improved",
        text: "Clean, compact simple tables",
        detail: "Smaller text, thinner lines and compact cells, and a wide table scrolls across the whole page.",
      },
      { kind: "improved", text: "Tighter heading scale so more of a page fits on screen" },
      { kind: "new", text: "Small text, in a page's ••• menu next to Full width" },
      {
        kind: "fixed",
        text: "AI agents turn pasted structured tables into real databases",
        detail: "Not a plain table. An agent can also turn a table that's already on a page into one.",
      },
    ],
  },
  {
    id: "2026-10-24T21:30-04:00",
    title: "Images stay on the page",
    changes: [
      {
        kind: "new",
        text: "Pictures stay in the page, and an agent can add one",
        detail:
          "Paste, drop or insert an image and it is stored on your server, for people who can open the page. An agent can write a picture as a Markdown image; Kestra saves a copy and reads it back. A picture that can't be fetched stays as a note in the page instead of dropping the rest.",
      },
    ],
  },
  {
    id: "2026-10-24T20:30-04:00",
    title: "Deeper headings and real list numbers",
    changes: [
      {
        kind: "fixed",
        text: "Heading 4, 5 and 6 stay at their own level",
        detail:
          "A page written with those headings keeps them in the editor and when an agent reads the page back, instead of showing them at the same size as heading 3.",
      },
      {
        kind: "fixed",
        text: "Numbered lists count 1, 2, 3",
        detail:
          "A numbered list shows and reads back in order, including one that starts at another number. A list inside a list still nests.",
      },
    ],
  },
  {
    id: "2026-10-24T02:00-04:00",
    title: "Agents see bold and italic",
    changes: [
      {
        kind: "fixed",
        text: "Reading a page keeps bold, italic, code and strikethrough",
        detail:
          "A page read by an agent, or by Ask AI, keeps bold, italic, inline code and strikethrough, including a bold link. Asterisks, underscores and backticks that are just characters stay characters.",
      },
    ],
  },
  {
    id: "2026-10-24T01:45-04:00",
    title: "Restore database and comment changes",
    changes: [
      {
        kind: "new",
        text: "Database changes in the Inbox",
        detail:
          "All updates now shows changes to a row's properties (“Status: To-do → Done”), to columns and to views, and comments that were resolved, reopened or deleted, with who or which agent made them. Restore puts any of them back, a deleted column with its values included.",
      },
      { kind: "new", text: "Delete your own comment from the Inbox, and bring a deleted one back" },
    ],
  },
  {
    id: "2026-10-24T01:20-04:00",
    title: "See and undo what agents change",
    changes: [
      {
        kind: "new",
        text: "Agents are named in the Inbox",
        detail:
          "When an agent edits as you (an MCP token, a connected app or Kestra AI), All updates says which one, like “Grok bot as you edited Roadmap”.",
      },
      {
        kind: "new",
        text: "Restore any change from the Inbox",
        detail:
          "Restore puts a page back as it was before an edit, and See all changes lists every line it added and removed. A restore can itself be restored.",
      },
    ],
  },
  {
    id: "2026-10-24T01:00-04:00",
    title: "Everyone's updates in the Inbox",
    changes: [
      {
        kind: "new",
        text: "All updates in the Inbox",
        detail:
          "Switch the Inbox to All updates to see what everyone did, newest first: new pages, edits with the lines they added and removed, renames, Trash and comments. One person's run of edits to a page shows as one entry.",
      },
    ],
  },
  {
    id: "2026-10-19T14:35-04:00",
    title: "Undo Ask AI from the chat",
    changes: [
      {
        kind: "new",
        text: "Ask AI edits are saved to your chats",
        detail: "Whatever you accept from Ask AI shows up in the chat history with what you asked, and its card can undo it.",
      },
      { kind: "improved", text: "A shorter Ask AI menu, without the disclaimer" },
      { kind: "fixed", text: "Scrolling while Ask AI is open on a phone no longer makes it jump" },
    ],
  },
  {
    id: "2026-10-19T14:10-04:00",
    title: "Hold a page for its actions",
    changes: [
      {
        kind: "new",
        text: "Hold a page in the sidebar to open its Actions",
        detail: "Quick page actions sheet: favorite, edit icon, copy link, duplicate, move to Trash and more. It comes up from \u201c\u2022\u2022\u2022\u201d too.",
      },
      {
        kind: "new",
        text: "Move a page from your phone",
        detail: "Actions \u2192 Move to puts it in Private, Workspace or inside any page.",
      },
    ],
  },
  {
    id: "2026-10-19T13:30-04:00",
    title: "Move pages anywhere by dragging",
    changes: [
      {
        kind: "new",
        text: "Drag a database row onto the sidebar",
        detail: "Drop it on a page to put it inside, or above or below one to place it there. It leaves the database.",
      },
      { kind: "new", text: "Drag a page from the sidebar onto a database to make it a row" },
      { kind: "new", text: "Drop a page on the Private or Workspace heading to move it to the top of that section" },
    ],
  },
  {
    id: "2026-10-19T13:20-04:00",
    title: "Cleaner tables on a phone",
    changes: [
      {
        kind: "improved",
        text: "No drag dots on a phone",
        detail: "Long-press a row to drag it, or lift your finger without moving to open its menu.",
      },
    ],
  },
  {
    id: "2026-10-19T02:55-04:00",
    title: "Resize and move table columns",
    changes: [
      { kind: "new", text: "Resize a table column by dragging the edge of its header", detail: "Each view keeps its own widths." },
      { kind: "new", text: "Drag a column header to move the column" },
      { kind: "new", text: "A row menu on the ⋮⋮ grip", detail: "Open, duplicate, copy a link to or delete a row." },
      { kind: "fixed", text: "The update notice ran off the edge of a phone's screen" },
      { kind: "fixed", text: "A stray \"/\" before the page title on a phone" },
    ],
  },
  {
    id: "2026-10-19T02:25-04:00",
    title: "Drag rows and filter chips",
    changes: [
      {
        kind: "new",
        text: "Drag rows and cards into your own order",
        detail: "In tables, lists, galleries and boards, with a mouse or a finger: on a phone, long-press a row or use its ⋮⋮ grip. Drop into another group or column to change its value.",
      },
      {
        kind: "new",
        text: "Interactive filter chip bar",
        detail: "Each filter is a chip under the toolbar with its own editor. Pick several options at once, compare dates with today (\"is within the past week\"), and match all filters or any one.",
      },
      { kind: "improved", text: "Sorting starts from a searchable list of properties, and sorts reorder" },
      { kind: "improved", text: "Database menus open as a sheet from the bottom on a phone, and swipe down to close" },
      { kind: "fixed", text: "Sort and filter menus stayed on screen after a swipe on a phone" },
    ],
  },
  {
    id: "2026-10-19T02:05-04:00",
    title: "Get your notes out of any device",
    changes: [
      {
        kind: "new",
        text: "Export notes from this device",
        detail: "In Settings, even with the server gone: Markdown, CSV and images in a .zip that imports back into any KestraVault server.",
      },
    ],
  },
  {
    id: "2026-10-18T22:59-04:00",
    title: "Restart when an update lands",
    changes: [
      {
        kind: "new",
        text: "A restart prompt when there's an update",
        detail: "No more quitting and reopening to guess whether it's arrived.",
      },
      { kind: "new", text: "Check for updates", detail: "At the top of What's new, and in the sidebar's ? menu." },
      { kind: "improved", text: "What's new shows the date and time of each update" },
    ],
  },
  {
    id: "2026-10-18T22:32-04:00",
    title: "Undo what Kestra AI changed",
    changes: [
      { kind: "new", text: "Keep or undo Kestra AI's edits", detail: "From the chat or the page, with redo after an undo." },
      { kind: "new", text: "Watch Kestra AI work", detail: "Each step as it happens, the one running now, and a timer." },
      { kind: "new", text: "A heads-up when a reply finishes", detail: "While the chat is closed or the tab is in the background." },
      { kind: "fixed", text: "Editing a cell in an inline database no longer flashes a selection" },
    ],
  },
  {
    id: "2026-10-18T16:32-04:00",
    title: "Exact AI models and swipeable home",
    changes: [
      { kind: "new", text: "The AI picker shows exact model versions", detail: "And the effort levels each model takes." },
      { kind: "new", text: "Swipe between Home, Chats and Inbox on a phone" },
      { kind: "new", text: "Delete chats from the Chats list" },
      { kind: "fixed", text: "Tables fit a phone's width" },
    ],
  },
  {
    id: "2026-10-18T15:37-04:00",
    title: "What's new and AI chat on iPhone",
    changes: [
      { kind: "new", text: "This screen, and a heads-up after an update" },
      {
        kind: "new",
        text: "Mobile Kestra AI sheet",
        detail: "A sheet you pull down to close, with Camera, Photos and Files.",
      },
    ],
  },
  {
    id: "2026-10-18T14:59-04:00",
    title: "Grouping, image crop and AI attachments",
    changes: [
      { kind: "new", text: "Group tables and boards", detail: "By select, status, multi-select or relation, with full group options." },
      { kind: "new", text: "Column calculations under tables", detail: "Count, sum, average, min, max and more." },
      { kind: "new", text: "Attach images, PDFs and text files in the AI chat" },
      { kind: "new", text: "Kestra AI can see the images in your pages" },
      { kind: "new", text: "Crop images right on the page" },
      { kind: "improved", text: "Drop files anywhere on a page" },
    ],
  },
  {
    id: "2026-10-18T12:11-04:00",
    title: "A faster, lighter app",
    changes: [
      { kind: "improved", text: "Loads faster", detail: "A smaller, cached client and compressed replies." },
      { kind: "improved", text: "A much smaller Mac app download" },
      { kind: "fixed", text: "The chat no longer resets while it's open" },
      { kind: "fixed", text: "Search results stay fresh" },
      { kind: "fixed", text: "Cancelling a rename keeps the old name" },
    ],
  },
  {
    id: "2026-10-17T23:44-04:00",
    title: "Touch-friendly editing",
    changes: [
      { kind: "new", text: "A keyboard toolbar, slide transitions and bottom sheets" },
      { kind: "new", text: "Swipe back and haptics in the iPhone app" },
      { kind: "improved", text: "The Mac app shows whether you're on a server or the local workspace" },
    ],
  },
  {
    id: "2026-10-17T17:25-04:00",
    title: "Archive import and new views",
    changes: [
      { kind: "new", text: "Import HTML, Markdown and ZIP archives", detail: "Even a whole workspace, with its databases intact." },
      { kind: "new", text: "Rich formatting preserved on import" },
      { kind: "new", text: "Gallery and List database views" },
      { kind: "new", text: "Archive pages", detail: "Hidden from the sidebar and from AI." },
      { kind: "new", text: "Link an existing page from the slash menu" },
      { kind: "fixed", text: "Phone layouts for Settings, the login page and Recents" },
    ],
  },
  {
    id: "2026-10-17T02:24-04:00",
    title: "iPhone app and richer databases",
    changes: [
      { kind: "new", text: "An iPhone and iPad app that opens your server" },
      { kind: "new", text: "Status, link, time, relation and rollup properties", detail: "With option colors and a Calendar view." },
      { kind: "new", text: "Lock pages from AI", detail: "It only ever sees their titles." },
      { kind: "new", text: "Select several pages in the sidebar", detail: "Move or trash them together; ⌘⌫ trashes a page." },
      { kind: "new", text: "“+” opens a New tab launcher" },
    ],
  },
  {
    id: "2026-10-16T23:03-04:00",
    title: "Split view and command menus",
    changes: [
      { kind: "new", text: "Split view, as grouped tabs" },
      { kind: "new", text: "Compact slash menu and page options" },
      { kind: "new", text: "A phone layout with an account menu" },
    ],
  },
  {
    id: "2026-10-16T20:14-04:00",
    title: "KestraVault is here",
    changes: [
      { kind: "new", text: "Block pages and databases, edited together in real time" },
      { kind: "new", text: "Kestra AI chat", detail: "It can search and edit the workspace, and replies resume." },
      { kind: "new", text: "Connect Claude, ChatGPT or Grok over MCP" },
      { kind: "new", text: "Full-text search across every page" },
      { kind: "new", text: "Pages open instantly and work offline" },
      { kind: "new", text: "A Mac app, local or connected to your server" },
    ],
  },
];

export const LATEST_RELEASE = RELEASES[0]!.id;

/** When a release shipped, in the viewer's time zone. */
export function releaseTime(r: Release): Date {
  return new Date(r.id);
}

/** "Today", "Yesterday", or "Friday, October 16" (with the year when it isn't this one). */
export function releaseDay(r: Release, now = new Date()): string {
  const at = releaseTime(r);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(now) - day(at)) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return at.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(at.getFullYear() !== now.getFullYear() && { year: "numeric" }),
  });
}

/** "10:32 PM". */
export function releaseClock(r: Release): string {
  return releaseTime(r).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** Short, for menus: "10:32 PM" today, "Oct 16" before. */
export function releaseWhen(r: Release, now = new Date()): string {
  return releaseDay(r, now) === "Today"
    ? releaseClock(r)
    : releaseTime(r).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
