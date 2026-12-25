import { useMemo, useRef } from "react";
import { useMentionField } from "../components/MentionField";
import { getDirectory } from "../directory";
import { laterChoices, type LaterScope } from "../editor/mentionMenu";
import { mentionWords } from "../editor/mentionWords";
import { parseRichTitle, richTitle } from "../../shared/mention.ts";

/** What the fields of a step can name: the page the button is on, and what the steps before it give. */
export interface Scope extends LaterScope {
  pageId: string;
  /** The database that page is a row of. */
  database: string | null;
}

/** A line of text in a step, with @ for today, whoever clicked, this page and variables. */
export function TokenField(props: { value: string; onChange: (value: string) => void; scope: Scope; label: string; placeholder?: string; lines?: boolean }) {
  const { scope, onChange, lines } = props;
  const save = useRef(onChange);
  save.current = onChange;
  const choices = useMemo(() => (q: string) => laterChoices(q, scope.pageId, scope), [scope]);
  const field = useMentionField({
    initial: () => parseRichTitle(props.value),
    pageId: scope.pageId,
    iconSize: 13,
    lines,
    choices,
    onChange: (parts) => {
      const { ws } = getDirectory();
      save.current(richTitle(parts, (m) => (ws ? mentionWords(ws, m) : "")));
    },
  });
  return (
    <>
      <div
        key={field.version}
        {...field.field}
        className={`kv-step-text${field.empty ? " is-empty" : ""}`}
        aria-label={props.label}
        data-placeholder={props.placeholder}
        onBlur={field.closeMenu}
        onKeyDown={(e) => {
          if (field.onKeyDown(e)) return;
          if (e.key === "Enter" && !lines) e.preventDefault();
        }}
      >
        {field.children}
      </div>
      {field.menu}
    </>
  );
}
