import { useEffect, useState } from "react";
import { api, type Page } from "./api";
import { useDirectory } from "./directory";
import { whenText } from "./routines";

// A mention of a page in Trash still says which page it was. The
// app's page list leaves Trash out, so ask about a page it doesn't know.

export interface Trashed {
  page: Page;
  at: number;
  by: string | null;
}

const asked = new Map<string, { at: number; answer: Promise<Trashed | null> }>();

function ask(id: string): Promise<Trashed | null> {
  const last = asked.get(id);
  if (last && Date.now() - last.at < 10_000) return last.answer;
  const answer = api
    .get<Trashed | { page: null }>(`/api/pages/${id}/trashed`)
    .then((r) => (r.page ? r : null))
    .catch(() => null);
  asked.set(id, { at: Date.now(), answer });
  return answer;
}

/** The page, if it's in Trash; null if it's gone or not yours to see, undefined until that's known. `id` is null for a page that's here. */
export function useTrashed(id: string | null): Trashed | null | undefined {
  const { ws } = useDirectory();
  const [got, setGot] = useState<{ id: string; trashed: Trashed | null }>();
  const ready = !!ws;
  useEffect(() => {
    if (!id || !ready) return;
    let live = true;
    void ask(id).then((trashed) => live && setGot({ id, trashed }));
    return () => {
      live = false;
    };
  }, [id, ready]);
  return got && got.id === id ? got.trashed : undefined;
}

/** "Moved to Trash by Max", and when, for the tooltip. */
export function trashedLine(t: Trashed, nameOf: (userId: string) => string | undefined): string {
  const by = t.by && nameOf(t.by);
  return `Moved to Trash${by ? ` by ${by}` : ""}\n${whenText(t.at)}`;
}
