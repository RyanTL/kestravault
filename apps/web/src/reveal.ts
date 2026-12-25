import { openTabsAround } from "./editor/openTabs";

// Scroll to a block and flash it: a link to it, a line from the Inbox or the
// page's Activity, a heading in a table of contents.

export function reveal(block: HTMLElement, where: "center" | "start" = "center"): void {
  block.scrollIntoView({ block: where, behavior: "smooth" });
  // The editor owns its DOM and undoes classes put on it, so the flash is an
  // overlay that follows the block while the page scrolls to it.
  document.querySelector(".edit-located")?.remove();
  const flash = document.body.appendChild(document.createElement("div"));
  flash.className = "edit-located";
  const until = performance.now() + 2600;
  const follow = () => {
    if (performance.now() > until || !block.isConnected) return flash.remove();
    const r = block.getBoundingClientRect();
    Object.assign(flash.style, { top: `${r.top - 2}px`, left: `${r.left - 6}px`, width: `${r.width + 12}px`, height: `${r.height + 4}px` });
    requestAnimationFrame(follow);
  };
  follow();
}

/** Open the tabs and closed toggles something is in, or there's nothing to scroll to. */
export function openAround(el: Element): void {
  openTabsAround(el);
  for (let frame = el.parentElement?.closest(".bn-toggle-frame"); frame; frame = frame.parentElement?.closest(".bn-toggle-frame"))
    frame.querySelector<HTMLElement>(':scope > .bn-toggle-button[aria-expanded="false"]')?.click();
}

/** The same for a block of an open page, by its id. False when it isn't there. */
export function revealBlock(editor: HTMLElement | null | undefined, id: string, where?: "center" | "start"): boolean {
  const block = editor?.querySelector<HTMLElement>(`:is(.bn-block-outer, .kv-tabs, .kv-tab)[data-id="${CSS.escape(id)}"]`);
  if (!block) return false;
  openAround(block);
  // A heading's own line, without what's folded under it.
  reveal(where === "start" ? (block.querySelector<HTMLElement>(".bn-block-content") ?? block) : block, where);
  return true;
}
