# KestraVault web

A self-hostable, block-based collaborative workspace: your data, your server,
and AI on your own Claude subscription or API keys. One container serves
everything: the web app, the API, real-time collaboration, and the SQLite
database.

## What you get

| Area | Features |
| --- | --- |
| **Blocks editor** | Paragraphs, H1–H4, bulleted/numbered/to-do/toggle lists, toggle headings (`>` + space), **columns** (drag a block to the side of another, or `/2 columns` to `/5 columns`; drag the gap to resize; they stack on narrow screens), **equations** (TeX, as a block with `/equation` or inside a line with `⌘⇧E` or `$$x^2$$`), **synced blocks** (`/synced block`, or Turn into: the same content on several pages, edited in any of them; **Copy and sync** and paste to show it on another page, **Unsync** with `⌘⇧G`; whoever can open the page with the original can read it), **tabs** (`/tabs`: several sets of blocks in one place, one showing at a time; click the open tab to rename it, give it an icon or delete it, drag to reorder), **buttons** (`/button`: a click inserts blocks, adds or edits pages in a database, notifies people, asks for confirmation, opens a page or link, messages Kestra AI or sends a webhook, in the order you set; a style, a color and confetti in its block menu), **HTML** (`/html`: a small page that runs inside the page, such as a calculator, a chart or a timer; describe it to the AI, upload a file or write the code. It runs in a sandbox with no network, and can show and change rows of a database once each person allows it), **table of contents** (`/table of contents`: the page's headings, each a click away; a page with two or more also has an outline at its right edge that opens on hover, unless you hide it in the ••• menu), **breadcrumb** (`/breadcrumb`: the path to the page, as links), quote, callout, code, tables (select cells to **merge** them, color or clear them from the blue dot; the grip on a row or column inserts, duplicates, colors, moves or deletes it), images/video/audio/files (paste them, or drag them from your computer onto any part of the page; **crop** an image from its toolbar), dividers, **sub-pages**, and **Link to page** (a block that opens a note you already have). **@-mentions** inside a line: type `@` to mention a person (they get it in their Inbox, if they can open the page), a page (its icon and current title, following renames) or a date ("Today", "Tomorrow 3:00 PM", "December 1, 2026"; a click opens the date picker: type a date or click it on a month calendar, End date, Include time, Remind). `@remind friday 9am` puts in a date that **reminds you**. `[[` or `+` links a page too, and all three can **make a page** that isn't there yet, inside this one or somewhere else, without leaving the line. Paste a page's link and choose **Mention** or URL. Paste any **web address** and choose how it shows: a **Mention** in the line with the site's icon and title, a **Bookmark** card with its picture and first lines, an **Embed** you can use in the page (YouTube, Vimeo, Loom, Figma, Google Maps and Docs, X, Spotify and more, or any site that allows it), or the plain URL; `/bookmark` and `/embed` do the same. Mentions work in a page's title too; everything else reads the title as its words. Drag ⋮⋮ to move a block; click it (or press `⌘/`) for the **block menu**, on one block or all the selected ones: search its actions, turn into another type, a page or a page inside another one, color (`⌘⇧H` applies the last one), copy a link that opens the page at that block (`⌘⌃L`), duplicate (`⌘D`), move to another page with its sub-pages, comments and images, or to a database as rows (`⌘⇧P`), delete, comment (`⌘⇧M`) and Ask AI (`⌘J`), with who last edited it and its word count at the bottom. `/` command menu, Tab to nest, Markdown shortcuts, undo/redo. `⌘F` **finds and replaces** in the page, its title, tabs, toggles and synced blocks included. The ••• menu has **Appearance & layout** (Default, Serif or Mono font, small text, full width, the same for everyone who opens the page) and the page's word count. |
| **Pages** | Sidebar tree of nested pages: **Favorites / Workspace / Private** sections, drag to reorder or nest (or onto a section's heading to move a page there; drag a database row onto the sidebar to move it out of its database, or a page onto a database to make it a row; a page moved inside another, or made inside one with the sidebar's **+**, shows as a page block at the end of it that opens the page, a duplicate goes right below its original, and a moved page leaves its old parent's body; delete a sub-page's block and the page goes to Trash, ⌘Z or the toast's Undo brings it back, cut and paste into another page to move it there; a page trashed from the sidebar leaves its parent's body and comes back to it when restored; an untitled page reads **New page** everywhere), emoji icons, cover images, breadcrumbs, duplicate (with its sub-pages; a database with its rows and templates, or **without content**), Archive (hide pages from the sidebar and from AI without deleting them), Trash with restore, full-width toggle, ⌘K search across titles and content, Markdown import and export. Images and files you add are stored on your server, readable only by people who can open the page. |
| **Import & export** | **Import** Markdown, text, CSV, HTML, `.zip` archives, or a KestraVault device backup from **Import** in the sidebar (select every part of a split `.zip` export together). Preserves pages and sub-pages, icons and covers, callouts, toggles, to-dos, colors, code, math, tables, images, and structured databases with typed columns, colored options, number formats, sorts, descriptions, files, IDs, and relations between databases. **Export** any page as Markdown, databases as CSV + Markdown, or your full offline workspace as a portable `.zip` backup. |
| **Databases** | A page can be a database whose rows are child pages, with typed properties (text, number, select, multi-select, **status** with To-do / In progress / Complete groups, date (a day, a time, or a range with an **End date**, shown "Oct 1 → Oct 5", with a **reminder** if you want one), checkbox, person, **files & media**, URL, email, phone, **place** (search for an address, or use where you are), created time and by, last edited time and by, **ID**, **button**, **relation**, **rollup** and **formula**), with colored options. A files cell holds several uploads or links (drop, paste or pick them; pictures, video, sound and PDFs open full screen). An ID counts up and can have a prefix: `TASK-42` is found by ⌘K, opens at `/TASK-42` and is never reused. A button column runs its steps for the row it's in. A formula computes each row's value from its other properties (`prop("Points") * 2`, `if(prop("Done"), "✅", "")`, `dateBetween(prop("Due"), today(), "days")`), with a live preview and errors in its editor; it filters, sorts, groups and calculates like the number, text, checkbox or date it produces, and follows a renamed property. The title column can be renamed (e.g. "Company" instead of "Name"), and numbers take display formats (commas, percent, dollar, euro, pound, yen and more), set from the column's menu; so does a number a formula or rollup works out. The ⓘ in that menu says what a property is for. A relation links a row to rows of another database (or its own) and shows them as page chips with a picker; turned two-way, the other database gets a matching property. A rollup counts, sums, averages or lists a relation's linked rows. Linking is permission-checked and trash, restore and delete keep links honest. **Table** (grouped under collapsible headers by any property but a rollup: a row with several values shows in each of its groups; dates group by day, week, month, year or relative to today, text exactly or by first letter, numbers into ranges, a status by option or group; groups sort, reorder by drag, hide, and hide when empty; a footer under each column counts, sums, averages or finds the earliest / latest date, for the table and for every group, picked in the footer or from the column header's **Calculate**), **Board** (columns by any property but a rollup, with the same group settings as a table: a card with several values shows in each of its columns; drag a card between columns to set its value; sort, reorder, hide and hide-empty columns from **Group**), **Calendar** (rows placed by a date, a range on every day it covers, drag to reschedule; as a month, or a **week with its hours**: drag a row to a time, drag its edge to change how long it takes, drag over empty hours for a new one; weekends can be left out), **Timeline** (each row a bar from its date's start to its end on a time axis zoomed by day, week or month, with a Today button; drag a bar to move it, drag its ends to resize, click an undated row's lane to date it; the row titles sit in a table on the left that can be hidden), **Gallery** (cards with each row's cover, page content or a file from it, icon, title and chosen properties, in three sizes), **List** (one compact line per row), **Feed** (each row a post to scroll through: who wrote it, its title, properties and page, with reactions and comments under it) and **Map** (a pin for each row, where its place property says; pins that would overlap share one) views, each with its own filters, sorts and shown properties (the view's **Properties** menu). Filters and sorts sit in a bar of chips under the toolbar: pick a property from a searchable list, choose several options at once ("is any of"), compare dates with days relative to today or ranges ("is within the past week"), and keep rows that match all filters or any one. **Conditional color**, in a view's menu, gives rows a background by what's in them (Due is before today: red), or in a table only that property's cell. An **advanced filter** mixes and / or in nested groups, up to three levels. Click the number by a board column's name to show a sum, average or other calculation instead of the card count. A table column's menu filters, sorts, groups, wraps, hides or adds a column beside it. Drag rows and cards into your own order, and between groups or board columns to change their value. In a table, drag a header's edge to resize its column (each view keeps its widths), drag a header to move the column, and click a row's ⋮⋮ grip to open, duplicate, copy a link to or delete it. **Pick several rows** with the boxes in the margin to set a property on all of them, or move, duplicate or trash them together. View tabs drag into order, and the ones that don't fit wait in "3 more…". `/database` adds one inline (or `/board`, `/timeline`, `/gallery`, `/list`, `/feed`, `/map` to start on that view); "Database - full page" adds it as a sub-page. **Templates** for new rows (the New button's ▾) hold a title, icon, property values and a body; today's date, the time and whoever makes the row are filled in where a template says @Today, @Now or @Me, and **Duplicate every…** in a template's ••• menu makes the server add its row by itself: every day, on chosen weekdays, monthly or yearly. **CSV:** `/csv` or Import in the sidebar turns a file into a database, **Merge with CSV** in a database's ••• menu adds its rows to that one, and **Export** there saves a view (or everything) as CSV, with the rows' pages as Markdown if you want them. Opening a row shows its properties above the page body. |
| **Forms** | `/form` in a page, or a database's **+ → Form**: each question fills a property, and each response becomes a row. Text, multiple choice, date, person, files, number, checkbox, email, URL and phone questions; required ones, descriptions, long answers, a dropdown or a list, a maximum to choose; drag to reorder, and **conditional logic** shows a question only after a certain answer. An icon, a cover, a description, and the button and thank-you screen in your words. **Preview** fills it in. **Share form** gives its link: for people in the workspace, or for **anyone on the web** without an account (after `./kv public on`; anonymous, rate limited, and with nothing else of the workspace in reach). It can tell people in their Inbox about each response, and be closed. |
| **Backlinks** | "2 backlinks" under a page's title: the pages that mention or link to it, with the lines that do. Click a line to go there. Only pages you can open are listed, and ones only you can see say **Private**. Keep the list open under the title, or hide it for a page in its ••• menu. |
| **Page preview** | Rest the mouse on a mention, a sub-page or a link to a page (in a page, a comment or the chat) for a card with its icon, title and first lines, or a database's first rows. Works offline. |
| **Collaboration** | Real-time co-editing (Yjs CRDT), live cursors with names, presence avatars, **Edited 7m ago** in the page header (marked **AI** when an agent made the latest change; it opens the page's **Activity**: who edited it and with which agent, MCP client or app, such as "Edited by Alex with Claude", down to who created it; click a line to see what it changed and where, the changed lines among the text around them under the heading they're in, and click a change to scroll the page to it), **comments**: select some text and press `⌘⇧M`, and the thread sits in the margin beside it (a bubble when the page is narrow), with replies, reactions, @-mentions, resolve and re-open; **Add comment** above the title discusses the whole page, and **Discussions** in the header lists every thread. Mention **@Kestra AI** in one and it answers there, making the change you ask for with Undo and Keep. **Suggested edits**: turn on **Suggest edits** (the page's ••• menu, `⌘⇧⌥X`, the block menu or the selection toolbar) and what you type, delete or format shows as a suggestion with a card beside it, to accept, reject or discuss; Discussions has **Accept all** and **Reject all**, and until it's accepted a suggestion isn't in the page for search, AI, exports or copies. An Inbox has other people's comments, replies to yours and the times someone @-mentioned you (a click opens the page at that line) and, under **All updates**, everyone's page history (new pages, edits batched per person with the lines added and removed, renames, Trash, comments, a database row's property values, columns and views, comments resolved, reopened or deleted; changes an agent made as you named after its token, app or Kestra AI; **Restore** on an entry puts the page back as it was before it; `server/activity.ts`), invite links, private pages that only their owner sees, pages locked from AI (AI sees only their titles). |
| **Offline** | Every device keeps a **full copy** of the workspace you can open (every page's text, the sidebar, databases, My Tasks), downloaded in the background and kept current, so you can keep reading and writing when you're away from home, have no connection, or the server is down. Pages open from that copy; edits to page text merge with everyone else's when the server is back (Yjs). New pages and rows, renames, icons, moves, Trash, favorites and database values made offline wait on the device and are sent in order once the server answers; a corner pill says "Offline · 3 changes to sync". ⌘K searches the copy. Every image and file is downloaded too, so the whole workspace is available offline; ones you add offline show right away and upload later. Needs the server: AI, comments, database columns and views, import, settings, invites. Signing out deletes the copy. **If the server is lost for good**, Settings → General → **Export notes from this device** works with no server: it saves everything the device holds as a .zip (each page as Markdown in folders that follow the page tree, databases as CSV, the images and files it has, writes still waiting included, plus a `kestravault.json` that keeps it all exactly). Import that .zip from the sidebar on any KestraVault server and the pages, their nesting, private pages, icons, databases and images come back. How it works: [`src/offline`](src/offline). |
| **What's new** | When the server gets an update while the app is open, a toast offers **Restart** (no need to quit and reopen); **Check for updates** (top of What's new, and the sidebar's **?** menu) asks right away. After an update the app says so the first time it opens; that toast and the sidebar's **?** menu (the account menu on a phone) open **What's new**: every update on a timeline by day, with the time it shipped and what was added, improved and fixed. |
| **AI (Claude)** | **Edit with AI** on any text selection (improve, fix grammar, shorter, longer, simplify, change tone, translate, explain, find action items; then Replace / Insert below / Try again). **Space on an empty line** or `/ai` to write (continue, summarize, action items, table, anything). Whatever you accept from either is saved to the chat history with what you asked, where its card can undo it. **⌘J chat** about this page, the whole workspace (with cited page links), or nothing; text selected in a page (or blocks, from ⋮⋮ → Ask AI) goes with the question as a chip; attach images, PDFs and text files (📎 or +, paste or drop) and the AI reads them; pick the model (with its provider's logo and exact version, e.g. Claude Opus 5.5, read from Claude Code) and, for models that think, the reasoning effort (Low / Medium / High / Extra high / Max, as each model allows); on a phone it opens as a sheet you pull down to close; chats saved as threads on the server, where replies keep writing if you close the tab and resume when you come back, and deleted from the Chats list's ••• menu; "Add to page". |

## Run it on your server

**Home server:** follow [`deploy/README.md`](deploy/README.md). It runs the
image CI publishes on every merge to `main`, with one script (`deploy/kv`)
for installing, automatic updates (backup first, rollback if a build won't
start), backups and restores. HTTPS and remote access come from Tailscale.

**Build from source instead** (no registry, no auto-updates):

```bash
cd kestravault/apps/web
cp .env.example .env
docker compose up -d --build
```

Either way, open `http://<server>:3000`. The first visitor creates the
**owner** account and names the workspace. Invite others from **Settings →
Members** or the **Share** button; each invite link works once and expires
after 7 days. Forgot a password? The owner makes a one-time reset link in
**Settings → Members → Reset password** (it works once, for 24 hours, and signs
that person out everywhere); a locked-out owner runs `./kv reset-password
<email>` on the server. Anyone can change their own password in **Settings →
General**. The app backs up its database to `data/backups/` on every start
and every day.

## Desktop app

**Settings → Desktop app** hands out the Mac app ([`apps/web-desktop`](../web-desktop/README.md)).
It arrives by itself: every change to `apps/web-desktop` on `main` builds the
`.dmg` in CI (`.github/workflows/desktop-release.yml`) and publishes it to
GHCR as `ghcr.io/ryantl/kestravault-desktop`, and the server's `deploy/kv`
pulls it on install and every update, dropping it into
`data/desktop/auto.dmg` with an `auto.json` sidecar (name, version, digest).
The owner can still upload a `.dmg` there (build it with
`pnpm --filter @kestravault/web-desktop dist:mac`); an upload overrides the
automatic build until they remove it. Both live in `data/desktop/`, outside
the database backups, and are checked to really be disk images
(`server/desktop.ts`). The tab shows the version and where it came from.
Everyone in the workspace can download it, and **Open in app** opens the
installed app already connected to the server they're on (a
`kestravault-pages://connect` link).

## Responsive web & touch support

The web app adapts cleanly to touch screens and narrow viewports with bottom
sheets, a keyboard formatting toolbar, and swipe navigation between Home, Chats,
and Inbox.

## Connect an AI provider

Open **Settings → AI → Models** and connect one or more of Claude,
ChatGPT and Grok. Every model from the connected providers shows up in the
model pickers.

**Claude (your Pro/Max subscription, no API bill).** The AI runs through the
**Claude Agent SDK**, the same engine as Claude Code:

1. On any computer with Claude Code installed, run `claude setup-token` and sign in.
2. Copy the token it prints (it starts with `sk-ant-oat`).
3. Paste it under **Claude** and click **Connect**. Alternatively, set
   `CLAUDE_CODE_OAUTH_TOKEN` in `.env`.

Usage counts against your plan's limits, which everyone in the workspace
shares. An `ANTHROPIC_API_KEY` also works as a pay-as-you-go fallback.

**Grok on your SuperGrok or X Premium plan.** Under **Grok**, click **Sign in
with Grok**, open the link it shows (accounts.x.ai) on any device, and approve
the code. The server keeps the sign-in and renews it on its own; usage counts
against your plan. This is the sign-in xAI's Grok CLI uses, not an API xAI
offers to other apps, so xAI may turn some plans away (the app says so) or
change it. An API key keeps working either way, and a plan sign-in is used
before a key when both are set.

**ChatGPT and Grok (API keys, billed per use).** ChatGPT Plus/Pro plans can't
be used by other apps, so ChatGPT takes an API key, and Grok can too: create
one at [platform.openai.com/api-keys](https://platform.openai.com/api-keys) or
[console.x.ai](https://console.x.ai) and paste it under **ChatGPT** or
**Grok** (or set `OPENAI_API_KEY` / `XAI_API_KEY` in `.env`). The model list
comes live from each provider, so new models appear without an update.

Keys stay on the server and are never sent back to the browser. No model gets
any of Claude Code's built-in tools, so none can touch the server's files,
shell or network. In the ⌘J chat (with page or workspace context on), Claude
can also use the workspace's own tools, the same ones the MCP server below
offers, run in-process as the person chatting: it can search and read pages
and, when asked, create or edit them ("find my notes on X and add a summary to
page Y"). It can also look at the images in your pages (PNG, JPEG, GIF and
WebP up to about 3.7 MB) to describe a diagram or read a screenshot. ChatGPT
and Grok stay text-only.

You can watch Kestra AI work and undo or keep every change it makes. While it
runs, the chat shows the steps it has finished, the one running now ("Reading
Roadmap…") and how long it has been going; when it's done that folds into
"Worked for 42s · 6 steps". If it changed pages, a card under the answer lists
them with **Keep** and **Undo**, and each changed page shows the same choice in
a banner until you pick one. Reviews don't stack up: asking again in the same
chat keeps what the earlier replies changed (each still has **Undo**), and Keep
on a page's banner keeps every reply waiting on that page. Undo puts every page back as it was just before
the AI's first edit and moves pages it created to Trash; **Redo** brings its
version back. If someone edited a page after the AI, you're asked first, since
undo replaces those edits too. Database columns, views and comments the AI
changed stay as they are.

It also remembers what it did (`server/ai-memory.ts`). With each message Claude
gets a record of its earlier replies in the chat: which pages they changed, in
which sidebar section, and every value before and after. So follow-ups like
"leave the workspace ones out" or "put the titles back" work. Two tools only
the chat has do the rest: `list_my_changes` looks further back, in your other
chats too, and `undo_my_changes` takes back all or part of an earlier reply
(some pages, and only what that reply changed on them). Anything edited since
is left alone until you say so, an undo can itself be undone from its card, and
pages locked from AI since then stay out of its reach. In "whole workspace"
context it also sees the sidebar's top-level pages by section.

Close the chat mid-reply and a toast (or a system
notification, if the tab is in the background) says when it's finished.

Files attached in the chat (images, PDFs, text and code files) are stored on
the server for the person who added them only, and sent with that chat's
replies: Claude and ChatGPT read images and PDFs, Grok reads images; text files
go in as text for every model. Big photos are scaled down in the browser first.

## Connect AI agents (MCP)

Kestra is an **MCP server**, so AI agents can work in your workspace: search
and read pages, write notes, and save structured things like leads into
databases ("save these leads in my Kestra"). An agent acts as the person who
made its token, so it sees and edits exactly the pages that person can.
What it changes shows in the Inbox under **All updates** with the token's name
("Grok bot as you edited Roadmap"), with every line it added and removed (or
the row values, columns, views and comments it changed), and **Restore** puts
them back as they were before.

1. In the app, open **Settings → AI → MCP server** and create a token. It's shown
   once, so copy it then. Revoke it there any time.
2. Point your agent at `https://<server>/mcp` with the header
   `Authorization: Bearer <token>`:

   - **Claude Code:**
     `claude mcp add --transport http kestra https://<server>/mcp --header "Authorization: Bearer <token>"`
   - **Cursor, Windsurf and others whose MCP config takes a URL:**
     `{"mcpServers": {"kestra": {"url": "https://<server>/mcp", "headers": {"Authorization": "Bearer <token>"}}}}`
   - **Claude Desktop** (`claude_desktop_config.json`), through the `mcp-remote` bridge:
     `{"mcpServers": {"kestra": {"command": "npx", "args": ["-y", "mcp-remote", "https://<server>/mcp", "--header", "Authorization: Bearer <token>"]}}}`

**Claude, ChatGPT and Grok** (web, desktop and phone apps) call connectors
from their own servers, so they use the public connector: run `./kv public on`
on the server
([deploy/README.md](deploy/README.md#5-let-claude-chatgpt-and-grok-connect-optional)),
then add `https://<server>.<tailnet>.ts.net:8443/mcp` as a custom connector
(Grok: grok.com/connectors → New Connector → Custom). Grok Bot and the xAI API
take that URL plus an `Authorization: Bearer <token>` header with a token from
above. The apps sign in with OAuth (dynamic client registration, PKCE), and you approve
each app on a consent page. Funnel publishes only `/mcp`, `/oauth/*`, the
`/.well-known` discovery documents and `/form` (forms someone shared on the web; any other
form answers as if it didn't exist). The server also refuses any other path
that arrives through Funnel. Failed sign-ins on the public page are rate
limited.

Tools: `list_automations`, `save_automation`, `delete_automation`, `search_pages`, `search_places` (an address and its point, for a place property), `list_pages`, `get_page`, `view_image`, `create_page`,
`append_to_page`, `replace_page_content`, `convert_table_to_database`,
`update_page`, `trash_page`, `get_database`, `create_database`, `update_database`, `add_database_property`,
`update_database_property`, `duplicate_database_property`, `delete_database_property`, `create_database_view`,
`update_database_view`, `delete_database_view`, `create_linked_database_view`, `query_database`,
`add_database_rows`, `import_csv` (a new database, or rows for one), `update_database_row`, `update_database_rows` (the same values on many), `create_database_template`,
`update_database_template`, `delete_database_template`, `list_comments`, `add_comment` (on the page, on a
quote from it, or as a reply), `update_comment` (resolve, reopen, react, edit), `delete_comment`,
`suggest_edits` (changes someone accepts or rejects; `append_to_page` and `replace_page_content` take
`suggest: true` too), `resolve_suggestion`, `list_skills`, `get_skill`, `save_skill`,
`search_memory`, `save_memory`, `forget_memory`, `list_routines`, `save_routine`, `delete_routine`,
`list_backlinks`, `get_page_history`, `get_page_version`, `restore_page_version`, `list_trash`, `restore_page`. Bodies are read and
written as Markdown. An inline @-mention is `@[label](/p/<page id>)`,
`@[name](user:<user id, email or name>)` or `@[label](date:2026-12-01)` (also
`date:2026-12-01T15:00`, or a range `start/end`, and `?remind=30m` for a reminder); the label is spelled out on
read and ignored on write. A single newline is a line break inside a paragraph (read
back with a `\` at the end of the line); a blank line separates blocks, and list
items stay on consecutive lines. `[TOC]` on its own line is a table of contents, `<breadcrumb/>` the path to the page. In a table, `<<` is a place merged into the cell on its left and `^^` into the one above. Tabs are `<tabs>` around a `<tab icon="📋">` each, with the name on the line after the opening tag, a blank line and Markdown. `<bookmark url="https://…">caption</bookmark>` is a link as a card,
`<embed url="https://…"/>` is a video, map or site in the page, and `@[title](https://…)` mentions a link in a line. A button is `<button icon="🚀" style="primary">`, its name on the next line, a blank line, its steps as a JSON list in a code block, and `</button>`; agents name databases, properties, options and people in it, and the server keeps ids. An HTML block is `<html-block name="Loan calculator">` with its whole code in a ```` ```html ```` fence, and `</html-block>`; `<meta name="kestra:reads" content="Tasks">` (or `kestra:edits`) in the code gives it a database through `window.kestra`, once the person looking allows it. A picture on its own line (`![caption](https://…)`)
is copied into the page so it doesn't depend on that link. `get_page`
reads it back as `![caption](/api/files/<id>)` and lists it under `images` for
`view_image`. A picture that can't be fetched stays as the line "Image not loaded: …"
and the rest of the page is still saved. Database values, filters and sorts go by property and
option name, and relations by the linked rows' titles (`add_database_property`
takes `relation: {database, two_way}`, `rollup: {relation, property, function}` or `formula: {expression}` (`get_database` and `query_database` return formula values, and each formula's result type); a number, or a formula or rollup that works one out, takes `number_format` such as `euro`; any property takes a `description`; an ID takes `prefix`, and `TASK-42` works wherever a page id does; a place is `{name, address, lat, lon}`; a files value is a list of links, `/api/files/<id>` ones or `{url, name}`; a button takes its steps as `actions`; a template takes `repeat` (`{every, unit, days, on, time, …}`), and `today`, `now` and `me` as values that are filled in for each row; `create_database` takes `title_property` to name the title column, and the title column answers to that name in filters and sorts; made inside a page, a database shows inline in its body unless `inline: false`; `convert_table_to_database` turns a Markdown table already on a page into an inline database with typed columns, and a page write whose table looks like a database comes back with a `databaseHint` saying so; `update_database_view` takes `type` to change a view's layout, `calendar_show` and `show_weekends` for a calendar, and `color_rules` for conditional color). Agents can build whatever a person can: columns of any type,
options with colors, saved table / board / calendar / timeline / gallery / list / feed / map / chart / dashboard / form views with filters, and
filtered queries ("tasks due this week that aren't done"). The built-in chat
gets all of these except `trash_page` and `delete_database_property`. Writes to
a page that's open show up live, and "deleting" moves pages to Trash.

**Skills.** A page of instructions the AI follows when you run it, or by itself when a
request fits the page's Description. ••• → **Use as AI skill** makes any page one;
on a database it makes every row one. Each person turns skills on for themselves
under **Skills** (`/skills`), which also uploads and downloads them as a SKILL.md
with its files. Run one with `/` in the chat, from Edit with AI, the block menu or
`/` in a page. Agents connected over MCP get them as tools and as prompts
(`server/skills.ts`).

**Memory.** What you want every AI you use to know about you, told once: "remember
that I prefer short answers", in Kestra's chat or in any connected agent. It's kept
in **Memories**, an ordinary private database with a page per topic and the agent
that saved it, made the first time something is saved. Kestra's chat gets it with
every new conversation; other agents look things up with `search_memory`. Edit or
delete a page there and they all follow. Lock the database from AI to turn memory
off. Settings → MCP server has a prompt to paste into an agent so it uses memory
without being asked (`server/memories.ts`).

**Reminders.** A date can remind you: type `@remind friday 9am` in a page, or pick
**Remind** in any date's picker, a database date too. It goes to your Inbox, shows a toast
and a notification from your computer while the app is open, and on the iPhone app a
notification with the app closed. If the line @-mentions people, it reminds them instead.
Times are in your own time zone (`server/reminders.ts`).

**Routines.** Something Kestra AI does for you on a schedule: "every weekday at 8, tell
me what's due". Ask for it in the
chat, or use **Routines** (`/routines`) to add, change, pause or run one now. The
server runs it with every app closed, as you, with the chat's tools and limits. Each
routine has one chat it answers in, and every run shows up in your Inbox. Times are in
your own time zone. A run stops after 10 minutes or $1 at API prices, one that's over 6
hours late because the server was off is skipped, and a routine that fails 5 times in a
row pauses itself (`server/routines.ts`, `server/routine-runner.ts`).

**Lock from AI.** A page's ••• menu has **Lock from AI**: that page and every
sub-page show AI only their titles (marked `lockedFromAi`). MCP agents and the
built-in chat can find them by title and list them, but get no body, property
values, snippets or filter matches, and every tool that would change them is
refused. Rollups read by AI leave out linked rows that are locked, and a
two-way relation can't link or unlink them. The chat leaves them out of page and workspace context, and Ask AI,
Space and `/ai` are off on them. The server enforces it (`aiLockedIds` in
`server/pages.ts`); no tool can unlock a page, only a person in the app.

**Archive.** A page's ••• menu (or a multi-selection) has **Archive**: the page
and its sub-pages leave the sidebar, their databases' views and My Tasks, and
AI can't see them at all: no title, no search hit, no list entry, and every
tool treats them as not found. The chat leaves them out of workspace context,
and Ask AI is off on them. They stay readable in the app: the sidebar's
**Archive** list (next to Trash) opens or unarchives them, ⌘K search still finds
them, and a page opened from there shows an Unarchive banner. Enforced on the
server (`archived_at`, `archivePage` and the default of `listVisible` in
`server/pages.ts`); no tool can archive or unarchive a page.

**Buttons.** What a button's steps change is done by the server as whoever
clicked it, with that person's permissions (`server/actions.ts`); a button on a
page someone else made can't do more than they could by hand. **Send webhook**
posts JSON to public addresses only. To reach something on your own network
(Home Assistant, n8n), name its host in `KV_WEBHOOK_HOSTS` (comma-separated) in
the server's environment.

## Develop

```bash
pnpm install
pnpm --filter @kestravault/web dev:server   # API + collab on :3000 (Node ≥ 22.18 runs the .ts directly)
pnpm --filter @kestravault/web dev:client   # Vite on :5173, proxies /api and /collab
```

`KV_AI_MOCK=1` makes the server stream canned AI answers, so you can test the
AI flows without a Claude connection.
`pnpm --filter @kestravault/web test | typecheck | lint` must pass.

## Architecture & data model

| Concept | How KestraVault implements it |
| --- | --- |
| **Blocks** | Inside a page, BlockNote blocks (`blockContainer` → typed content + nested `blockGroup`). "Turn into" swaps the block type while preserving its content. |
| **Page tree** | Pages are SQLite records with an upward `parent_id` pointer (`server/pages.ts`). The sidebar tree is built from parent pointers, and in-document sub-page blocks act as downward links. |
| **Inherited permissions** | `private_owner` is derived from the root ancestor and re-derived for an entire subtree on move (`updatePage`). Both the HTTP API and the collaboration WebSocket enforce access server-side. |
| **Structural indentation** | Pressing Tab nests blocks as real structural children inside the previous sibling. |
| **Real-time co-editing** | Body edits are Yjs CRDT updates synced over WebSocket and debounced to SQLite via Hocuspocus. Metadata changes (tree, comments, members) trigger lightweight SSE notifications (`/api/events`) so clients refetch updated state. |
| **Local cache & offline sync** | Each page's Yjs doc is cached in IndexedDB (per user, cleared on sign-out) and synced in the background (`POST /api/sync/docs`, `src/offline/sync.ts`). Images and files cache via the service worker (`src/offline/sw.js`). Plain-text/Markdown snapshots are derived server-side on save for search and AI context. |
| **Offline write queue** | Offline mutations (`src/offline/ops.ts`: create page/row with client-generated UUID, patch, Trash, favorite, row values) apply optimistically, persist in an IndexedDB outbox, and replay idempotently on reconnect (`src/offline/net.ts`). |
| **Databases** | A database is a page with a schema (`db_properties`) and views (`db_views`); rows are child pages whose typed values live in `db_values` (`server/databases.ts`). Row titles are ordinary page titles, so search, Trash, and permissions work uniformly. Relations store linked row IDs, filtered server-side by permissions. |
| **Built-in AI** | Selection edits, Space-to-write, `/ai`, and side chat live in `src/editor/AiPrompt.tsx` and `src/components/ChatPanel.tsx`. Prompts and workspace context selection run server-side (`server/prompts.ts`) with permission checks. |

### Layout

```
server/            Node + Hono + Hocuspocus (no build step; Node strips TS types)
  index.ts         HTTP API, SSE events, AI streaming, static files, /collab WebSocket
  db.ts            SQLite schema (node:sqlite — no native modules)
  auth.ts          owner/member accounts, scrypt passwords, sessions, invites, password resets, agent tokens
  pages.ts         page tree, permissions, trash, Yjs → Markdown snapshot, search
  restore.ts       puts a page back as it was before an entry in its history, or out of Trash
  databases.ts     database schema, typed row values, relations and rollups, saved views
  db-migrate.ts    schema migrations SQLite can't do with ALTER (drops the old type CHECKs)
  ai.ts            Claude Agent SDK on your subscription token (built-in tools disabled)
  ai-tools.ts      the chat's in-process workspace tools (mcp.ts's handlers, as the user)
  ai-changes.ts    snapshots of pages before the chat edits them: keep / undo / redo per reply
  ai-memory.ts     what the chat remembers doing: the record of earlier replies, its look-back and undo tools, the sidebar outline
  prompts.ts       system prompts + workspace context selection
  threads.ts       saved chat threads; replies stream into their row server-side, readers resume from an offset
  reminders.ts     reminders on dates: when each is due, for whom, and the Inbox entries they become
  routines.ts      what Kestra AI does on a schedule: each person's routines and their runs
  routine-runner.ts  runs the ones that are due, each in a chat of its own
  attachments.ts   files added to chat messages (images, PDFs, text); readable only by their uploader
  mcp.ts           MCP server for AI agents (tools over JSON-RPC at /mcp)
  oauth.ts         OAuth 2.1 for connectors: clients, grants, codes, tokens
  oauth-http.ts    discovery, registration, token endpoints + the consent page
  markdown.ts      Markdown → BlockNote Yjs blocks, for server-side writes
  import.ts        POST /api/import: a converted page tree (bodies, databases, rows) in one transaction
  files.ts         uploaded images and files, stored in SQLite, served only to people who can open their page
shared/            Code both sides load: property/view/option vocabulary and relation/rollup settings
                   (dbschema.ts), rollup calculations (dbrollup.ts), the filter/sort logic views
                   and query_database share (dbquery.ts), table and board grouping and column
                   calculations (dbgroup.ts)
src/               React + BlockNote client
  editor/          PageEditor (collab, slash menu, Space-for-AI, selection toolbar), custom blocks, AI card
  database/        Table/Board/Calendar (WeekGrid: its week)/Timeline/Gallery/List/Feed/Map/Chart views, cell editors, relation picker and rollup settings, option editor
  components/      Sidebar, PageView, ChatPanel, CommentsPanel, Search, Settings, Auth
  importer/        Archive & backup import: zip reader/writer, HTML/Markdown/CSV converter, editor paste handler, device-export import
  offline/         the device's full copy: answers from it, queues writes when the server is out of reach, exports it as a .zip
                   (net.ts, ops.ts), downloads every page (sync.ts), the service worker (sw.js)
```

### Maps

Looking up a place and drawing a map are the two things a database asks outside
services for, and only when someone does them:

- The words typed in a place's search go from the server to
  [Photon](https://photon.komoot.io), a free search over OpenStreetMap for light
  use. For more than that, run your own and set `KV_GEOCODER=https://…`, or
  `KV_GEOCODER=off` to have no search (places can still be typed, or given as
  coordinates).
- Whoever looks at a map gets its drawings from
  [OpenFreeMap](https://openfreemap.org), so it sees which areas they look at.
  `KV_MAP_STYLE` names other MapLibre styles (one, or a light and a dark one
  with a comma between), such as your own OpenFreeMap; `off` turns maps off.

### AI Autofill

A text, select or multi-select property can be filled in by AI from each page: column menu → Edit property → AI Autofill. It uses the workspace's Claude connection, two pages at a time, and skips pages locked from AI.

### Calendar feeds

A calendar or timeline view's menu copies an address that Apple Calendar can subscribe to. The address is the key, so treat it like a password; "Stop this feed" ends it. It's never served publicly, so only devices that can reach the server can use it.

### Presenting, printing and locking

A page's ••• menu can show it as slides (split at dividers, or at its biggest headings), print it or save it as a PDF, and lock it. A locked page can be read and commented on but not edited, by people or agents, until someone unlocks it.

### Automations

⚡ above a database sets up what it does by itself: when a page is added, a property is edited or a time comes round, run the same actions a button can. The server runs them (`server/automations.ts`) with the permissions of whoever last changed the automation, and one never sets off another. After three failures in a row it turns itself off and says so in that person's Inbox. An automation can also start from outside: “Webhook received” gives it a private address that takes a JSON `POST`, for an iPhone Shortcut or a script that can reach the server. Webhooks it sends use the same address checks as buttons do.

### Known limits

- Offline, only the writes listed under **Offline** work; the rest say "You're offline". Two devices renaming the same page (or setting the same database cell) while both offline: the one that syncs last wins. A page made from a template and never opened has no text in the copy until it's opened online once.
- Export from this device has what the device has: images and files only if they were viewed on it (or added on it), a page written as Markdown by AI or an agent and never opened comes back from its Markdown text, and archived pages come back as ordinary pages. Imported pages get new ids, so old `/p/…` links from outside the workspace don't carry over (links between the imported pages do). Database views other than the first view's hidden columns and sort aren't kept; formula-like columns (created/edited time, rollups) are left out, and people become their names as text.

- One workspace per server.
- Databases support Table, Board, Calendar, Timeline, Gallery, List, Feed, Map, Chart, Dashboard, and Form views.
- Page titles are page metadata saved with last-writer-wins, not part of the CRDT.
- Uploaded files are capped at 25 MB each and live in the SQLite file (so backups include them).
- Archive imports preserve one default table view per database (including sort), typed columns, files, and inter-database relations; computed columns (formulas/rollups) import as static values, people/places as text, and button columns are omitted.
