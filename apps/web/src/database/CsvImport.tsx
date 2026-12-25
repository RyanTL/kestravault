import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, CircleCheck, Database, EyeOff, FileText, Import, Lock, Paperclip, SquarePlus, Table, TriangleAlert, Users, X } from "lucide-react";
import { api, type Database as DatabaseData, type Page } from "../api";
import { pageTitle, type Workspace } from "../store";
import { Pick, PickList, type PickRow } from "../actions/Pick";
import { PageIcon } from "../components/PageIcon";
import { CSV_TYPES, TITLE_TARGET, decodeCsv, guessTargets, isFillable, readCsv, splitNames, typeOfColumn, unreadable, type CsvGrid, type CsvTarget, type CsvType } from "../../shared/csv.ts";
import { relationConfig, type PropertyType } from "../../shared/dbschema.ts";
import { PROPERTY_TYPES, PropertyIcon } from "./cells";
import type { CsvDialog } from "./csvDialogs";

// ── Import CSV ───────────────────────────────────────────────────────────────
// dialog, in its two steps: the file and where it goes, then what
// each column becomes. Beside them, the table as it will be. Here that shows
// the file's own rows, and says which cells won't fit before they're lost.

type Request = Extract<CsvDialog, { kind: "import" }>;
type Place = { into: "new"; parentId: string | null; private: boolean } | { into: "database"; id: string | null };

interface Done {
  page: Page;
  made: boolean;
  rows: string[];
  added: { id: string; name: string }[];
  missed: { column: string; count: number; example: string }[];
}

const typeLabel = (type: PropertyType) => PROPERTY_TYPES.find((t) => t.type === type)?.label ?? type;
const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;
const PREVIEW_ROWS = 12;

