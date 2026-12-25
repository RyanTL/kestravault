import { createReactInlineContentSpec } from "@blocknote/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlarmClock, FileText, Table, Trash2, Variable } from "lucide-react";
import { getDirectory, useDirectory } from "../directory";
import { PageIcon } from "../components/PageIcon";
import { pageTitle } from "../store";
import { trashedLine, useTrashed } from "../trashed";
import { askToNotify } from "../reminders";
import { DateCalendar } from "../components/DateCalendar";
import { AI_USER_ID, dateLabel, dateText, laterWords, type MentionAttrs, type MentionKind } from "../../shared/mention.ts";
import { fitRemind, isDue, remindLabel, type Remind } from "../../shared/reminder.ts";

// ── Inline @-mentions ────────────────────────────────────────────────────────
// `@`: a page, a person or a date inside a line of text
// (shared/mention.ts has the format). Only ids are stored, so a page mention
// shows the page's title and icon as they are now, and follows a rename. The
// `@` menu that inserts them is built in PageEditor (mentionItems).
//
//   • page — the page's icon and its title, underlined; a click opens it.
//   • user — "@Name", in grey; mentioning someone tells them in their Inbox.
//   • date — "@Today", "@December 1, 2026"; a click changes the date. One with a
//     reminder is blue with an alarm clock, and red from its day on.

/** One that waits for a button's click: "Today", "Me", "This page", a variable. */
export function LaterMention({ mention, iconSize = 14 }: { mention: MentionAttrs; iconSize?: number }) {
  const Icon = mention.kind === "var" ? Variable : mention.kind === "page" ? FileText : null;
  return (
    <span className={`kv-mention kv-mention-later${Icon ? " has-icon" : ""}`}>
      {Icon ? <Icon size={iconSize} strokeWidth={1.7} /> : <span className="kv-mention-at">@</span>}
      {laterWords(mention)}
    </span>
  );
}

export function PageMention({ id, iconSize = 14 }: { id: string; iconSize?: number }) {
  const { pages, ws, navigate } = useDirectory();
  // An archived page is still a page you can open.
  const page = pages.get(id) ?? ws?.archived.find((p) => p.id === id);
  const trashed = useTrashed(page ? null : id);
  if (trashed)
    return (
      <span className="kv-mention kv-mention-page" title={trashedLine(trashed, (by) => ws?.members.find((m) => m.id === by)?.name)}>
        <span className="kv-mention-page-icon">
          <PageIcon
            icon={trashed.page.icon}
            size={iconSize}
            fallback={trashed.page.isDatabase ? <Table size={iconSize} strokeWidth={1.6} /> : <FileText size={iconSize} strokeWidth={1.6} />}
          />
        </span>
        <span className="kv-mention-page-title">{pageTitle(trashed.page)}</span>
        <InTrash />
      </span>
    );
  if (!page)
    return (
      <span className="kv-mention kv-mention-page is-missing" title="This page was deleted or you don't have access to it">
        <FileText size={iconSize} strokeWidth={1.6} className="kv-mention-page-icon" />
        <span className="kv-mention-page-title">{trashed === null ? "Page not found" : "…"}</span>
      </span>
    );
  return (
    <span
      className="kv-mention kv-mention-page"
      role="link"
      data-preview-page={page.id}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => navigate(`/p/${page.id}`)}
    >
      <span className="kv-mention-page-icon">
        <PageIcon
          icon={page.icon}
          size={iconSize}
          fallback={page.isDatabase ? <Table size={iconSize} strokeWidth={1.6} /> : <FileText size={iconSize} strokeWidth={1.6} />}
        />
      </span>
      <span className="kv-mention-page-title">{pageTitle(page)}</span>
    </span>
  );
}

/** The tag after the title of a page that's in Trash. */
export const InTrash = () => (
  <span className="kv-in-trash">
    <Trash2 size={12} strokeWidth={1.9} /> In Trash
  </span>
);

export function UserMention({ id }: { id: string }) {
  const { ws } = useDirectory();
  const user = id === AI_USER_ID ? { name: "Kestra AI", email: undefined } : ws?.members.find((u) => u.id === id);
  return (
    <span className={`kv-mention kv-mention-user${user ? "" : " is-missing"}`} title={user?.email}>
      <span className="kv-mention-at">@</span>
      {user?.name ?? "Unknown person"}
    </span>
  );
}

