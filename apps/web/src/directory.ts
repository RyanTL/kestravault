import { useSyncExternalStore } from "react";
import type { Page, User } from "./api";
import type { Workspace } from "./store";

// A tiny global store the editor's custom blocks read from. BlockNote renders
// custom blocks through its own portals, so passing data via props/context is
// brittle; a subscribable singleton keeps "page link" blocks live as titles
// and icons change anywhere in the workspace.

interface Directory {
  pages: Map<string, Page>;
  navigate: (path: string) => void;
  createSubpage: (parentId: string) => Promise<Page | undefined>;
  createDatabase: (parentId: string, opts?: { tasks?: boolean; form?: boolean }) => Promise<Page | undefined>;
  /** For blocks that render live workspace data (inline databases). */
  ws: Workspace | null;
  user: User | null;
}

let state: Directory = {
  pages: new Map(),
  navigate: () => {},
  createSubpage: async () => undefined,
  createDatabase: async () => undefined,
  ws: null,
  user: null,
};
const subs = new Set<() => void>();

export function setDirectory(patch: Partial<Directory>): void {
  state = { ...state, ...patch };
  subs.forEach((s) => s());
}

export function getDirectory(): Directory {
  return state;
}

export function useDirectory(): Directory {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => state,
  );
}
