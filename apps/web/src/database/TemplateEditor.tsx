import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { withCollaboration } from "@blocknote/core/yjs";
import { docToken } from "../../shared/docversion.ts";
import { filterSuggestionItems } from "@blocknote/core";
import { FormattingToolbar, FormattingToolbarController, SuggestionMenuController, getFormattingToolbarItems, useCreateBlockNote } from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import { CalendarDays, Check, ChevronDown, Clock, Smile, UserRound } from "lucide-react";
import { uploadFile, type DbTemplate, type Property, type PropertyValue, type User } from "../api";
import type { Workspace } from "../store";
import { schema, type Editor } from "../editor/schema";
import { TableCells, TableTools } from "../editor/TableTools";
import { SlashMenu, byName, type SlashItem } from "../editor/SlashMenu";
import { blockItems } from "../editor/slashItems";
import { atWordStart, itemsOf, templateChoices } from "../editor/mentionMenu";
import { mentionWords } from "../editor/mentionWords";
import { EquationShortcut } from "../editor/Equation";
import { TabsExtension } from "../editor/Tabs";
import { ToggleShortcut } from "../editor/toggles";
import { pasteHandler } from "../importer/paste";
import { useIsTouch } from "../mobile";
import { useMentionField } from "../components/MentionField";
import { openLink } from "../openLink";
import { PageIcon } from "../components/PageIcon";
import { EmojiPicker } from "../components/EmojiPicker";
import { DatePicker, Person, Popover, PropertyCell, PropertyIcon, anchorOf, formatDateValue, type Anchor } from "./cells";
import { RepeatMenu } from "./RepeatMenu";
import { hasMention, parseRichTitle, plainTitle, richTitle, type TitlePart } from "../../shared/mention.ts";
import { everyText } from "../../shared/repeat.ts";
import { makeLinkContext } from "./relation";
import type { DatabaseHandle } from "./useDatabase";

// ── Editing a template ───────────────────────────────────────────────────────
// opens a template like a page, under a banner saying it's a template.
// Here it's a sheet over the app: its title, icon and property values (saved
// on the template), and its body, a live document of its own ("template:<id>")
// that rows made from it copy. A date can be "Today" or "Now" and a person
// whoever makes the row, in the values and with @ in the title and body.

