import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { LoaderCircle, X } from "lucide-react";
import type { Property } from "../api";
import { getDirectory } from "../directory";
import { buttonSteps } from "../../shared/dbschema.ts";
import { stepProblem } from "../../shared/actions.ts";
import { Confirm, type Ask } from "../actions/Confirm";
import { runSteps } from "../actions/run";
import { openButtonSetup } from "./buttonSetup";

/** button property: the same button in every row, which acts on the row it's in. */
export function RowButton({ prop, rowId }: { prop: Property; rowId: string | undefined }) {
  const steps = useMemo(() => buttonSteps(prop), [prop]);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(null), 3500);
    return () => clearTimeout(t);
  }, [said]);

  const click = async () => {
    if (busy || !rowId) return;
    if (!steps.length || steps.some(stepProblem)) {
      const databaseId = getDirectory().pages.get(rowId)?.parentId;
      if (databaseId) openButtonSetup({ databaseId, prop, rowId });
      return;
    }
    setBusy(true);
    try {
      const done = await runSteps(steps, {
        pageId: rowId,
        insert: () => {},
        confirm: (what) =>
          new Promise((resolve) =>
            setAsk({
              ...what,
              answer: (yes) => {
                setAsk(null);
                resolve(yes);
              },
            }),
          ),
      });
      if (done) setSaid(done);
    } catch (err) {
      setSaid((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const quiet = { onPointerDown: (e: { stopPropagation: () => void }) => e.stopPropagation(), onKeyDown: (e: { stopPropagation: () => void }) => e.stopPropagation() };
  return (
    <>
      <button
        type="button"
        className="db-row-button"
        disabled={!rowId}
        aria-busy={busy}
        onClick={(e) => {
          e.stopPropagation();
          void click();
        }}
        {...quiet}
      >
        {busy && <LoaderCircle size={13} className="spin" />}
        <span>{prop.name}</span>
      </button>
      {ask && <Confirm {...ask} />}
      {said &&
        createPortal(
          <div className="toast" role="status" onClick={(e) => e.stopPropagation()} {...quiet}>
            <span>{said}</span>
            <button className="toast-close" title="Dismiss" onClick={() => setSaid(null)}>
              <X size={14} />
            </button>
          </div>,
          document.querySelector(".app") ?? document.body,
        )}
    </>
  );
}
