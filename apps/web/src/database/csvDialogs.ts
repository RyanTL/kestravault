import { useSyncExternalStore } from "react";
import type { Page } from "../api";

// The CSV import and database export dialogs open from many places (a page's
// menu, the / menu, the sidebar's Import), so the app shows whichever was
// asked for last.

export type CsvDialog =
  | {
      kind: "import";
      /** A file already picked. */
      file?: File;
      /** "Merge with CSV": into this database, with nothing else to choose. */
      databaseId?: string;
      /** Where a new database goes to begin with. */
      parentId?: string;
      /** The new database, for whoever asked to put it somewhere (a block in the page). */
      onMade?: (page: Page) => void;
    }
  | { kind: "export"; databaseId: string; /** A linked view's block, whose tabs are its own. */ linkId?: string };

let open: (CsvDialog & { n: number }) | null = null;
let count = 0;
const listeners = new Set<() => void>();
const set = (next: CsvDialog | null) => {
  open = next && { ...next, n: ++count };
  for (const fn of listeners) fn();
};

export const openCsvDialog = (dialog: CsvDialog): void => set(dialog);
export const closeCsvDialog = (): void => set(null);
export const useCsvDialog = () =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => open,
  );
