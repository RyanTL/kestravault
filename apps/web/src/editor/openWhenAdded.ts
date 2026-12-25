import { useEffect, useRef } from "react";

// A block that asks for something first (an equation's TeX, a bookmark's
// address) opens its card as soon as it's added from a menu.

/** The block that was just added and isn't on screen yet. */
let added: string | null = null;
/** The blocks on screen that can open, by id. */
const openers = new Map<string, () => void>();

/** Open a block that was just added, now or as soon as it shows. */
export function openWhenAdded(blockId: string): void {
  const open = openers.get(blockId);
  if (open) open();
  else added = blockId;
}

/** For the block's view: how it opens. */
export function useOpenWhenAdded(blockId: string, open: () => void): void {
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    const own = () => latest.current();
    openers.set(blockId, own);
    if (added === blockId) {
      added = null;
      own();
    }
    return () => {
      if (openers.get(blockId) === own) openers.delete(blockId);
    };
  }, [blockId]);
}
