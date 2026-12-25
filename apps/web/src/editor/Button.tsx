import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createReactBlockSpec } from "@blocknote/react";
import { LoaderCircle, MousePointerClick, Settings2, Smile, TriangleAlert } from "lucide-react";
import { MAX_STEPS, readSteps, stepProblem, writeSteps, type Step } from "../../shared/actions.ts";
import { Confirm, type Ask } from "../actions/Confirm";
import { confetti } from "../actions/confetti";
import { inserter } from "../actions/insert";
import { runSteps } from "../actions/run";
import { StepsEditor } from "../actions/StepsEditor";
import { EmojiPicker } from "../components/EmojiPicker";
import { PageIcon } from "../components/PageIcon";
import { isSuggesting } from "../suggesting";
import { openWhenAdded, useOpenWhenAdded } from "./openWhenAdded";
import type { Editor } from "./schema";
import { SyncedHostContext, type SyncedHost } from "./syncedHost";

// ── The button block ─────────────────────────────────────────────────────────
// a button that inserts blocks, adds and edits pages in databases,
// tells people something, asks first, opens a page, talks to Kestra AI… The
// steps are kept in the block as JSON (shared/actions.ts) and set up in a panel
// under it, saved as they change. Clicking one runs it (actions/run.ts); one
// that isn't finished opens its panel instead.

interface ButtonProps {
  label: string;
  icon: string;
  style: string;
  color: string;
  effect: string;
  actions: string;
}

/** Open a button's setup, from the block menu. */
export const editButton = openWhenAdded;
const iconOf = (blockId: string) => `${blockId}:icon`;
/** Open the choice of its icon, from the block menu. */
export const pickButtonIcon = (blockId: string): void => openWhenAdded(iconOf(blockId));

/** What's missing before it can run, or null. */
const problemOf = (steps: Step[]): string | null => (steps.length ? (steps.map(stepProblem).find(Boolean) ?? null) : "Add an action to this button");

