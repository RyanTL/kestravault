import { createContext } from "react";
import type { AiModel, User } from "../api";
import type { Editor } from "./schema";

/** What a synced block needs from the editor it's drawn in. Without one (a preview, a copy) it's only its text. */
export interface SyncedHost {
  editor: Editor;
  /** The page being looked at, which may not be the one the original is on. */
  pageId: string;
  user: User;
  model: AiModel;
  theme: "light" | "dark";
  aiLocked: boolean;
  /** The page is locked, so it's read here and not edited. */
  locked?: boolean;
  /** Whose comments show in it: the page being looked at. */
  commentsPage?: string;
  /** The synced blocks this editor is itself inside of, so one is never drawn within itself. */
  within: string[];
  openMenu: (blockId: string, handle: DOMRect) => void;
  unsync: (blockId: string) => void;
  toast: (text: string) => void;
}
export const SyncedHostContext = createContext<SyncedHost | null>(null);

/** Dispatched on a synced block's element to put the cursor in it. */
export const ENTER_SYNCED = "kv-enter-synced";

let focusNext: string | null = null;
/** The synced block about to be added gets the cursor once its content is there. */
export const focusWhenAdded = (id: string): void => void (focusNext = id);
export function takeFocus(id: string): boolean {
  if (focusNext !== id) return false;
  focusNext = null;
  return true;
}
