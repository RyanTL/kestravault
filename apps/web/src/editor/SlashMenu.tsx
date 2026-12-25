import { useEffect, useRef } from "react";
import { SuggestionMenu as SuggestionMenuExtension } from "@blocknote/core/extensions";
import { useExtension, type DefaultReactSuggestionItem, type SuggestionMenuProps } from "@blocknote/react";

// The "/" menu, laid out like one compact row per block (icon, name,
// markdown shortcut on the right), grey section labels, no descriptions, and a
// "Close menu" footer. The items themselves are built in PageEditor.

export type SlashItem = DefaultReactSuggestionItem & {
  /** Stable id, used for the recently-used list. */
  id: string;
  /** What the row reads, when it has more than plain words in it. */
  label?: React.ReactNode;
  /** The markdown shortcut that makes the same block, shown on the right. */
  hint?: string;
};

/** What's called what was typed comes before what only goes by it too ("embed" is one of File's names), and so does its group. */
export function byName<T extends { title: string; group?: string }>(items: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  const late = (i: T) => (i.title.toLowerCase().startsWith(q) ? 0 : 1);
  return [...new Set(items.map((i) => i.group))]
    .map((group) => items.filter((i) => i.group === group).sort((a, b) => late(a) - late(b)))
    .sort((a, b) => late(a[0]!) - late(b[0]!))
    .flat();
}

const RECENT_KEY = "kv-slash-recent";

export function recentSlashIds(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function rememberSlashItem(id: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recentSlashIds().filter((x) => x !== id)].slice(0, 5)));
  } catch {
    /* storage unavailable — no suggestions */
  }
}

export function SlashMenu({ items, loadingState, selectedIndex, onItemClick }: SuggestionMenuProps<SlashItem>) {
  const suggestionMenu = useExtension(SuggestionMenuExtension);
  const listRef = useRef<HTMLDivElement>(null);

  // Keep the keyboard selection in view as the arrows move it.
  useEffect(() => {
    if (selectedIndex === undefined) return;
    listRef.current?.querySelector(`#bn-suggestion-menu-item-${selectedIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  const rows: React.ReactNode[] = [];
  let group: string | undefined;
  items.forEach((item, i) => {
    if (item.group !== group) {
      if (group !== undefined) rows.push(<div key={`sep-${i}`} className="kv-slash-sep" />);
      group = item.group;
      if (group)
        rows.push(
          <div key={`label-${i}`} className="kv-slash-label">
            {group}
          </div>,
        );
    }
    rows.push(
      <div
        key={`${item.group}-${item.id}`}
        id={`bn-suggestion-menu-item-${i}`}
        role="option"
        aria-selected={i === selectedIndex}
        className={`kv-slash-item${i === selectedIndex ? " is-selected" : ""}`}
        // Keep focus (and the "/" query) in the editor.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onItemClick?.(item)}
      >
        <span className="kv-slash-icon">{item.icon}</span>
        <span className="kv-slash-title">{item.label ?? item.title}</span>
        {item.hint && <span className="kv-slash-hint">{item.hint}</span>}
      </div>,
    );
  });

  const loading = loadingState !== "loaded";
  return (
    <div id="bn-suggestion-menu" className="kv-slash" role="listbox">
      <div className="kv-slash-list" ref={listRef}>
        {rows}
        {!items.length && !loading && <div className="kv-slash-empty">No results</div>}
      </div>
      <div
        className="kv-slash-footer"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => suggestionMenu.closeMenu()}
      >
        <span>Close menu</span>
        <span className="kv-slash-hint">esc</span>
      </div>
    </div>
  );
}