export function CsvImport(props: { request: Request; ws: Workspace; onNavigate: (path: string) => void; onClose: () => void }) {
  const { request, ws, onClose } = props;
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [error, setError] = useState("");
  const [place, setPlace] = useState<Place>(() =>
    request.databaseId ? { into: "database", id: request.databaseId } : { into: "new", parentId: request.parentId ?? null, private: true },
  );
  const [step, setStep] = useState<"file" | "columns">("file");
  const [headers, setHeaders] = useState(true);
  const [target, setTarget] = useState<DatabaseData | null>(null);
  const [chosen, setChosen] = useState<CsvTarget[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const take = async (f: File | undefined) => {
    if (!f) return;
    setError("");
    setChosen(null);
    try {
      const text = decodeCsv(new Uint8Array(await f.arrayBuffer()));
      readCsv(text);
      setFile({ name: f.name, text });
    } catch (err) {
      setFile(null);
      setError(sentence(err));
    }
  };
  const first = useRef(request.file);
  useEffect(() => {
    void take(first.current);
    first.current = undefined;
  }, []);

  const databaseId = place.into === "database" ? place.id : null;
  useEffect(() => {
    setTarget(null);
    setChosen(null);
    if (!databaseId) return;
    let live = true;
    api.get<{ database: DatabaseData }>(`/api/databases/${databaseId}`).then(
      (r) => live && setTarget(r.database),
      (err) => live && setError(sentence(err)),
    );
    return () => {
      live = false;
    };
  }, [databaseId]);

  const grid = useMemo(() => {
    try {
      return file && readCsv(file.text, headers);
    } catch {
      return null;
    }
  }, [file, headers]);
  const guessed = useMemo(() => (grid ? guessTargets(grid, databaseId ? target : null) : []), [grid, target, databaseId]);
  const targets = chosen ?? guessed;
  const title = file ? file.name.replace(/\.[^.]+$/, "") : "";
  const ready = !!grid && (place.into === "new" || !!target);

  const setColumn = (i: number, to: CsvTarget) => {
    const next = [...targets];
    // A property takes one column: the one that had it becomes a property of its own.
    if (to && "to" in to) next.forEach((t, j) => j !== i && t && "to" in t && t.to === to.to && (next[j] = { type: typeOfColumn(grid!, j) }));
    next[i] = to;
    setChosen(next);
  };

  const run = async () => {
    if (!file || busy) return;
    setBusy(true);
    setError("");
    try {
      const made = await api.post<Omit<Done, "made">>("/api/csv", {
        text: file.text,
        headers,
        targets,
        ...(place.into === "database" ? { databaseId: place.id } : { title, parentId: place.parentId, private: place.private }),
      });
      await ws.refresh();
      if (place.into === "new") request.onMade?.(made.page);
      setDone({ ...made, made: place.into === "new" });
    } catch (err) {
      setError(sentence(err));
    } finally {
      setBusy(false);
    }
  };
  const undo = async () => {
    if (!done || busy) return;
    setBusy(true);
    try {
      await api.post("/api/csv/undo", { databaseId: done.page.id, made: done.made, rows: done.rows, added: done.added.map((a) => a.id) });
      await ws.refresh();
      onClose();
    } catch (err) {
      setError(sentence(err));
      setBusy(false);
    }
  };

  // Escape goes back a step, then closes. (An open list closes first: it stops the key itself.)
  const back = () => (step === "columns" && !done ? setStep("file") : onClose());
  const latest = useRef(back);
  useEffect(() => {
    latest.current = busy ? () => undefined : back;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector(".db-popover")) return;
      e.preventDefault();
      latest.current();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const goTo = () => {
    onClose();
    // A database put in the page someone is on is already in front of them.
    if (!(done!.made && request.onMade)) props.onNavigate(`/p/${done!.page.id}`);
  };

  return (
    <div className="modal-backdrop is-center" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div
        className={`modal csv-modal${done ? " is-done" : ""}${over ? " is-over" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label="Import CSV"
        onDragOver={(e) => {
          if (done || !e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
        onDrop={(e) => {
          if (done || !e.dataTransfer.files.length) return;
          e.preventDefault();
          setOver(false);
          setStep("file");
          void take(e.dataTransfer.files[0]);
        }}
      >
        {done ? (
          <Finished done={done} busy={busy} error={error} here={!!(done.made && request.onMade)} onOpen={goTo} onUndo={() => void undo()} onClose={onClose} />
        ) : (
          <>
            <div className="csv-side">
              <button className="icon-btn csv-back" title={step === "file" ? "Close" : "Back"} aria-label={step === "file" ? "Close" : "Back"} onClick={back}>
                {step === "file" ? <X size={16} /> : <ArrowLeft size={16} />}
              </button>
              {step === "file" ? (
                <>
                  <h2>Import CSV</h2>
                  <p className="dim">{request.databaseId ? "Add your file's rows to this database. What's there stays as it is." : "Make a new database from your file, or add its rows to one you have."}</p>
                  <div className="csv-label">Upload CSV</div>
                  {file ? (
                    <div className="csv-file">
                      <FileText size={15} />
                      <span>{file.name}</span>
                      <button className="icon-btn" title="Remove file" aria-label="Remove file" onClick={() => (setFile(null), setChosen(null))}>
                        <X size={14} />
                      </button>
                    </div>
                  ) : (
                    <button className="btn csv-choose" autoFocus onClick={() => input.current?.click()}>
                      <Paperclip size={14} /> Choose file
                    </button>
                  )}
                  <input
                    ref={input}
                    type="file"
                    accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
                    hidden
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      void take(f);
                    }}
                  />
                  {!request.databaseId && (
                    <>
                      <div className="csv-label">Import method</div>
                      <Method
                        on={place.into === "new"}
                        icon={<SquarePlus size={15} />}
                        name="Create a new database"
                        about="Start fresh with a database of your file's rows"
                        onPick={() => setPlace({ into: "new", parentId: request.parentId ?? null, private: true })}
                      />
                      <Method
                        on={place.into === "database"}
                        icon={<Import size={15} />}
                        name="Import into existing database"
                        about="Add your file's rows to a database you have"
                        onPick={() => setPlace({ into: "database", id: null })}
                      />
                    </>
                  )}
                  <div className="csv-label">Import location</div>
                  <Location ws={ws} place={place} fixed={!!request.databaseId} onPlace={setPlace} />
                  {error && <Problem>{error}</Problem>}
                  <div className="csv-foot">
                    <button className="btn btn-primary" disabled={!ready} onClick={() => setStep("columns")}>
                      Map CSV columns
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <h2>Set up columns</h2>
                  <p className="dim">Choose the property for each column in your file.</p>
                  <button className="csv-headers" role="switch" aria-checked={headers} onClick={() => (setHeaders(!headers), setChosen(null))}>
                    <span className={`kv-switch${headers ? " is-on" : ""}`} aria-hidden /> Use first row as headers
                  </button>
                  <div className="csv-columns">
                    <div className="csv-label">File column</div>
                    <span />
                    <div className="csv-label">Property</div>
                    {grid?.names.map((name, i) => (
                      <Column key={i} ws={ws} grid={grid} at={i} name={name} target={targets[i] ?? null} into={databaseId ? target : null} onTarget={(t) => setColumn(i, t)} />
                    ))}
                  </div>
                  {error && <Problem>{error}</Problem>}
                  <div className="csv-foot">
                    <button className="btn btn-primary" disabled={!grid || busy || !targets.some(Boolean)} onClick={() => void run()}>
                      {busy ? "Importing…" : `Import ${grid ? plural(grid.rows.length, "row") : "CSV"}`}
                    </button>
                    <button className="btn csv-cancel" disabled={busy} onClick={onClose}>
                      Cancel
                    </button>
                  </div>
                </>
              )}
            </div>
            <Preview title={place.into === "database" && place.id ? pageTitle(ws.tree.byId.get(place.id)) : title} icon={databaseId ? ws.tree.byId.get(databaseId)?.icon : null} grid={grid} targets={targets} into={databaseId ? target : null} />
          </>
        )}
      </div>
    </div>
  );
}

const sentence = (err: unknown) => {
  const text = (err as Error).message || "Something went wrong";
  return `${text[0]!.toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;
};

const Problem = ({ children }: { children: ReactNode }) => (
  <p className="csv-problem" role="alert">
    {children}
  </p>
);

function Method(props: { on: boolean; icon: ReactNode; name: string; about: string; onPick: () => void }) {
  return (
    <button className={`csv-method${props.on ? " is-on" : ""}`} role="radio" aria-checked={props.on} onClick={props.onPick}>
      {props.icon}
      <span>
        <b>{props.name}</b>
        <span className="dim small">{props.about}</span>
      </span>
      <span className="csv-radio" aria-hidden />
    </button>
  );
}

const iconOf = (p: Page) => <PageIcon icon={p.icon} size={15} fallback={p.isDatabase ? <Table size={15} strokeWidth={1.6} /> : <FileText size={15} strokeWidth={1.6} />} />;

/** Private, Workspace or a page for a new database; a database for the rows of one that's there. */
function Location(props: { ws: Workspace; place: Place; fixed: boolean; onPlace: (p: Place) => void }) {
  const { ws, place } = props;
  const at = place.into === "new" ? place.parentId : place.id;
  const page = at ? ws.tree.byId.get(at) : undefined;
  const recent = [...ws.pages].sort((a, b) => b.updatedAt - a.updatedAt);
  const rowOf = (p: Page): PickRow => ({ id: p.id, label: pageTitle(p), icon: iconOf(p), group: place.into === "new" ? "Pages" : undefined, checked: p.id === at || undefined });
  const label: ReactNode = page ? (
    <>
      {iconOf(page)} {pageTitle(page)}
    </>
  ) : place.into === "database" ? (
    <>
      <Database size={15} /> Choose a database
    </>
  ) : place.private ? (
    <>
      <Lock size={15} /> Private
    </>
  ) : (
    <>
      <Users size={15} /> Workspace
    </>
  );
  if (props.fixed) return <div className="csv-location is-fixed">{label}</div>;
  return (
    <Pick className="csv-location" label={label} title="Import location" empty={place.into === "database" && !page} width={300}>
      {(close) => (
        <PickList
          search={place.into === "new" ? "Search pages" : "Search databases"}
          empty={place.into === "new" ? "No pages" : "No databases"}
          rows={
            place.into === "new"
              ? [
                  { id: "private", label: "Private", icon: <Lock size={15} />, checked: (!at && place.private) || undefined },
                  { id: "workspace", label: "Workspace", icon: <Users size={15} />, checked: (!at && !place.private) || undefined },
                  ...recent.filter((p) => !p.isDatabase).map(rowOf),
                ]
              : recent.filter((p) => p.isDatabase).map(rowOf)
          }
          onPick={(id) => {
            if (place.into === "database") props.onPlace({ into: "database", id });
            else if (id === "private" || id === "workspace") props.onPlace({ into: "new", parentId: null, private: id === "private" });
            else props.onPlace({ into: "new", parentId: id, private: false });
            close();
          }}
        />
      )}
    </Pick>
  );
}

/** What of a column wouldn't come in, as a few words. */
function lossOf(ws: Workspace, grid: CsvGrid, at: number, type: PropertyType, relatedTo: string | undefined): string {
  const say = (list: string[], what: string) => (list.length ? `${plural(list.length, "cell")} like “${list[0]!.slice(0, 40)}” ${list.length === 1 ? "isn't" : "aren't"} ${what}, and will be left empty` : "");
  if (type === "person" || type === "relation") {
    const names = new Set(
      (type === "person" ? ws.members.flatMap((m) => [m.name, m.email]) : ws.pages.filter((p) => p.parentId === relatedTo).map((p) => p.title)).map((n) => n.trim().toLowerCase()),
    );
    const lost = grid.rows.flatMap((r) => splitNames(r[at]!, names)).filter((n) => !names.has(n.toLowerCase()));
    return lost.length ? `“${lost[0]!.slice(0, 40)}”${lost.length > 1 ? ` and ${plural(lost.length - 1, "other")}` : ""} ${lost.length > 1 ? "aren't" : "isn't"} ${type === "person" ? "in this workspace" : "a page there"}, and will be left out` : "";
  }
  return say(unreadable(grid, at, type), type === "number" ? "a number" : type === "date" ? "a date" : "a checkbox");
}

function Column(props: { ws: Workspace; grid: CsvGrid; at: number; name: string; target: CsvTarget; into: DatabaseData | null; onTarget: (t: CsvTarget) => void }) {
  const { target, into, grid, at } = props;
  const prop = target && "to" in target ? into?.properties.find((p) => p.id === target.to) : undefined;
  const type: PropertyType | null = target ? ("type" in target ? target.type : (prop?.type ?? null)) : null;
  const relatedTo = prop && relationConfig(prop)?.databaseId;
  const loss = useMemo(() => (type ? lossOf(props.ws, grid, at, type, relatedTo) : ""), [props.ws, grid, at, type, relatedTo]);
  const isTitle = !!target && "to" in target && target.to === TITLE_TARGET;
  const titleName = into?.titleName ?? "Title";
  const label: ReactNode = !target ? (
    <>
      <EyeOff size={14} /> Don't import
    </>
  ) : isTitle ? (
    <>
      <span className="csv-aa">Aa</span> {titleName}
    </>
  ) : (
    <>
      <PropertyIcon type={type!} /> {prop?.name ?? typeLabel(type!)}
    </>
  );
  const rows: PickRow[] = [
    { id: "none", label: "Don't import", icon: <EyeOff size={14} />, checked: !target || undefined },
    { id: `to:${TITLE_TARGET}`, label: titleName, icon: <span className="csv-aa">Aa</span>, hint: into ? "Title" : undefined, group: into ? "Existing property" : undefined, checked: isTitle || undefined },
    ...(into?.properties.filter(isFillable) ?? []).map((p) => ({ id: `to:${p.id}`, label: p.name, icon: <PropertyIcon type={p.type} />, group: "Existing property", checked: p.id === prop?.id || undefined })),
    ...CSV_TYPES.map((t) => ({ id: `new:${t}`, label: typeLabel(t), icon: <PropertyIcon type={t} />, group: "New property", checked: (!!target && "type" in target && target.type === t) || undefined })),
  ];
  return (
    <>
      <div className="csv-name" title={props.name}>
        {props.name}
      </div>
      <ArrowRight size={13} className="dim" aria-hidden />
      <Pick className="csv-prop" label={label} title={`Property for ${props.name}`} empty={!target} width={240}>
        {(close) => (
          <PickList
            search="Search properties"
            max={400}
            rows={rows}
            onPick={(id) => {
              props.onTarget(id === "none" ? null : id.startsWith("to:") ? { to: id.slice(3) } : { type: id.slice(4) as CsvType });
              close();
            }}
          />
        )}
      </Pick>
      {loss && (
        <div className="csv-loss">
          <TriangleAlert size={12} /> <span>{loss}.</span>
        </div>
      )}
    </>
  );
}

/** The table as it will be: the file's first rows under the properties they go to, or gray lines until there's a file. */
function Preview(props: { title: string; icon: string | null | undefined; grid: CsvGrid | null; targets: CsvTarget[]; into: DatabaseData | null }) {
  const { grid, targets, into } = props;
  const isTitle = (t: CsvTarget) => !!t && "to" in t && t.to === TITLE_TARGET;
  const columns = targets
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => t)
    .sort((a, b) => Number(isTitle(b.t)) - Number(isTitle(a.t)));
  return (
    <div className="csv-preview" aria-hidden={!grid}>
      <div className="csv-preview-title">
        <PageIcon icon={props.icon ?? null} size={18} fallback={<Table size={18} strokeWidth={1.6} />} /> {props.title || "New table"}
      </div>
      {grid ? (
        <>
          <table>
            <thead>
              <tr>
                {columns.map(({ t, i }) => {
                  const prop = t && "to" in t ? into?.properties.find((p) => p.id === t.to) : undefined;
                  return (
                    <th key={i}>
                      {isTitle(t) ? <span className="csv-aa">Aa</span> : <PropertyIcon type={prop?.type ?? (t as { type: CsvType }).type} />}
                      {isTitle(t) ? (into?.titleName ?? grid.names[i]) : (prop?.name ?? grid.names[i])}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {grid.rows.slice(0, PREVIEW_ROWS).map((r, n) => (
                <tr key={n}>
                  {columns.map(({ i }) => (
                    <td key={i}>{r[i]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {grid.rows.length > PREVIEW_ROWS && <div className="dim small csv-more">and {plural(grid.rows.length - PREVIEW_ROWS, "more row")}</div>}
        </>
      ) : (
        <div className="csv-ghost">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i}>
              <span />
              <span />
              <span />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Finished(props: { done: Done; busy: boolean; error: string; here: boolean; onOpen: () => void; onUndo: () => void; onClose: () => void }) {
  const { done } = props;
  return (
    <div className="csv-done">
      <button className="icon-btn csv-back" title="Close" aria-label="Close" onClick={props.onClose}>
        <X size={16} />
      </button>
      <CircleCheck size={34} strokeWidth={1.6} />
      <h2>Import complete</h2>
      <p className="dim">
        {plural(done.rows.length, "row")} added to {pageTitle(done.page)}
        {!done.made && done.added.length > 0 && `, with ${plural(done.added.length, "new property").replace("propertys", "properties")}`}.
      </p>
      {done.missed.length > 0 && (
        <ul className="csv-missed">
          {done.missed.map((m) => (
            <li key={m.column}>
              <TriangleAlert size={12} /> {m.column}: {plural(m.count, "cell")} left empty, like “{m.example}”
            </li>
          ))}
        </ul>
      )}
      {props.error && <Problem>{props.error}</Problem>}
      <div className="csv-done-actions">
        <button className="btn btn-primary" autoFocus onClick={props.onOpen}>
          {props.here ? "Done" : "Go to import"}
        </button>
        <button className="btn btn-outline" disabled={props.busy} title={done.made ? "Move the new database to Trash" : "Remove the rows and properties this added"} onClick={props.onUndo}>
          {props.busy ? "Undoing…" : "Undo"}
        </button>
      </div>
    </div>
  );
}
