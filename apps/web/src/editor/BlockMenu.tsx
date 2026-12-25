import { createContext, useContext } from "react";
import type { Block, BlockNoteEditor } from "@blocknote/core";
import { SideMenuExtension } from "@blocknote/core/extensions";
import {
  AddBlockButton,
  SideMenu,
  SideMenuController,
  useBlockNoteEditor,
  useComponentsContext,
  useExtension,
  useExtensionState,
  type SideMenuProps,
} from "@blocknote/react";
import { GripVertical } from "lucide-react";

// ── The handles beside a block: + and ⋮⋮ ─────────────────────────────────────
// Dragging ⋮⋮ moves the block; clicking it opens the block menu, which the page
// editor draws (BlockActionsMenu.tsx) since its actions need the page.

export const OpenBlockMenu = createContext<((blockId: string, handle: DOMRect) => void) | null>(null);

function KvDragHandle() {
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor();
  const open = useContext(OpenBlockMenu);
  const sideMenu = useExtension(SideMenuExtension);
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  if (!block) return null;
  return (
    <Components.SideMenu.Button
      label="Drag to move, click to open menu"
      className="bn-button kv-drag-handle"
      draggable
      onDragStart={(e) => sideMenu.blockDragStart(e, block)}
      onDragEnd={() => sideMenu.blockDragEnd()}
      onClick={(e) => open?.(block.id, (e.currentTarget as HTMLElement).getBoundingClientRect())}
      icon={<GripVertical size={18} data-test="dragHandle" />}
    />
  );
}

function KvSideMenu(props: SideMenuProps) {
  return (
    <SideMenu {...props}>
      <AddBlockButton />
      <KvDragHandle />
    </SideMenu>
  );
}

/** The content of a block that is itself a synced block. */
const SYNCED = ":scope > .node-syncedBlock";

/** BlockNote's side menu with our handles, centered on each block's first line. */
export function KvSideMenuController() {
  const editor = useBlockNoteEditor();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  const fallback = staticOffset(editor, block);
  return (
    <SideMenuController
      sideMenu={KvSideMenu}
      floatingUIOptions={{
        useFloatingOptions: {
          middleware: [
            {
              name: "kvFirstLine",
              // The reference is a virtual element around the block's DOM node.
              fn: ({ x, y, elements, rects }) => {
                const block = (elements.reference as { contextElement?: Element }).contextElement;
                // Between columns, clear of the strip that resizes them.
                // And of a synced block's outline, for it and for what's in it.
                const beside = block?.closest(".kv-column:not(:first-child), .kv-synced") || block?.querySelector(SYNCED) ? 10 : 0;
                return { x: x - beside, y: y + firstLineOffset(block, rects.floating.height, fallback) };
              },
            },
          ],
        },
      }}
    />
  );
}

/**
 * How far down to move the handle (placed at the block's top) so its middle
 * meets the middle of the block's first line of text, or of a table's first
 * row. Measured rather than tabled per block type, so headings, small text
 * and tables all line up whatever their size.
 */
function firstLineOffset(reference: Element | undefined, handleHeight: number, fallback: number): number {
  if (!reference) return fallback;
  // A synced block's is its first block's.
  const inside = reference.querySelector(`${SYNCED} .kv-synced .bn-block`);
  if (inside) return inside.getBoundingClientRect().top - reference.getBoundingClientRect().top + firstLineOffset(inside, handleHeight, 0);
  const line = reference.querySelector("td, th, .bn-inline-content");
  // Only the block's own text: not a nested block's, nor anything inside an inline database.
  if (!(line instanceof HTMLElement) || line.closest(".bn-block") !== reference || line.closest(".kv-database")) return fallback;
  const style = getComputedStyle(line);
  const box = line.getBoundingClientRect();
  const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5 || box.height;
  const middle = box.top + (parseFloat(style.paddingTop) || 0) + lineHeight / 2;
  return Math.max(0, middle - reference.getBoundingClientRect().top - handleHeight / 2);
}

/** For blocks with no text to measure: BlockNote's own offsets. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function staticOffset(editor: BlockNoteEditor<any, any, any>, block: Block<any, any, any> | undefined): number {
  if (!block) return 0;
  const spec = editor.schema.blockSpecs[block.type]?.implementation.meta as { fileBlockAccept?: unknown } | undefined;
  if (spec?.fileBlockAccept && !(block.props as { url?: string }).url) return 12;
  if (block.type === "file") return 4;
  if (block.type === "audio") return 15;
  return 0;
}
