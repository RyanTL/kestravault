import { useEffect, useState } from "react";
import { ChevronRight, Sparkles } from "lucide-react";
import { api, type Property } from "../api";

// AI Autofill, in a text or select property's settings (server/autofill.ts).

interface Autofill {
  instructions: string;
  auto: boolean;
  error: string | null;
  waiting: number;
}

const PRESETS = [
  { label: "Summary", text: "A one-sentence summary of the page." },
  { label: "Key info", text: "The key facts on the page, such as names, amounts and dates." },
  { label: "Translation", text: "The page's title translated into Spanish." },
];

export function AutofillSettings({ databaseId, prop }: { databaseId: string; prop: Property }) {
  const url = `/api/databases/${databaseId}/properties/${prop.id}/autofill`;
  const [saved, setSaved] = useState<Autofill | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [auto, setAuto] = useState(true);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);

  useEffect(() => {
    let gone = false;
    api
      .get<{ autofill: Autofill | null }>(url)
      .then(({ autofill }) => {
        if (gone) return;
        setSaved(autofill);
        setText(autofill?.instructions ?? "");
        setAuto(autofill?.auto ?? true);
      })
      .catch(() => {}); // offline: there's nothing to set up
    return () => {
      gone = true;
    };
  }, [url]);
  if (saved === undefined) return null;

  const act = (fn: () => Promise<string>) =>
    void fn()
      .then((said) => setNote({ text: said }))
      .catch((err: Error) => setNote({ text: err.message, bad: true }));
  const save = async (next = auto) => {
    const { autofill } = await api.put<{ autofill: Autofill }>(url, { instructions: text, auto: next });
    setSaved(autofill);
  };
  const changed = text.trim() !== (saved?.instructions ?? "");
  const shown = note ?? (saved?.error ? { text: `The last one failed: ${saved.error}`, bad: true } : saved?.waiting ? { text: `Filling in ${saved.waiting} more…` } : saved && !changed ? { text: "Update all pages replaces what they have now." } : null);

  return (
    <>
      <button className="menu-item" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Sparkles size={15} /> AI Autofill
        <span className="db-calc-current">
          {saved ? "On" : "Off"} <ChevronRight size={14} className={open ? "is-down" : ""} />
        </span>
      </button>
      {open && (
        <div className="db-config db-autofill">
          <div className="db-autofill-presets">
            {PRESETS.filter(() => prop.type === "text").map((p) => (
              <button key={p.label} type="button" onClick={() => setText(p.text)}>
                {p.label}
              </button>
            ))}
          </div>
          <textarea
            className="db-menu-input"
            rows={3}
            aria-label="What the AI should write"
            placeholder={prop.type === "text" ? "What should the AI write?" : "How should the AI choose?"}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setNote(null);
            }}
          />
          <button
            type="button"
            className="db-config-switch menu-item"
            role="switch"
            aria-checked={auto}
            onClick={() => {
              setAuto(!auto);
              if (saved && !changed) act(() => save(!auto).then(() => ""));
            }}
          >
            <span>
              Update on page edits
              <small>A minute after a page was last changed.</small>
            </span>
            <span className={`kv-switch${auto ? " is-on" : ""}`} aria-hidden />
          </button>
          {shown?.text && (
            <div className={shown.bad ? "db-file-error" : "db-config-note"} role={shown.bad ? "alert" : "status"}>
              {shown.text}
            </div>
          )}
          <div className="db-autofill-foot">
            {changed || !saved ? (
              <button type="button" className="btn btn-primary" disabled={!text.trim()} onClick={() => act(() => save().then(() => "Saved."))}>
                {saved ? "Save" : "Turn on"}
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => act(() => api.post<{ pages: number }>(`${url}/fill`).then(({ pages }) => `Filling in ${pages} ${pages === 1 ? "page" : "pages"}.`))}>
                Update all pages
              </button>
            )}
            {saved && (
              <button
                type="button"
                className="btn btn-outline"
                onClick={() =>
                  act(async () => {
                    await api.del(url);
                    setSaved(null);
                    return "Off. What it wrote stays.";
                  })
                }
              >
                Turn off
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