/** A date mention's picker: the calendar (DateCalendar) in a card under the date, or above it near the bottom of the window. */
export function DatePicker({
  anchor,
  value,
  onChange,
  onClose,
  ...reminder
}: {
  anchor: HTMLElement;
  value: string;
  onChange: (value: string) => void;
  remind?: string | null;
  onRemind?: (remind: Remind | null) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [below, setBelow] = useState<boolean | null>(null);

  // Which side is decided once, when it opens, so the card doesn't jump while you use it.
  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const el = ref.current;
    const width = el?.offsetWidth ?? 268;
    const height = el?.offsetHeight ?? 380;
    const side = below ?? r.bottom + 6 + height <= innerHeight - 8;
    if (below === null) setBelow(side);
    setPos({ top: side ? r.bottom + 6 : Math.max(8, r.top - 6 - height), left: Math.max(8, Math.min(r.left, innerWidth - width - 8)) });
  }, [anchor, value, below]);

  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("mousedown", down, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("mousedown", down, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [anchor, onClose]);

  return createPortal(
    <div
      ref={ref}
      className="kv-datepick"
      // Measured off-screen first, then placed.
      style={pos ? { top: pos.top, left: pos.left } : { top: -9999, left: -9999 }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <DateCalendar value={value} onChange={onChange} {...reminder} />
    </div>,
    document.body,
  );
}

export function DateMention({
  value,
  editable,
  onChange,
  remind,
  onRemind,
}: {
  value: string;
  editable: boolean;
  onChange: (v: string) => void;
  remind?: string | null;
  /** Lets the picker set a reminder. */
  onRemind?: (remind: Remind | null) => void;
}) {
  const reminder = fitRemind(remind, value);
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  // Today / Tomorrow move on at midnight: re-read the label when the page comes back.
  const [, tick] = useState(0);
  useEffect(() => {
    const again = () => tick((n) => n + 1);
    addEventListener("focus", again);
    return () => removeEventListener("focus", again);
  }, []);
  return (
    <>
      <span
        ref={ref}
        className={`kv-mention kv-mention-date${open ? " is-open" : ""}${reminder ? ` has-reminder${isDue(value) ? " is-due" : ""}` : ""}`}
        title={reminder ? `Reminder: ${remindLabel(reminder)}` : undefined}
        onMouseDown={(e) => editable && e.preventDefault()}
        onClick={() => editable && setOpen((o) => !o)}
      >
        <span className="kv-mention-at">@</span>
        {dateLabel(value)}
        {reminder && <AlarmClock size={14} strokeWidth={1.9} className="kv-mention-alarm" aria-label="Reminder" />}
      </span>
      {open && ref.current && (
        <DatePicker anchor={ref.current} value={value} onChange={onChange} onClose={() => setOpen(false)} remind={remind} onRemind={onRemind} />
      )}
    </>
  );
}

export const Mention = createReactInlineContentSpec(
  {
    type: "mention",
    propSchema: {
      kind: { default: "page" as MentionKind, values: ["page", "user", "date", "var"] as MentionKind[] },
      id: { default: "" },
      date: { default: "" },
      remind: { default: "" },
    },
    content: "none",
  },
  {
    render: ({ inlineContent, updateInlineContent, editor }) => {
      const { kind, id, date, remind } = inlineContent.props;
      if (laterWords(inlineContent.props) !== undefined) return <LaterMention mention={inlineContent.props} />;
      if (kind === "page") return <PageMention id={id} />;
      if (kind === "user") return <UserMention id={id} />;
      return (
        <DateMention
          value={date}
          editable={editor.isEditable}
          remind={remind}
          onChange={(v) => updateInlineContent({ type: "mention", props: { ...inlineContent.props, date: v, remind: fitRemind(remind, v) ?? "" } })}
          onRemind={(r) => {
            if (r) askToNotify();
            updateInlineContent({ type: "mention", props: { ...inlineContent.props, remind: r ?? "" } });
          }}
        />
      );
    },
    // Copied out of the editor (to another app, or Markdown export): a link to the page, or the words.
    toExternalHTML: ({ inlineContent }) => {
      const { kind, id, date } = inlineContent.props;
      const dir = getDirectory();
      const later = laterWords(inlineContent.props);
      if (later !== undefined) return <span>{later}</span>;
      if (kind === "page") return <a href={`/p/${id}`}>{pageTitle(dir.pages.get(id))}</a>;
      if (kind === "user") return <span>@{dir.ws?.members.find((u) => u.id === id)?.name ?? "Unknown person"}</span>;
      return <time dateTime={date}>@{dateText(date)}</time>;
    },
  },
);
