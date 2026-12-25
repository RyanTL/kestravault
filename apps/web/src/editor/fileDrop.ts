import type { Editor } from "./schema";

// Files dropped anywhere on a page, not only on a line of text. BlockNote
// handles a drop that lands on a block; this covers the rest of the page (the
// space under the last line, the margins, the title) by placing the files at
// the nearest line.

export const hasFiles = (dt: DataTransfer | null) => !!dt && Array.from(dt.types).includes("Files");

function blockTypeFor(file: File): "image" | "video" | "audio" | "file" {
  const kind = file.type.split("/")[0];
  return kind === "image" || kind === "video" || kind === "audio" ? kind : "file";
}

/** Insert `files` near the line at `clientY` and upload each into its block. */
export function insertDroppedFiles(editor: Editor, files: File[], clientY: number) {
  const upload = editor.uploadFile;
  const blocks = editor.document;
  const first = blocks[0];
  if (!upload || !files.length || !first) return;

  // The last top-level line that starts above the drop, or the first line when dropped above them all.
  let ref = first;
  let placement: "before" | "after" = "before";
  for (const b of blocks) {
    const el = editor.domElement?.querySelector(`[data-id="${b.id}"]`);
    if (el && el.getBoundingClientRect().top <= clientY) {
      ref = b;
      placement = "after";
    }
  }

  let prev = ref;
  files.forEach((file, i) => {
    const block = { type: blockTypeFor(file), props: { name: file.name } } as never;
    // An empty line takes the first file instead of leaving a blank line behind.
    const empty =
      i === 0 && ref.type === "paragraph" && Array.isArray(ref.content) && ref.content.length === 0;
    const id = empty
      ? editor.updateBlock(ref, block).id
      : editor.insertBlocks([block], prev, i === 0 ? placement : "after")[0]?.id;
    if (!id) return;
    prev = editor.getBlock(id) ?? prev;
    upload(file, id)
      .then((url) => {
        if (typeof url === "string" && editor.getBlock(id))
          editor.updateBlock(id, { props: { url } } as never);
      })
      .catch(() => {
        if (editor.getBlock(id)) editor.removeBlocks([id]);
      });
  });
}
