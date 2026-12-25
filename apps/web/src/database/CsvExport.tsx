import { useEffect, useState, type ReactNode } from "react";
import { Database, FileText, X } from "lucide-react";
import { api, type Database as DatabaseData } from "../api";
import { pageTitle, useLocalPref, type Workspace } from "../store";
import { Pick, PickList } from "../actions/Pick";
import { saveFile } from "../saveFile";
import { databaseCsv, fileName, zipOf } from "./exportCsv";
import { ViewIcon } from "./ViewIcon";

// ── Export a database ────────────────────────────────────────────────────────
// Export: the view on screen or everything, and whether the pages in
// the rows come along. Made here from what the app has, so a CSV works offline.

const ALL = "all";

export function CsvExport(props: { databaseId: string; linkId?: string; ws: Workspace; onClose: () => void }) {
  const { databaseId, linkId, ws, onClose } = props;
  const [database, setDatabase] = useState<DatabaseData | null>(null);
  const [active] = useLocalPref<string | null>(`kv-dbview-${linkId ?? databaseId}`, null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [pages, setPages] = useState(false);
  const [state, setState] = useState<{ busy: string; error: string }>({ busy: "", error: "" });
  const title = pageTitle(ws.tree.byId.get(databaseId));

  useEffect(() => {
    let live = true;
    api.get<{ database: DatabaseData }>(`/api/databases/${databaseId}${linkId ? `?link=${encodeURIComponent(linkId)}` : ""}`).then(
      (r) => live && setDatabase(r.database),
      (err) => live && setState({ busy: "", error: (err as Error).message }),
    );
    return () => {
      live = false;
    };
  }, [databaseId, linkId]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector(".db-popover")) return;
      e.preventDefault();
      onClose();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);

  const views = (database?.views ?? []).filter((v) => (v.linkId ?? null) === (linkId ?? null)).sort((a, b) => a.position - b.position);
  const current = views.find((v) => v.id === active) ?? views[0];
  const view = chosen === ALL ? undefined : (views.find((v) => v.id === chosen) ?? current);

  const run = async () => {
    if (!database || state.busy) return;
    setState({ busy: "Exporting…", error: "" });
    try {
      const { csv, rows } = databaseCsv({ id: databaseId, database, pages: ws.pages, members: ws.members, viewId: view?.id ?? null, origin: location.origin });
      const name = fileName(title);
      if (!pages) await saveFile(`${name}.csv`, csv, "text/csv");
      else {
        const { zip, failed } = await zipOf(name, csv, rows, (n) => setState({ busy: `Exporting ${n} of ${rows.length}…`, error: "" }));
        await saveFile(`${name}.zip`, zip, "application/zip");
        if (failed) return setState({ busy: "", error: `${failed === 1 ? "One page's text" : `${failed} pages' text`} couldn't be read, so ${failed === 1 ? "it has" : "they have"} only a title.` });
      }
      onClose();
    } catch (err) {
      setState({ busy: "", error: (err as Error).message });
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal csv-export" role="dialog" aria-modal="true" aria-label={`Export ${title}`}>
        <div className="csv-export-head">
          <h2>Export</h2>
          <button className="icon-btn" title="Close" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <Line label="Export format">
          <span className="csv-export-fixed">{pages ? "Markdown & CSV" : "CSV"}</span>
        </Line>
        <Line label="Database view">
          <Pick
            title="Database view"
            width={300}
            label={
              view ? (
                <>
                  <ViewIcon type={view.type} size={14} /> {view.name}
                </>
              ) : (
                <>
                  <Database size={14} /> Everything
                </>
              )
            }
          >
            {(close) => (
              <PickList
                rows={[
                  ...views.map((v) => ({ id: v.id, label: v.name, hint: v.id === current?.id ? "Current view" : undefined, icon: <ViewIcon type={v.type} size={14} />, checked: v.id === view?.id || undefined })),
                  { id: ALL, label: "Everything", hint: "All rows and properties", icon: <Database size={14} />, checked: !view || undefined },
                ]}
                onPick={(id) => {
                  setChosen(id);
                  close();
                }}
              />
            )}
          </Pick>
        </Line>
        <button className="csv-export-line" role="switch" aria-checked={pages} onClick={() => setPages(!pages)}>
          <span>
            Include page content
            <span className="dim small">Each row's page as a Markdown file, in a .zip</span>
          </span>
          <span className={`kv-switch${pages ? " is-on" : ""}`} aria-hidden />
        </button>
        {state.error && (
          <p className="csv-problem" role="alert">
            {state.error}
          </p>
        )}
        <div className="csv-foot">
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" autoFocus disabled={!database || !!state.busy} onClick={() => void run()}>
            {state.busy || (
              <>
                <FileText size={14} /> Export
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

const Line = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="csv-export-line">
    <span>{label}</span>
    {children}
  </div>
);
