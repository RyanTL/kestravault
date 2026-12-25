import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronLeft,
  FileText,
  ListChecks,
  ListFilter,
  Plus,
  Search,
  SquareCheckBig,
  X,
} from "lucide-react";
import { api, type Task, type TaskDatabase } from "../api";
import { pageTitle, useLocalPref, type Workspace } from "../store";
import { PageIcon } from "./PageIcon";

// ── My Tasks ─────────────────────────────────────────────────────────────────
// My Tasks: every task assigned to you, from every task database you
// can see, in one list. Checking a task sets its Status to Done (it stays in
// the list, struck through, until you leave); "New task" adds one assigned to
// you in your default task database — "Tasks" is created the first time.

type SortKey = "due" | "created" | "title";

export const TASKS_PATH = "/tasks";
/** The tab strip stores page ids; My Tasks gets this one. */
export const TASKS_TAB = "tasks";

export function MyTasks(props: { ws: Workspace; onNavigate: (path: string) => void; onBack?: () => void }) {
  const { ws } = props;
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [databases, setDatabases] = useState<TaskDatabase[]>([]);
  const [showDone, setShowDone] = useLocalPref("kv-tasks-done", false);
  const [sort, setSort] = useLocalPref<SortKey>("kv-tasks-sort", "due");
  const [defaultDb, setDefaultDb] = useLocalPref<string | null>("kv-tasks-db", null);
  const [query, setQuery] = useState<string | null>(null);
  // Tasks checked off here stay visible (struck through) until you leave.
  const [checked, setChecked] = useState<Map<string, Task>>(new Map());
  const [adding, setAdding] = useState(false);
  const [menu, setMenu] = useState<"filter" | "sort" | "new" | null>(null);

  useEffect(() => {
    document.title = "My Tasks · KestraVault";
  }, []);

  // Refetch whenever pages (titles, rows) or any database's values change.
  const dbTick = Object.values(ws.dbVersion).reduce((a, b) => a + b, 0);
  useEffect(() => {
    void api
      .get<{ tasks: Task[]; databases: TaskDatabase[] }>(`/api/tasks${showDone ? "?done=1" : ""}`)
      .then((r) => {
        setTasks(r.tasks);
        setDatabases(r.databases);
      });
  }, [ws.pages, dbTick, showDone]);

  const target = databases.find((d) => d.id === defaultDb) ?? databases[0];

  const list = useMemo(() => {
    if (!tasks) return [];
    const ids = new Set(tasks.map((t) => t.id));
    const all = [...tasks, ...[...checked.values()].filter((t) => !ids.has(t.id) && ws.tree.byId.has(t.id))];
    const q = query?.trim().toLowerCase();
    const shown = q ? all.filter((t) => pageTitle(t).toLowerCase().includes(q)) : all;
    const byTitle = (a: Task, b: Task) => pageTitle(a).localeCompare(pageTitle(b));
    return shown.sort((a, b) => {
      if (sort === "title") return byTitle(a, b);
      if (sort === "created") return b.createdAt - a.createdAt;
      // Due date: soonest first, undated last, then newest.
      if (a.due && b.due) return a.due.localeCompare(b.due) || byTitle(a, b);
      if (a.due || b.due) return a.due ? -1 : 1;
      return b.createdAt - a.createdAt;
    });
  }, [tasks, checked, query, sort, ws.tree]);

  async function toggle(task: Task) {
    const done = !task.done;
    const next = { ...task, done, status: done ? "Done" : "Not started" };
    setTasks((ts) => ts?.map((t) => (t.id === task.id ? next : t)) ?? ts);
    setChecked((m) => new Map(m).set(task.id, next));
    await api.patch(`/api/tasks/${task.id}`, { done });
  }

  async function create(title: string, databaseId = target?.id): Promise<string> {
    const { page } = await api.post<{ page: { id: string } }>("/api/tasks", { title, databaseId });
    await ws.refresh();
    return page.id;
  }

  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="page-shell">
      <header className="topbar">
        {props.onBack && (
          <button className="icon-btn m-back" title="Back" onClick={props.onBack}>
            <ChevronLeft size={24} strokeWidth={1.8} />
          </button>
        )}
        <nav className="crumbs">
          <span className="crumb-wrap">
            <span className="crumb">
              <span className="crumb-icon">
                <SquareCheckBig size={14} strokeWidth={1.8} />
              </span>
              <span className="crumb-title">My Tasks</span>
            </span>
          </span>
        </nav>
      </header>
      <div className="page-scroll">
        <article className="page is-wide tasks-page">
          <h1 className="tasks-title">My Tasks</h1>
          <div className="db-bar tasks-bar">
            <div className="db-tabs">
              <span className="db-tab is-active">
                <SquareCheckBig size={14} strokeWidth={1.8} /> My Tasks
              </span>
            </div>
            <div className="db-tools">
              <span className="anchor">
                <button
                  className={`icon-btn${showDone ? " is-on" : ""}`}
                  title="Filter"
                  onClick={() => setMenu(menu === "filter" ? null : "filter")}
                >
                  <ListFilter size={15} />
                </button>
                {menu === "filter" && (
                  <Menu onClose={() => setMenu(null)}>
                    <button className="menu-item" onClick={() => (setShowDone(false), setMenu(null))}>
                      Open tasks {!showDone && <Check size={14} className="menu-check" />}
                    </button>
                    <button className="menu-item" onClick={() => (setShowDone(true), setMenu(null))}>
                      All tasks, including done {showDone && <Check size={14} className="menu-check" />}
                    </button>
                  </Menu>
                )}
              </span>
              <span className="anchor">
                <button className="icon-btn" title="Sort" onClick={() => setMenu(menu === "sort" ? null : "sort")}>
                  <ArrowUpDown size={15} />
                </button>
                {menu === "sort" && (
                  <Menu onClose={() => setMenu(null)}>
                    {(
                      [
                        ["due", "Due date"],
                        ["created", "Newest first"],
                        ["title", "Name"],
                      ] as const
                    ).map(([key, label]) => (
                      <button key={key} className="menu-item" onClick={() => (setSort(key), setMenu(null))}>
                        {label} {sort === key && <Check size={14} className="menu-check" />}
                      </button>
                    ))}
                  </Menu>
                )}
              </span>
              {query === null ? (
                <button className="icon-btn" title="Search" onClick={() => setQuery("")}>
                  <Search size={15} />
                </button>
              ) : (
                <span className="tasks-search">
                  <Search size={14} />
                  <input
                    autoFocus
                    value={query}
                    placeholder="Type to search…"
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => e.key === "Escape" && setQuery(null)}
                  />
                  <button className="icon-btn" title="Clear" onClick={() => setQuery(null)}>
                    <X size={13} />
                  </button>
                </span>
              )}
              <span className="anchor tasks-new">
                <button
                  className="btn tasks-new-btn"
                  onClick={async () => props.onNavigate(`/p/${await create("")}`)}
                  title={target ? `New task in ${pageTitle(target)}` : "New task"}
                >
                  New task
                </button>
                {databases.length > 0 && (
                  <button
                    className="btn tasks-new-more"
                    title="Choose where new tasks go"
                    onClick={() => setMenu(menu === "new" ? null : "new")}
                  >
                    <ChevronDown size={14} />
                  </button>
                )}
                {menu === "new" && (
                  <Menu onClose={() => setMenu(null)} right>
                    <div className="menu-label">Add new tasks to</div>
                    {databases.map((d) => (
                      <button key={d.id} className="menu-item" onClick={() => (setDefaultDb(d.id), setMenu(null))}>
                        <span className="tasks-db-icon"><PageIcon icon={d.icon} size={14} fallback={<ListChecks size={14} />} /></span>
                        {pageTitle(d)}
                        {target?.id === d.id && <Check size={14} className="menu-check" />}
                      </button>
                    ))}
                    <div className="menu-sep" />
                    <button
                      className="menu-item"
                      onClick={async () => {
                        setMenu(null);
                        const page = await ws.createDatabase({ title: "Tasks", tasks: true });
                        setDefaultDb(page.id);
                        props.onNavigate(`/p/${page.id}`);
                      }}
                    >
                      <Plus size={14} /> New task database
                    </button>
                  </Menu>
                )}
              </span>
            </div>
          </div>

          {tasks === null ? null : (
            <div className="tasks-list">
              {list.map((t) => {
                const overdue = !!t.due && !t.done && t.due.slice(0, 10) < today;
                return (
                  <div key={t.id} className={`task-row${t.done ? " is-done" : ""}`}>
                    <button
                      className={`db-check task-check${t.done ? " is-on" : ""}`}
                      title={t.done ? "Mark as not done" : "Mark as done"}
                      onClick={() => void toggle(t)}
                    >
                      {t.done && <Check size={12} strokeWidth={3} />}
                    </button>
                    <button className="task-name" onClick={() => props.onNavigate(`/p/${t.id}`)}>
                      <span className="task-icon"><PageIcon icon={t.icon} size={15} fallback={<FileText size={15} strokeWidth={1.6} />} /></span>
                      <span className="task-title">{pageTitle(t)}</span>
                    </button>
                    <span className={`task-due${overdue ? " is-overdue" : ""}`}>{t.due ? formatDue(t.due) : ""}</span>
                    <button
                      className="task-db"
                      title={`Open ${pageTitle({ title: t.databaseTitle })}`}
                      onClick={() => props.onNavigate(`/p/${t.databaseId}`)}
                    >
                      <span className="tasks-db-icon">{t.databaseIcon ?? <ListChecks size={14} />}</span>
                      {pageTitle({ title: t.databaseTitle })}
                    </button>
                  </div>
                );
              })}
              {!list.length && !adding && (
                <div className="tasks-empty">
                  {query ? "No tasks match your search." : "No tasks assigned to you. Nice."}
                </div>
              )}
              {adding ? (
                <NewTaskRow
                  onCreate={(title) => create(title)}
                  onClose={() => setAdding(false)}
                />
              ) : (
                <button className="task-add" onClick={() => setAdding(true)}>
                  <Plus size={15} /> New task
                </button>
              )}
            </div>
          )}
        </article>
      </div>
    </div>
  );
}

