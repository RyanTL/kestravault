import { useCallback, useRef, useSyncExternalStore } from "react";
import type { Node as PmNode } from "prosemirror-model";
import type { MentionAttrs } from "../../shared/mention.ts";
import { getDirectory, useDirectory } from "../directory";
import { linkTitle } from "../linkPreviews";
import { onSyncedEditors, syncedEditor } from "../synced";
import { mentionWords } from "./mentionWords";
import type { Editor } from "./schema";

// The headings of an open page, for the table of contents block and the outline
// beside the page. one nested under another block isn't listed:
// only those on the page itself, in its columns, callouts and synced blocks.

export interface PageHeading {
  id: string;
  text: string;
  /** How far in it goes: how many headings above it are bigger, whatever level the page starts at. */
  depth: number;
}

const NONE: PageHeading[] = [];

/** A heading's words, without the ones only suggested to be deleted. */
function words(content: PmNode): string {
  let out = "";
  content.descendants((n) => {
    if (n.isText) out += n.marks.some((m) => m.type.name === "suggestDel") ? "" : (n.text ?? "");
    else if (n.type.name === "mention") {
      const { ws } = getDirectory();
      out += ws ? mentionWords(ws, n.attrs as MentionAttrs) : "";
    } else if (n.type.name === "inlineEquation") out += String(n.attrs.expression);
    else if (n.type.name === "linkMention") out += linkTitle(String(n.attrs.url));
    else if (n.type.name === "hardBreak") out += " ";
    return true;
  });
  return out.replace(/\s+/g, " ").trim();
}

/** A page's headings in order, and the ids of the synced blocks on it. */
export function readHeadings(doc: PmNode, syncedDoc: (id: string) => PmNode | undefined = (id) => syncedEditor(id)?.editor.prosemirrorState.doc) {
  const found: { id: string; text: string; level: number }[] = [];
  const synced: string[] = [];
  const visit = (parent: PmNode) =>
    parent.forEach((node) => {
      if (node.type.name !== "blockContainer") return visit(node); // the group around them all, columns
      const content = node.firstChild;
      if (content?.type.name === "heading") {
        const text = words(content);
        if (text) found.push({ id: String(node.attrs.id), text, level: Number(content.attrs.level) || 1 });
      } else if (content?.type.name === "callout" && node.childCount > 1) visit(node.child(1));
      else if (content?.type.name === "syncedBlock") {
        const id = String(content.attrs.syncedId ?? "");
        const inside = id && !synced.includes(id) ? syncedDoc(id) : undefined;
        if (id) synced.push(id);
        if (inside) visit(inside);
      }
    });
  visit(doc);
  const above: number[] = [];
  const headings = found.map(({ id, text, level }): PageHeading => {
    while (above.length && above.at(-1)! >= level) above.pop();
    above.push(level);
    return { id, text, depth: above.length - 1 };
  });
  return { headings, synced };
}

/** The page's headings, following its edits. */
export function useHeadings(editor: Editor | null): PageHeading[] {
  useDirectory(); // a heading can mention a page, which can be renamed
  const last = useRef(NONE);
  const subscribe = useCallback(
    (changed: () => void) => {
      if (!editor) return () => {};
      let inside: (() => void)[] = [];
      const follow = () => {
        inside.forEach((stop) => stop());
        inside = readHeadings(editor.prosemirrorState.doc).synced.flatMap((id) => syncedEditor(id)?.editor.onChange(changed) ?? []);
        changed();
      };
      const stop = editor.onChange(follow);
      const stopSynced = onSyncedEditors(follow);
      follow();
      return () => {
        stop?.();
        stopSynced();
        inside.forEach((off) => off());
      };
    },
    [editor],
  );
  return useSyncExternalStore(subscribe, () => {
    const now = editor ? readHeadings(editor.prosemirrorState.doc).headings : NONE;
    const same = now.length === last.current.length && now.every((h, i) => h.id === last.current[i]!.id && h.text === last.current[i]!.text && h.depth === last.current[i]!.depth);
    return same ? last.current : (last.current = now);
  });
}
