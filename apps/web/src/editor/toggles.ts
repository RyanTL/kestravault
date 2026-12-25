import { createExtension } from "@blocknote/core";
import { nestSection, setToggleOpen } from "./blockActions";
import type { Editor, EditorBlock } from "./schema";

/**
 * ">" and a space at the start of a line: a toggle list, or on a
 * heading a toggle heading holding the section under it. (BlockNote makes a
 * quote of ">"; a quotation mark still does.)
 */
export const ToggleShortcut = createExtension(({ editor }) => ({
  key: "kv-toggle-shortcut",
  runsBefore: ["quote-block-shortcuts"],
  inputRules: [
    {
      find: /^>\s$/,
      replace() {
        const block = editor.getTextCursorPosition().block as unknown as EditorBlock;
        if (block.type !== "heading" && block.type !== "paragraph") return undefined;
        setToggleOpen(block.id);
        if (block.type === "paragraph") return { type: "toggleListItem", props: {} } as never;
        // Once this change is in: the section moves inside, as part of the same undo step.
        if (!block.props.isToggleable) queueMicrotask(() => nestSection(editor as unknown as Editor, block.id));
        return { type: "heading", props: { isToggleable: true } } as never;
      },
    },
  ],
}));
