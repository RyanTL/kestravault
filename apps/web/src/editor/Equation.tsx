import { createExtension, defaultProps } from "@blocknote/core";
import { createReactBlockSpec, createReactInlineContentSpec } from "@blocknote/react";
import { Fragment, type Node as PmNode } from "prosemirror-model";
import { NodeSelection, Plugin, TextSelection } from "prosemirror-state";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CornerDownLeft } from "lucide-react";
import { useTex, type Drawn } from "../katex";
import { InlineEquationIcon } from "./blockIcons";
import { useOpenWhenAdded } from "./openWhenAdded";
import type { Editor } from "./schema";
import { useAnchored } from "./useAnchored";

// ── Equations ────────────────────────────────────────────────────────────────
// two: a block of its own (`equation`) and one inside a line of text
// (`inlineEquation`). Both keep only their TeX; KaTeX draws it (../katex.ts).
// A click opens the TeX in a card under it, which draws as you type. What you
// type is saved in one edit when the card closes, so ⌘Z takes it back whole;
// Esc leaves the equation as it was.

const COMMANDS = "https://katex.org/docs/supported.html";
const BLOCK_EXAMPLE = "|x| = \\begin{cases}\n  x, &\\quad x \\geq 0 \\\\\n -x, &\\quad x < 0\n\\end{cases}";

/** TeX with its commands and braces colored. */
function Highlighted({ tex }: { tex: string }) {
  return tex.split(/(\\(?:[a-zA-Z]+|.)|[{}])/g).map((part, i) =>
    i % 2 ? (
      <span key={i} className={part.startsWith("\\") ? "is-command" : "is-brace"}>
        {part}
      </span>
    ) : (
      part
    ),
  );
}

function EquationCard(props: {
  anchor: HTMLElement;
  value: string;
  drawn: Drawn | null;
  multiline: boolean;
  onChange: (tex: string) => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { anchor, value, drawn, multiline } = props;
  const ref = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const actions = useRef(props);
  actions.current = props;
  const error = drawn && "error" in drawn ? drawn.error : null;

  const pos = useAnchored(anchor, ref, multiline ? 2 : 8);

  useEffect(() => {
    field.current?.focus({ preventScroll: true });
    field.current?.select();
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) actions.current.onDone();
    };
    document.addEventListener("mousedown", down, true);
    return () => document.removeEventListener("mousedown", down, true);
  }, []);

  return createPortal(
    <div
      ref={ref}
      className="kv-eqcard"
      role="dialog"
      aria-label="Equation"
      style={pos}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="kv-eqcard-row">
        <div className="kv-eqcard-field">
          {/* The same text, colored, under the field's own; it also sets the height. */}
          <pre aria-hidden="true">
            {value ? <Highlighted tex={value} /> : <span className="is-example">{multiline ? BLOCK_EXAMPLE : "E = mc^2"}</span>}
            {"\n"}
          </pre>
          <textarea
            ref={field}
            rows={1}
            value={value}
            aria-label="TeX"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(e) => props.onChange(multiline ? e.target.value : e.target.value.replace(/\s*\n\s*/g, " "))}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") {
                e.preventDefault();
                props.onCancel();
              } else if (e.key === "Enter" && !(multiline && e.shiftKey)) {
                e.preventDefault();
                if (!error) props.onDone();
              }
            }}
          />
        </div>
        <button className="kv-eqcard-done" disabled={!!error} onClick={props.onDone}>
          Done <CornerDownLeft size={14} strokeWidth={2} />
        </button>
      </div>
      {error && (
        <div className="kv-eqcard-error">
          <b>Invalid equation:</b> {error}.{" "}
          <a href={COMMANDS} target="_blank" rel="noreferrer">
            Learn more
          </a>
        </div>
      )}
    </div>,
    document.body,
  );
}

// ── Opening one that was just made ──

/** What the inline equation being added took the place of. It has no id, so it can't open as a block does (openWhenAdded.ts). */
let added: Fragment | null = null;
const takeInline = (): Fragment | null => {
  const inline = added;
  added = null;
  return inline;
};

