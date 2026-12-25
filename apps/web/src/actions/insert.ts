import type { StepOf } from "../../shared/actions.ts";
import { markdownBlocks } from "../editor/pageMarkdown";
import type { Editor, EditorBlock } from "../editor/schema";

type Where = StepOf<"insert_blocks">["where"];

const isBlank = (b: EditorBlock | undefined): b is EditorBlock => !!b && b.type === "paragraph" && Array.isArray(b.content) && !b.content.length && !b.children.length;

/**
 * Puts a button's blocks in the page. One for each click: what a second step
 * puts below the button or at the top goes after what the first one did, so
 * the steps read in order.
 */
export function inserter(editor: Editor, buttonId: string): (markdown: string, where: Where) => void {
  const last: Partial<Record<Where, string>> = {};
  return (markdown, where) => {
    const blocks = markdownBlocks(editor, markdown);
    if (!blocks.length) return;
    const after = last[where];
    const doc = editor.document as EditorBlock[];
    const end = doc.at(-1);
    const [at, side]: [string | undefined, "before" | "after"] =
      where === "above"
        ? [buttonId, "before"]
        : after && editor.getBlock(after)
          ? [after, "after"]
          : where === "below"
            ? [buttonId, "after"]
            : where === "top"
              ? [doc[0]?.id, "before"]
              : // The empty line a page ends with stays at its end.
                [end?.id, isBlank(end) ? "before" : "after"];
    if (!at || !editor.getBlock(at)) throw new Error("The button isn't on this page anymore.");
    const made = editor.insertBlocks(blocks as never, at, side);
    if (where === "below" || where === "top") last[where] = made.at(-1)?.id;
  };
}
