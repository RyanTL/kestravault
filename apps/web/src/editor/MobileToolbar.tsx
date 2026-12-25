import { useEffect, useReducer, useState } from "react";
import { createPortal } from "react-dom";
import { SuggestionMenu } from "@blocknote/core/extensions";
import {
  Baseline,
  Bold,
  CaseSensitive,
  ChevronLeft,
  Code,
  Crop,
  Ellipsis,
  Italic,
  KeyboardOff,
  Link,
  List,
  ListIndentDecrease,
  ListIndentIncrease,
  MessageSquare,
  PenLine,
  Plus,
  AtSign,
  Redo2,
  SquareCheck,
  Strikethrough,
  Underline,
  Undo2,
} from "lucide-react";
import { AiAvatar } from "../components/AiAvatar";
import { haptic, keepInView } from "../mobile";
import { BLOCK_COLORS, SUGGESTABLE, TURN_INTO, isKind as blockIsKind, turnInto as turnBlocksInto, type BlockKind } from "./blockActions";
import type { Editor, EditorBlock } from "./schema";

// The editor's toolbar on a phone or tablet: a bar on top of the keyboard,
// like standard. With the caret in text it inserts and shapes blocks; with
// text selected it formats it. Buttons never take focus, so the keyboard
// stays up while you use them.

interface Props {
  editor: Editor;
  /** Opens Ask AI: on the selection when there is one, else to write at the caret. */
  onAskAi?: (selection: boolean) => void;
  onComment?: () => void;
  /** Edits are suggestions now. */
  suggesting: boolean;
  onSuggest?: () => void;
  /** Opens the crop dialog for an image block. */
  onCrop?: (blockId: string) => void;
  /** Opens the block menu for the selected blocks or the one the caret is in. */
  onBlockMenu?: () => void;
}

