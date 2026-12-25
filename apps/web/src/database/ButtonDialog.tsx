import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MousePointerClick, X } from "lucide-react";
import { api } from "../api";
import { useDirectory } from "../directory";
import { buttonSteps } from "../../shared/dbschema.ts";
import { MAX_STEPS, type Step } from "../../shared/actions.ts";
import { Confirm } from "../actions/Confirm";
import { StepsEditor } from "../actions/StepsEditor";
import { BUTTON_SETUP, type ButtonToSetUp } from "./buttonSetup";

// ── A button property's setup ────────────────────────────────────────────────
// "Edit automation": the button's name, when it runs, and what it
// does. Unlike a button in a page it's in every row, so nothing changes until
// Save.

export default function ButtonSetupHost({ theme }: { theme: "light" | "dark" }) {
  const [open, setOpen] = useState<ButtonToSetUp | null>(null);
  useEffect(() => {
    const onOpen = (e: Event) => setOpen((e as CustomEvent<ButtonToSetUp>).detail);
    addEventListener(BUTTON_SETUP, onOpen);
    return () => removeEventListener(BUTTON_SETUP, onOpen);
  }, []);
  return open && <ButtonSetup key={open.prop.id} {...open} theme={theme} onClose={() => setOpen(null)} />;
}

function ButtonSetup({ databaseId, prop, rowId, theme, onClose }: ButtonToSetUp & { theme: "light" | "dark"; onClose: () => void }) {
  const { pages } = useDirectory();
  const [name, setName] = useState(prop.name);
  const [steps, setSteps] = useState<Step[]>(() => buttonSteps(prop));
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = name.trim() !== prop.name || JSON.stringify(steps) !== JSON.stringify(buttonSteps(prop));
  const page = rowId ?? [...pages.values()].find((p) => p.parentId === databaseId)?.id ?? "";

  const save = async () => {
    setBusy(true);
    try {
      await api.patch(`/api/databases/${databaseId}/properties/${prop.id}`, { ...(name.trim() ? { name: name.trim() } : {}), config: { steps } });
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  const leave = () => (changed ? setLeaving(true) : onClose());
  const latest = useRef(leave);
  latest.current = leave;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A menu that's open over it takes Escape first.
      if (e.key !== "Escape" || document.querySelector(".db-popover, .page-menu, .bn-suggestion-menu, .kv-confirm")) return;
      e.preventDefault();
      e.stopPropagation();
      latest.current();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, []);

  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && leave()}>
      <div className="modal db-button-setup" role="dialog" aria-modal="true" aria-label="Edit automation">
        <div className="db-button-head">
          <input autoFocus={matchMedia("(pointer: fine)").matches} value={name} maxLength={200} placeholder="Button" aria-label="Button name" onChange={(e) => setName(e.target.value)} />
          <button type="button" className="icon-btn" title="Close" aria-label="Close" onClick={leave}>
            <X size={17} />
          </button>
        </div>
        <div className="db-button-body kv-btn-setup">
          <div className="kv-btn-part">When</div>
          <div className="kv-btn-when">
            <MousePointerClick size={16} strokeWidth={1.7} /> <span>Button</span> is clicked
          </div>
          <div className="kv-btn-line" aria-hidden />
          <div className="kv-btn-part">
            Do {steps.length >= MAX_STEPS && <span className="dim">{MAX_STEPS} actions at most</span>}
          </div>
          <StepsEditor steps={steps} onChange={setSteps} pageId={page} database={databaseId} theme={theme} />
        </div>
        <div className="db-button-foot">
          {error && (
            <span className="db-file-error" role="alert">
              {error}
            </span>
          )}
          <button type="button" className="btn btn-outline" onClick={leave}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!changed || busy} onClick={() => void save()}>
            Save
          </button>
        </div>
      </div>
      {leaving && (
        <Confirm
          message="Save the changes to this button?"
          yes="Save"
          no="Discard"
          answer={(yes) => {
            setLeaving(false);
            if (yes) void save();
            else onClose();
          }}
          dismiss={() => setLeaving(false)}
        />
      )}
    </div>,
    document.querySelector(".app") ?? document.body,
  );
}