const collabUrl = () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/collab`;

export function TemplateEditor(props: {
  template: DbTemplate;
  databaseId: string;
  databaseTitle: string;
  handle: DatabaseHandle;
  ws: Workspace;
  user: User;
  onNavigate: (path: string) => void;
  onClose: () => void;
}) {
  const { template, handle, ws, onClose, onNavigate } = props;
  const [repeating, setRepeating] = useState<Anchor | null>(null);
  const [picker, setPicker] = useState<{ top: number; left: number } | null>(null);
  const links = useMemo(() => makeLinkContext(ws.pages, (id) => onNavigate(`/p/${id}`)), [ws.pages, onNavigate]);
  const properties = handle.data?.properties ?? [];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !picker && !repeating && !document.querySelector(".db-popover") && onClose();
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose, picker, repeating]);

  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal db-template-editor" role="dialog" aria-label="Edit template">
        <div className="db-template-banner">
          <span>
            You're editing a template in <strong>{props.databaseTitle || "Untitled"}</strong>
          </span>
          <button className="db-template-every" aria-haspopup="dialog" aria-expanded={!!repeating} onClick={(e) => setRepeating(anchorOf(e.currentTarget))}>
            {template.repeat ? `Duplicate every ${everyText(template.repeat).toLowerCase()}` : "Duplicate every…"}
            <ChevronDown size={13} />
          </button>
          <span className="grow" />
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
        <div className="db-template-page">
          <button
            className={template.icon ? "page-icon is-inline" : "ghost-btn db-template-icon"}
            title="Icon for rows made from this template"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setPicker({ top: r.bottom + 4, left: r.left });
            }}
          >
            {template.icon ? <PageIcon icon={template.icon} size={36} /> : <><Smile size={14} /> Add icon</>}
          </button>
          <TemplateTitle key={template.id} template={template} databaseId={props.databaseId} ws={ws} onChange={(title, titleMd) => handle.updateTemplate(template.id, titleMd !== null || template.titleMd ? { title, titleMd } : { title })} />
          <div className="db-row-props">
            {properties.map((p) => (
              <div key={p.id} className="db-row-prop">
                <span className="db-row-prop-name">
                  <PropertyIcon type={p.type} /> {p.name}
                </span>
                {p.type === "date" || p.type === "person" ? (
                  <LaterCell prop={p} value={template.values[p.id]} members={ws.members} onChange={(v) => handle.updateTemplate(template.id, { values: { [p.id]: v } })} />
                ) : (
                  <PropertyCell
                    className="db-row-prop-value"
                    prop={p}
                    value={template.values[p.id]}
                    pageId={props.databaseId}
                    members={ws.members}
                    links={links}
                    onChange={(v) => handle.updateTemplate(template.id, { values: { [p.id]: v } })}
                    onCreateOption={async (name) => {
                      const updated = await handle.updateProperty(p.id, { options: [...p.options, { id: "", name }] });
                      return updated?.options.find((o) => o.name.toLowerCase() === name.toLowerCase());
                    }}
                  />
                )}
              </div>
            ))}
          </div>
          <TemplateBody templateId={template.id} databaseId={props.databaseId} user={props.user} />
        </div>
      </div>
      {repeating && <RepeatMenu saved={template.repeat ?? null} next={template.repeatNext} anchor={repeating} onChange={(repeat) => handle.updateTemplate(template.id, { repeat })} onClose={() => setRepeating(null)} />}
      {picker && (
        <EmojiPicker
          anchor={picker}
          onClose={() => setPicker(null)}
          onPick={(icon) => {
            setPicker(null);
            handle.updateTemplate(template.id, { icon });
          }}
        />
      )}
    </div>,
    document.body,
  );
}

/** The title, which can say "Today": each row made from it has its own day there. */
function TemplateTitle(props: { template: DbTemplate; databaseId: string; ws: Workspace; onChange: (title: string, titleMd: string | null) => void }) {
  const { template, databaseId, ws } = props;
  const save = useRef(props.onChange);
  save.current = props.onChange;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const waiting = useRef<TitlePart[] | null>(null);
  const send = useCallback(() => {
    clearTimeout(timer.current);
    const parts = waiting.current;
    if (!parts) return;
    waiting.current = null;
    const label = (m: Parameters<typeof mentionWords>[1]) => mentionWords({ tree: ws.tree, members: ws.members }, m);
    save.current(plainTitle(parts, label).slice(0, 500), hasMention(parts) ? richTitle(parts, label) : null);
  }, [ws.tree, ws.members]);
  const choices = useMemo(() => (q: string) => templateChoices(q, databaseId), [databaseId]);
  const line = useMentionField({
    initial: () => (template.titleMd ? parseRichTitle(template.titleMd) : template.title ? [template.title] : []),
    pageId: databaseId,
    iconSize: 24,
    choices,
    // Saved as it's typed, a moment after the last key.
    onChange: (parts, how) => {
      waiting.current = parts;
      clearTimeout(timer.current);
      if (how === "mention") send();
      else timer.current = setTimeout(send, 400);
    },
  });
  // And when the sheet closes before then.
  const last = useRef(send);
  last.current = send;
  useEffect(() => () => last.current(), []);
  return (
    <>
      <div
        key={line.version}
        {...line.field}
        className={`db-template-title${line.empty ? " is-empty" : ""}`}
        aria-label="Template name"
        data-placeholder="Untitled"
        onBlur={() => {
          line.closeMenu();
          send();
        }}
        onKeyDown={(e) => {
          if (line.onKeyDown(e)) return;
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      >
        {line.children}
      </div>
      {line.menu}
    </>
  );
}

/** A date or people a row starts with, with what's only known when it's made: Today, Now, and whoever makes it. */
function LaterCell(props: { prop: Property; value: PropertyValue | undefined; members: User[]; onChange: (v: PropertyValue | null) => void }) {
  const { prop, value, onChange } = props;
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const close = () => setAnchor(null);
  const ids = Array.isArray(value) ? value : [];
  const later = value === "today" || value === "now" ? value : null;
  const row = (id: string, label: string, hint: string, icon: React.ReactNode, on: boolean, pick: () => void) => (
    <button key={id} className="menu-item" role="menuitemcheckbox" aria-checked={on} onClick={pick}>
      <span className="db-later">
        {icon} {label}
      </span>
      {hint && <span className="dim">{hint}</span>}
      <span className="grow" />
      {on && <Check size={14} />}
    </button>
  );
  const toggle = (id: string) => {
    const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
    onChange(next.length ? next : null);
  };
  return (
    <div className="db-cell is-pick db-row-prop-value" role="button" tabIndex={0} aria-label={prop.name} onClick={(e) => setAnchor(anchorOf(e.currentTarget))} onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && setAnchor(anchorOf(e.currentTarget))}>
      {later ? (
        <span className="db-later">
          {later === "today" ? <CalendarDays size={13} /> : <Clock size={13} />} {later === "today" ? "Today" : "Now"}
        </span>
      ) : prop.type === "person" && ids.length ? (
        <span className="db-tags">
          {ids.map((id) =>
            id === "me" ? (
              <span key={id} className="db-later">
                <UserRound size={13} /> Person who duplicated page
              </span>
            ) : (
              <Person key={id} user={props.members.find((m) => m.id === id)} />
            ),
          )}
        </span>
      ) : prop.type === "date" && typeof value === "string" ? (
        formatDateValue(value)
      ) : null}
      {anchor && (
        <Popover anchor={{ ...anchor, width: undefined }} onClose={close} width={prop.type === "date" ? 270 : 280}>
          <div className="db-picker" onClick={(e) => e.stopPropagation()}>
            <div className="db-picker-hint">Shortcuts</div>
            {prop.type === "date" ? (
              <>
                {row("now", "Now", "Time when duplicated", <Clock size={13} />, later === "now", () => {
                  onChange("now");
                  close();
                })}
                {row("today", "Today", "Date when duplicated", <CalendarDays size={13} />, later === "today", () => {
                  onChange("today");
                  close();
                })}
                <div className="menu-sep" />
                <DatePicker key={later ?? "day"} value={later || typeof value !== "string" ? "" : value} onChange={onChange} />
                {later && (
                  <button
                    className="menu-item"
                    onClick={() => {
                      onChange(null);
                      close();
                    }}
                  >
                    Clear
                  </button>
                )}
              </>
            ) : (
              <>
                {row("me", "Person who duplicated page", "", <UserRound size={13} />, ids.includes("me"), () => toggle("me"))}
                <div className="db-picker-hint">Select as many as you like</div>
                {props.members.map((m) => (
                  <button key={m.id} className="menu-item" role="menuitemcheckbox" aria-checked={ids.includes(m.id)} onClick={() => toggle(m.id)}>
                    <Person user={m} />
                    <span className="grow" />
                    {ids.includes(m.id) && <Check size={14} />}
                  </button>
                ))}
              </>
            )}
          </div>
        </Popover>
      )}
    </div>
  );
}

/** The template's body: a collaborative editor on its document, with the page's own / and @ menus. */
function TemplateBody(props: { templateId: string; databaseId: string; user: User }) {
  const { doc, provider } = useMemo(() => {
    const doc = new Y.Doc();
    const provider = new HocuspocusProvider({ url: collabUrl(), name: `template:${props.templateId}`, document: doc, token: docToken() });
    return { doc, provider };
  }, [props.templateId]);
  useEffect(
    () => () => {
      provider.destroy();
      doc.destroy();
    },
    [provider, doc],
  );
  const editor = useCreateBlockNote(
    withCollaboration({
      collaboration: {
        fragment: doc.getXmlFragment("document-store"),
        user: { name: props.user.name, color: props.user.color },
        provider: { awareness: provider.awareness ?? undefined },
        showCursorLabels: "activity",
      },
      schema,
      pasteHandler,
      extensions: [ToggleShortcut(), EquationShortcut(), TabsExtension(), TableCells()],
      // Pictures belong to the database, so whoever can open it sees them in rows made from the template.
      uploadFile: (file: File) => uploadFile(props.databaseId, file, file.name),
      links: {
        onClick: (event) => {
          const href = (event.target as Element).closest("a")?.getAttribute("href");
          if (href) openLink(href, event);
          return true;
        },
      },
    }),
    [provider],
  );
  const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  const touch = useIsTouch();
  const own = editor as unknown as Editor;
  const slash = useCallback(async (query: string): Promise<SlashItem[]> => {
    const items = blockItems(own);
    return query ? byName(filterSuggestionItems(items, query), query) : items;
  }, [own]);
  const at = useMemo(() => async (query: string) => itemsOf(own, templateChoices(query, props.databaseId)), [own, props.databaseId]);
  const Toolbar = useMemo(() => () => <FormattingToolbar>{getFormattingToolbarItems()}</FormattingToolbar>, []);
  return (
    <div className="kv-editor db-template-body">
      <BlockNoteView editor={editor} theme={theme} tableHandles={false} formattingToolbar={false} slashMenu={false}>
        <TableTools editor={own} />
        {!touch && <FormattingToolbarController formattingToolbar={Toolbar} />}
        <SuggestionMenuController triggerCharacter="/" getItems={slash} suggestionMenuComponent={SlashMenu} />
        <SuggestionMenuController triggerCharacter="@" getItems={at} shouldOpen={atWordStart} suggestionMenuComponent={SlashMenu} />
      </BlockNoteView>
    </div>
  );
}