export function MobileToolbar({ editor, onAskAi, onComment, suggesting, onSuggest, onCrop, onBlockMenu }: Props) {
  const [focused, setFocused] = useState(false);
  const [panel, setPanel] = useState<"turn" | "color" | null>(null);
  const [, refresh] = useReducer((n: number) => n + 1, 0);

  // Shown while the editor has focus.
  useEffect(() => {
    // In this editor's own text: a synced block in it has its own bar.
    const inEditor = (el: EventTarget | null) => el instanceof Element && !!editor.domElement && el.closest(".bn-editor") === editor.domElement;
    const onIn = (e: FocusEvent) => inEditor(e.target) && setFocused(true);
    const onOut = () =>
      setTimeout(() => {
        if (!inEditor(document.activeElement)) {
          setFocused(false);
          setPanel(null);
        }
      }, 0);
    addEventListener("focusin", onIn);
    addEventListener("focusout", onOut);
    setFocused(inEditor(document.activeElement));
    return () => {
      removeEventListener("focusin", onIn);
      removeEventListener("focusout", onOut);
    };
  }, [editor]);

  // Follow the selection: switch modes, and keep the caret above the bar.
  useEffect(() => {
    const keepCaret = () => {
      if (!("keyboard" in document.documentElement.dataset)) return;
      const sel = getSelection();
      if (!sel?.rangeCount) return;
      const node = sel.focusNode;
      const el = node instanceof Element ? node : node?.parentElement ?? null;
      const r = sel.getRangeAt(0).getBoundingClientRect();
      keepInView(r.height ? r : (el?.getBoundingClientRect() ?? r), el);
    };
    const off = editor.onSelectionChange(() => {
      refresh();
      requestAnimationFrame(keepCaret);
    });
    // The keyboard opening shrinks the page; bring the caret back into view.
    const onKeyboard = () => setTimeout(keepCaret, 60);
    addEventListener("kv-keyboard", onKeyboard);
    return () => {
      off();
      removeEventListener("kv-keyboard", onKeyboard);
    };
  }, [editor]);

  const hasSelection = focused && !editor.prosemirrorState.selection.empty;
  useEffect(() => setPanel(null), [hasSelection]);

  if (!focused) return null;

  const block = editor.getTextCursorPosition().block;
  const styles = editor.getActiveStyles() as Record<string, unknown>;
  const toggle = (style: "bold" | "italic" | "underline" | "strike" | "code") =>
    editor.toggleStyles({ [style]: true } as never);
  const isKind = (k: BlockKind) => blockIsKind(block as EditorBlock, k);
  const turnInto = (k: BlockKind) => {
    turnBlocksInto(editor, [block as EditorBlock], k);
    setPanel(null);
  };
  const setColor = (c: string) => {
    if (c === "default") {
      if (styles.textColor) editor.removeStyles({ textColor: styles.textColor } as never);
    } else editor.addStyles({ textColor: c } as never);
    setPanel(null);
  };
  const addLink = () => {
    const url = prompt("Link", "https://")?.trim();
    if (url && url !== "https://") editor.createLink(url);
  };
  const openBlockMenu = () => {
    // On an empty line, "/" opens the block menu in place; elsewhere start a new line for it.
    const empty = Array.isArray(block.content) && block.content.length === 0;
    if (!empty) {
      const [inserted] = editor.insertBlocks([{ type: "paragraph" }], block, "after");
      if (inserted) editor.setTextCursorPosition(inserted, "start");
    }
    editor.getExtension(SuggestionMenu)?.openSuggestionMenu("/", { deleteTriggerCharacter: true, ignoreQueryLength: true });
  };
  // "@" types the mention menu's trigger where the cursor is, on mobile.
  const openMentionMenu = () => {
    editor.getExtension(SuggestionMenu)?.openSuggestionMenu("@", { ignoreQueryLength: true });
  };

  const btn = (label: string, icon: React.ReactNode, onPress: () => void, on = false, extra = "") => (
    <button
      key={label}
      type="button"
      className={`mtb-btn${on ? " is-on" : ""}${extra}`}
      aria-label={label}
      aria-pressed={on}
      // Keep focus (and the keyboard) in the editor.
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        haptic("selection");
        onPress();
        refresh();
      }}
    >
      {icon}
    </button>
  );
  const ai =
    onAskAi &&
    btn(
      "Ask AI",
      <>
        <AiAvatar size={20} />
        <span className="mtb-label">Ask AI</span>
      </>,
      () => onAskAi(hasSelection),
      false,
      " mtb-ai",
    );

  const crop =
    onCrop && block.type === "image" && (block.props as { url?: string }).url
      ? btn("Crop image", <Crop size={19} />, () => onCrop(block.id))
      : null;

  // The sheet sits where the keyboard is, so the keyboard goes down first.
  const blockMenu =
    onBlockMenu &&
    btn("Block actions", <Ellipsis size={20} />, () => {
      onBlockMenu();
      (document.activeElement as HTMLElement | null)?.blur();
    });

  let row: React.ReactNode;
  if (panel === "turn") {
    row = (
      <>
        {btn("Back", <ChevronLeft size={20} />, () => setPanel(null))}
        {(suggesting ? SUGGESTABLE : TURN_INTO).map((t) =>
          btn(
            t.label,
            <>
              <t.Icon size={18} />
              <span className="mtb-label">{t.short ?? t.label}</span>
            </>,
            () => turnInto(t.kind),
            isKind(t.kind),
            " mtb-chip",
          ),
        )}
      </>
    );
  } else if (panel === "color") {
    row = (
      <>
        {btn("Back", <ChevronLeft size={20} />, () => setPanel(null))}
        {BLOCK_COLORS.map((c) =>
          btn(
            c === "default" ? "Default color" : c,
            <span className="mtb-swatch" data-color={c}>
              A
            </span>,
            () => setColor(c),
            (styles.textColor ?? "default") === c,
          ),
        )}
      </>
    );
  } else if (hasSelection) {
    row = (
      <>
        {ai}
        {crop}
        {btn("Bold", <Bold size={19} />, () => toggle("bold"), !!styles.bold)}
        {btn("Italic", <Italic size={19} />, () => toggle("italic"), !!styles.italic)}
        {btn("Underline", <Underline size={19} />, () => toggle("underline"), !!styles.underline)}
        {btn("Strikethrough", <Strikethrough size={19} />, () => toggle("strike"), !!styles.strike)}
        {btn("Code", <Code size={19} />, () => toggle("code"), !!styles.code)}
        {btn("Link", <Link size={19} />, addLink)}
        {btn("Text color", <Baseline size={19} />, () => setPanel("color"), !!styles.textColor)}
        {onComment && btn("Comment", <MessageSquare size={19} />, onComment)}
        {onSuggest && btn("Suggest edits", <PenLine size={19} />, onSuggest, suggesting)}
        {blockMenu}
      </>
    );
  } else {
    row = (
      <>
        {ai}
        {crop}
        {btn("Insert block", <Plus size={21} />, openBlockMenu)}
        {btn("Turn into", <CaseSensitive size={21} />, () => setPanel("turn"))}
        {btn("Mention a person, page or date", <AtSign size={19} />, openMentionMenu)}
        {btn("To-do", <SquareCheck size={19} />, () =>
          turnInto(isKind({ type: "checkListItem" }) ? { type: "paragraph" } : { type: "checkListItem" }),
        isKind({ type: "checkListItem" }))}
        {btn("Bulleted list", <List size={20} />, () =>
          turnInto(isKind({ type: "bulletListItem" }) ? { type: "paragraph" } : { type: "bulletListItem" }),
        isKind({ type: "bulletListItem" }))}
        {!suggesting && btn("Indent", <ListIndentIncrease size={20} />, () => editor.canNestBlock() && editor.nestBlock())}
        {!suggesting && btn("Outdent", <ListIndentDecrease size={20} />, () => editor.canUnnestBlock() && editor.unnestBlock())}
        {blockMenu}
        {btn("Undo", <Undo2 size={19} />, () => editor.undo())}
        {btn("Redo", <Redo2 size={19} />, () => editor.redo())}
      </>
    );
  }

  return createPortal(
    <div className="mtb" role="toolbar" aria-label="Formatting">
      <div className="mtb-row" key={panel ?? (hasSelection ? "sel" : "caret")}>
        {row}
      </div>
      <div className="mtb-end">
        {btn("Hide keyboard", <KeyboardOff size={19} />, () => (document.activeElement as HTMLElement | null)?.blur())}
      </div>
    </div>,
    document.body,
  );
}