function ButtonView({ id, props, editor }: { id: string; props: ButtonProps; editor: Editor }) {
  const { label, icon, style, color, effect, actions } = props;
  const context = useContext(SyncedHostContext);
  // In a preview, or in what another button inserts, it's only a picture of itself.
  const host = context?.editor === editor ? context : null;
  const steps = useMemo(() => readSteps(actions), [actions]);
  const problem = problemOf(steps);
  const [setup, setSetup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [iconAt, setIconAt] = useState<{ top: number; left: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const suggesting = !!host?.commentsPage && isSuggesting(host.commentsPage);
  const editable = !!host && editor.isEditable && !suggesting;
  useOpenWhenAdded(id, () => editable && setSetup(true));
  useOpenWhenAdded(iconOf(id), () => {
    const r = button.current?.getBoundingClientRect();
    if (editable && r) setIconAt({ top: r.bottom + 6, left: r.left });
  });
  const set = (next: Partial<ButtonProps>) => {
    if (editor.getBlock(id)) editor.updateBlock(id, { props: next } as never);
  };

  const click = async (at: SyncedHost) => {
    if (busy) return;
    if (problem) {
      if (!editable || setup) at.toast(problem);
      else setSetup(true);
      return;
    }
    if (!editable && steps.some((s) => s.do === "insert_blocks")) return at.toast(suggesting ? "Stop suggesting to use this button." : "You can't edit this page.");
    setBusy(true);
    const from = button.current?.getBoundingClientRect();
    try {
      let stopped = false;
      const said = await runSteps(steps, {
        pageId: at.pageId,
        insert: inserter(editor, id),
        confirm: (what) =>
          new Promise((resolve) =>
            setAsk({
              ...what,
              answer: (yes) => {
                stopped = !yes;
                setAsk(null);
                resolve(yes);
              },
            }),
          ),
      });
      if (!stopped && effect === "confetti" && from) confetti(from);
      if (said) at.toast(said);
    } catch (err) {
      at.toast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`kv-button-block${setup && editable ? " is-open" : ""}`} contentEditable={false}>
      <div className="kv-button-row">
        <button
          ref={button}
          type="button"
          className={`kv-button is-${style}${color === "default" ? "" : ` c-${color}`}${label ? "" : " is-unnamed"}`}
          disabled={!host}
          aria-busy={busy}
          onClick={() => host && void click(host)}
        >
          {busy ? <LoaderCircle size={16} className="spin" /> : icon && (
            <span className="kv-button-icon">
              <PageIcon icon={icon} size={17} />
            </span>
          )}
          <span className="kv-button-label">{label || "New button"}</span>
          {problem && editable && <TriangleAlert size={15} strokeWidth={2} className="kv-button-problem" aria-label={problem} />}
        </button>
        {editable && !setup && (
          <button type="button" className="kv-button-edit" title="Edit button" aria-label="Edit button" onClick={() => setSetup(true)}>
            <Settings2 size={16} strokeWidth={1.7} />
          </button>
        )}
      </div>
      {setup && editable && <Setup host={host} label={label} icon={icon} actions={actions} steps={steps} set={set} onIcon={setIconAt} onDone={() => setSetup(false)} />}
      {iconAt &&
        createPortal(
          <EmojiPicker
            anchor={iconAt}
            onPick={(next) => {
              setIconAt(null);
              set({ icon: next ?? "" });
            }}
            onClose={() => setIconAt(null)}
          />,
          document.querySelector(".app") ?? document.body,
        )}
      {ask && <Confirm {...ask} />}
    </div>
  );
}

interface SetupProps {
  host: SyncedHost;
  label: string;
  icon: string;
  actions: string;
  steps: Step[];
  set: (next: Partial<ButtonProps>) => void;
  onIcon: (at: { top: number; left: number }) => void;
  onDone: () => void;
}

function Setup({ host, label, icon, steps, set, onIcon, onDone }: SetupProps) {
  const [name, setName] = useState(label);
  const [seen, setSeen] = useState(label);
  if (seen !== label) {
    setSeen(label);
    if (name.trim() !== label) setName(label);
  }
  const field = useRef<HTMLInputElement>(null);
  const [untouched] = useState(!label && !steps.length);
  useEffect(() => {
    if (untouched && matchMedia("(pointer: fine)").matches) field.current?.focus({ preventScroll: true });
  }, [untouched]);
  return (
    <div className="kv-btn-setup" role="dialog" aria-label="Set up the button">
      <div className="kv-btn-name">
        <button
          type="button"
          title="Change icon"
          aria-label="Change icon"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onIcon({ top: r.bottom + 6, left: r.left });
          }}
        >
          <PageIcon icon={icon} size={18} fallback={<Smile size={18} strokeWidth={1.6} />} />
        </button>
        <input
          ref={field}
          value={name}
          maxLength={200}
          placeholder="New button"
          aria-label="Button name"
          onChange={(e) => {
            setName(e.target.value);
            set({ label: e.target.value.trim() });
          }}
        />
      </div>
      <div className="kv-btn-part">When</div>
      <div className="kv-btn-when">
        <MousePointerClick size={16} strokeWidth={1.7} /> <span>Button</span> is clicked
      </div>
      <div className="kv-btn-line" aria-hidden />
      <div className="kv-btn-part">
        Do {steps.length >= MAX_STEPS && <span className="dim">{MAX_STEPS} actions at most</span>}
      </div>
      <StepsEditor steps={steps} onChange={(next) => set({ actions: writeSteps(next) })} pageId={host.pageId} theme={host.theme} />
      <button type="button" className="btn btn-primary kv-btn-done" onClick={onDone}>
        Done
      </button>
    </div>
  );
}

const spec = createReactBlockSpec(
  {
    type: "button",
    propSchema: {
      label: { default: "" },
      icon: { default: "" },
      style: { default: "outline" },
      color: { default: "default" },
      effect: { default: "" },
      /** Its steps, as JSON (shared/actions.ts). */
      actions: { default: "" },
    },
    content: "none",
  },
  {
    render: ({ block, editor }) => <ButtonView id={block.id} props={block.props} editor={editor as unknown as Editor} />,
    toExternalHTML: ({ block }) => <p>{block.props.label || "Button"}</p>,
  },
)();

// Presses in it are its own: the page would take them as a click on the block,
// or as typing.
type Render = NonNullable<typeof spec.implementation.render>;
const render = spec.implementation.render as Render;
export const buttonBlockSpec: typeof spec = {
  ...spec,
  implementation: {
    ...spec.implementation,
    render(this: ThisParameterType<Render>, ...args: Parameters<Render>) {
      const view = render.apply(this, args) as ReturnType<Render> & { stopEvent?: (e: Event) => boolean };
      const stop = view.stopEvent?.bind(view);
      if (stop) view.stopEvent = (e: Event) => (e.target instanceof Element && !!e.target.closest(".kv-button, .kv-button-edit, .kv-btn-setup")) || stop(e);
      return view;
    },
  } as typeof spec.implementation,
};
