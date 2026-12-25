import type { ReactNode } from "react";
import { FilePlus, Search, SquareCheckBig, Table } from "lucide-react";

// ── Blank "New tab" ──────────────────────────────────────────────────────────
// What "+" in the tab strip opens: a launcher that asks what to do instead of
// creating a page. Picking an action replaces this tab (a page created from
// here takes its place).

export const NEW_PATH = "/new";
/** The tab strip stores page ids; the blank tab gets this one. */
export const NEW_TAB = "new";

export function NewTab(props: {
  onNewPage: () => void;
  onNewDatabase: () => void;
  onMyTasks: () => void;
  onSearch: () => void;
}) {
  const action = (icon: ReactNode, label: string, onClick: () => void, hint?: string) => (
    <button className="newtab-action" onClick={onClick}>
      {icon}
      <span className="newtab-label">{label}</span>
      {hint && <kbd>{hint}</kbd>}
    </button>
  );
  return (
    <div className="newtab">
      <div className="newtab-actions">
        {action(<FilePlus size={18} strokeWidth={1.7} />, "New page", props.onNewPage, "⌥⌘N")}
        {action(<Table size={18} strokeWidth={1.7} />, "New database", props.onNewDatabase)}
        {action(<SquareCheckBig size={18} strokeWidth={1.7} />, "My Tasks", props.onMyTasks)}
        {action(<Search size={18} strokeWidth={1.7} />, "Go to page", props.onSearch, "⌘K")}
      </div>
    </div>
  );
}
