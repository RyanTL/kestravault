import { useCallback, useEffect, useState, type ReactNode } from "react";
import { FormView, type PlaceField } from "./FormView";
import { loadForm, submitForm, type FormState } from "./load";

/** A form as a whole page, at /form/<id>. */
export function FormScreen(props: { id: string; onSignIn?: () => void; onOpenResponse?: (pageId: string) => void; place?: PlaceField }) {
  const { id, onSignIn } = props;
  const [state, setState] = useState<FormState>({ state: "loading" });
  const load = useCallback(() => void loadForm(id).then(setState), [id]);
  useEffect(load, [load]);
  useEffect(() => {
    if (state.state === "open") document.title = state.form.title;
    if (state.state === "signin") onSignIn?.();
  }, [state, onSignIn]);

  const say = (title: string, text: string, action?: ReactNode) => (
    <div className="kf-screen">
      <div className="kf-say">
        <h1>{title}</h1>
        <p>{text}</p>
        {action}
      </div>
    </div>
  );
  if (state.state === "loading") return <div className="kf-screen" />;
  if (state.state === "closed") return say("This form is closed", "It isn't taking responses any more.");
  if (state.state === "missing" || state.state === "signin") return say("This form isn't available", "The link may be wrong, or the form may have been removed or made private.");
  if (state.state === "failed")
    return say(
      "This form didn't load",
      "Check your connection and try again.",
      <button type="button" className="kf-btn" onClick={load}>
        Try again
      </button>,
    );
  return (
    <div className="kf-screen">
      <FormView form={state.form} place={props.place} onSubmit={(answers, files) => submitForm(id, answers, files)} onOpenResponse={props.onOpenResponse} />
    </div>
  );
}