// ── The block ──

function BlockEquation({ id, expression, editable, onSave, onLeave }: { id: string; expression: string; editable: boolean; onSave: (tex: string) => void; onLeave: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const tex = draft ?? expression;
  const drawn = useTex(tex, true);
  const invalid = !!drawn && "error" in drawn;
  const open = () => setDraft((d) => (editable ? (d ?? expression) : null));
  useOpenWhenAdded(id, open);
  const close = (save: boolean) => {
    if (draft === null) return;
    setDraft(null);
    if (save && draft.trim() !== expression) onSave(draft.trim());
    onLeave();
  };
  return (
    <div
      ref={ref}
      className={`kv-equation${tex.trim() ? "" : " is-empty"}${invalid ? " is-invalid" : ""}${draft !== null ? " is-open" : ""}${editable ? " is-editable" : ""}`}
      contentEditable={false}
      onClick={open}
    >
      {!tex.trim() ? (
        <>
          <span className="kv-equation-tex" aria-hidden="true">
            T<sub>E</sub>X
          </span>
          Add a TeX equation
        </>
      ) : drawn && "html" in drawn ? (
        <div dangerouslySetInnerHTML={{ __html: drawn.html }} />
      ) : invalid ? (
        <>Invalid equation: {(drawn as { error: string }).error}</>
      ) : (
        <code>{tex}</code>
      )}
      {draft !== null && ref.current && (
        <EquationCard anchor={ref.current} value={draft} drawn={drawn} multiline onChange={setDraft} onDone={() => close(true)} onCancel={() => close(false)} />
      )}
    </div>
  );
}

export const Equation = createReactBlockSpec(
  {
    type: "equation",
    propSchema: {
      textColor: defaultProps.textColor,
      backgroundColor: defaultProps.backgroundColor,
      expression: { default: "" },
    },
    content: "none",
  },
  {
    render: ({ block, editor }) => (
      <BlockEquation
        id={block.id}
        expression={block.props.expression}
        editable={editor.isEditable}
        onSave={(expression) => editor.updateBlock(block.id, { props: { expression } })}
        onLeave={() => {
          if (!editor.getBlock(block.id)) return;
          editor.setTextCursorPosition(block.id);
          editor.focus();
        }}
      />
    ),
    toExternalHTML: ({ block }) => <p>{`$$${block.props.expression}$$`}</p>,
  },
);

// ── In a line of text ──

function InlineEquationView(props: { expression: string; editor: Editor; getPos: () => number | undefined }) {
  const { expression, editor, getPos } = props;
  const editable = editor.isEditable;
  const ref = useRef<HTMLSpanElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  /** Set while it's being added: what Esc puts back. */
  const replaced = useRef<Fragment | null>(null);
  const tex = draft ?? expression;
  const drawn = useTex(tex, false);
  const invalid = !!drawn && "error" in drawn;
  useEffect(() => {
    if (!editable) return;
    replaced.current = takeInline();
    if (replaced.current) setDraft(expression);
    // Once, when it appears.
  }, []);

  const close = (save: boolean) => {
    if (draft === null) return;
    const next = save ? draft.trim() : expression;
    const back = save ? null : replaced.current;
    replaced.current = null;
    setDraft(null);
    const pos = getPos();
    if (pos === undefined) return;
    editor.transact((tr) => {
      const node = tr.doc.nodeAt(pos);
      if (node?.type.name !== "inlineEquation") return;
      // An empty one leaves nothing behind.
      const content = back ?? (next ? node.type.create({ ...node.attrs, expression: next }) : Fragment.empty);
      if (back || next !== expression || !next) tr.replaceWith(pos, pos + node.nodeSize, content);
      tr.setSelection(TextSelection.create(tr.doc, pos + (content instanceof Fragment ? content.size : content.nodeSize)));
    });
    editor.focus();
  };

  return (
    <>
      <span
        ref={ref}
        className={`kv-eq${tex.trim() ? "" : " is-empty"}${invalid ? " is-invalid" : ""}${draft !== null ? " is-open" : ""}`}
        onMouseDown={(e) => editable && e.preventDefault()}
        onClick={() => editable && draft === null && setDraft(expression)}
      >
        {!tex.trim() || invalid ? (
          <>
            <InlineEquationIcon size={17} />
            {invalid ? "Invalid equation" : "New equation"}
          </>
        ) : drawn && "html" in drawn ? (
          <span dangerouslySetInnerHTML={{ __html: drawn.html }} />
        ) : (
          <code>{tex}</code>
        )}
      </span>
      {draft !== null && ref.current && (
        <EquationCard
          anchor={ref.current}
          value={draft}
          drawn={drawn}
          multiline={false}
          onChange={setDraft}
          onDone={() => close(true)}
          onCancel={() => close(false)}
        />
      )}
    </>
  );
}

export const InlineEquation = createReactInlineContentSpec(
  { type: "inlineEquation", propSchema: { expression: { default: "" } }, content: "none" },
  {
    render: ({ inlineContent, editor, getPos }) => (
      <InlineEquationView expression={inlineContent.props.expression} editor={editor as unknown as Editor} getPos={getPos} />
    ),
    toExternalHTML: ({ inlineContent }) => <span>{`$${inlineContent.props.expression}$`}</span>,
  },
);

/** What's selected as TeX: its text, and the TeX of the equations in it. */
function texOf(doc: PmNode, from: number, to: number): string {
  return doc.textBetween(from, to, " ", (n) => (n.type.name === "inlineEquation" ? String(n.attrs.expression) : ""));
}

const inText = ($pos: TextSelection["$from"]) => $pos.parent.isTextblock && !$pos.parent.type.spec.code && !!$pos.parent.type.schema.nodes.inlineEquation;

/** ⌘⇧E: the selected text becomes an inline equation; with only a cursor, a new one opens there. */
export function addInlineEquation(editor: Editor): boolean {
  if (!editor.isEditable) return false;
  return editor.transact((tr) => {
    const { $from, $to, from, to } = tr.selection;
    if (!(tr.selection instanceof TextSelection) || !$from.sameParent($to) || !inText($from)) return false;
    const expression = texOf(tr.doc, from, to).trim();
    added = tr.doc.slice(from, to).content;
    tr.replaceWith(from, to, tr.doc.type.schema.nodes.inlineEquation!.create({ expression }));
    return true;
  });
}

/** Typing `$$x^2$$` in a line makes an inline equation. */
export const EquationShortcut = createExtension(() => ({
  key: "kv-equation-shortcut",
  prosemirrorPlugins: [
    new Plugin({
      props: {
        handleTextInput(view, from, to, text) {
          if (text !== "$" || from !== to) return false;
          const $from = view.state.doc.resolve(from);
          if (!inText($from)) return false;
          // An atom counts as one character, so the match's length is its size in the document.
          const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
          const m = /\$\$([^$\ufffc]*[^$\s\ufffc])\$$/.exec(before);
          if (!m) return false;
          const node = view.state.schema.nodes.inlineEquation!.create({ expression: m[1]!.trim() });
          view.dispatch(view.state.tr.replaceWith(from - m[0].length, from, node).scrollIntoView());
          return true;
        },
      },
    }),
  ],
}));

/** Enter on a selected equation opens it. */
export function openSelectedEquation(editor: Editor): boolean {
  const { selection } = editor.prosemirrorState;
  const view = editor.prosemirrorView;
  let pos = selection.from;
  if (!(selection instanceof NodeSelection)) return false;
  let node: PmNode | null = selection.node;
  if (node.type.name === "blockContainer") {
    node = node.firstChild;
    pos += 1;
  }
  if (!editor.isEditable || !node || (node.type.name !== "equation" && node.type.name !== "inlineEquation")) return false;
  const dom = view.nodeDOM(pos);
  const el = dom instanceof HTMLElement ? dom.querySelector<HTMLElement>(".kv-equation, .kv-eq") : null;
  el?.click();
  return !!el;
}