/** Inline "+ New task": Enter adds it and keeps the row open for the next one. */
function NewTaskRow(props: { onCreate: (title: string) => Promise<unknown>; onClose: () => void }) {
  const [title, setTitle] = useState("");
  const busy = useRef(false);
  const submit = async () => {
    const t = title.trim();
    if (!t || busy.current) return;
    busy.current = true;
    try {
      await props.onCreate(t);
      setTitle("");
    } finally {
      busy.current = false;
    }
  };
  return (
    <div className="task-row is-new">
      <span className="db-check task-check" />
      <input
        className="task-input"
        autoFocus
        value={title}
        placeholder="Task name"
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void submit();
          } else if (e.key === "Escape") props.onClose();
        }}
        onBlur={() => {
          if (title.trim()) void submit().then(props.onClose);
          else props.onClose();
        }}
      />
    </div>
  );
}

function Menu(props: { children: React.ReactNode; onClose: () => void; right?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => !ref.current?.parentElement?.contains(e.target as Node) && props.onClose();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    addEventListener("mousedown", onDown, true);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("mousedown", onDown, true);
      removeEventListener("keydown", onKey);
    };
  }, [props]);
  return (
    <div ref={ref} className={`popover tasks-menu${props.right ? " is-right" : ""}`}>
      {props.children}
    </div>
  );
}

function formatDue(due: string): string {
  const d = new Date(due.length === 10 ? `${due}T00:00` : due);
  return d.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
}
