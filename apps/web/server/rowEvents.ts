import { AsyncLocalStorage } from "node:async_hooks";

// ── When a database's pages change ───────────────────────────────────────────
// Said where a page is added to a database, or one of its properties or its
// title is edited, whoever did it and however; heard by automations.ts. A
// module of its own, since the ones that say it can't load the one that hears.

export interface RowEvent {
  databaseId: string;
  rowId: string;
  userId: string;
  /** New to the database. */
  added?: boolean;
  /** Its edited properties, by id ("title" for the title), as they were. */
  before?: Record<string, unknown>;
}

const listeners: ((e: RowEvent) => void)[] = [];
export const onRowEvent = (fn: (e: RowEvent) => void): void => void listeners.push(fn);

const quiet = new AsyncLocalStorage<true>();
/** Run `fn` without its changes starting anything: an automation can't start another. */
export const quietly = <T>(fn: () => T): T => quiet.run(true, fn);

export function rowEvent(e: RowEvent): void {
  if (quiet.getStore()) return;
  for (const fn of listeners) fn(e);
}
