import { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, CloudOff, RefreshCw, Sparkles, X } from "lucide-react";
import { useUpdateCheck } from "../appUpdate";
import { RELEASES, releaseClock, releaseDay, type ChangeKind, type Release } from "../changelog";

// ── What's new ───────────────────────────────────────────────────────────────
// Every update's notes on a timeline, newest first and grouped by day, each
// with the time it shipped. The newest day's updates are open; older ones fold
// to their title until clicked. Changes are grouped under New, Improved and Fixed. Opens from the sidebar help menu, the phone's
// account menu, or the "KestraVault was updated" toast; `focus` scrolls to
// (and opens) one update.

const KINDS: ChangeKind[] = ["new", "improved", "fixed"];
const KIND_LABEL: Record<ChangeKind, string> = { new: "New", improved: "Improved", fixed: "Fixed" };

function byDay(releases: Release[]): { day: string; releases: Release[] }[] {
  const days: { day: string; releases: Release[] }[] = [];
  for (const r of releases) {
    const day = releaseDay(r);
    if (days.at(-1)?.day === day) days.at(-1)!.releases.push(r);
    else days.push({ day, releases: [r] });
  }
  return days;
}

/** "3 new · 1 fixed". */
function counts(r: Release): string {
  return KINDS.map((k) => [k, r.changes.filter((c) => c.kind === k).length] as const)
    .filter(([, n]) => n)
    .map(([k, n]) => `${n} ${KIND_LABEL[k].toLowerCase()}`)
    .join(" · ");
}

export function WhatsNewModal(props: { focus?: string; onClose: () => void }) {
  const { onClose, focus } = props;
  const body = useRef<HTMLDivElement>(null);
  const [days] = useState(() => byDay(RELEASES));
  const [open, setOpen] = useState(() => new Set([...days[0]!.releases.map((r) => r.id), ...(focus ? [focus] : [])]));
  const toggle = (id: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {
    if (focus && focus !== RELEASES[0]?.id)
      body.current?.querySelector(`[data-release="${focus}"]`)?.scrollIntoView({ block: "start" });
  }, [focus]);

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal whats-new"
        role="dialog"
        aria-label="What's new"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="wn-head">
          <Sparkles size={18} strokeWidth={1.8} />
          <span className="wn-title">What's new</span>
          <CheckForUpdates className="wn-check" />
          <button className="icon-btn" title="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="wn-body" ref={body}>
          {days.map(({ day, releases }) => (
            <section key={day} className="wn-day">
              <h3 className="wn-day-label">{day}</h3>
              {releases.map((r) => {
                const isOpen = open.has(r.id);
                return (
                  <article
                    key={r.id}
                    className={`wn-update${isOpen ? " is-open" : ""}${r.id === RELEASES[0]!.id ? " is-latest" : ""}`}
                    data-release={r.id}
                  >
                    <span className="wn-node" aria-hidden />
                    <button className="wn-update-head" aria-expanded={isOpen} onClick={() => toggle(r.id)}>
                      <span className="wn-meta">
                        <time dateTime={r.id}>{releaseClock(r)}</time>
                        {r.id === RELEASES[0]!.id && <span className="wn-latest">Latest</span>}
                      </span>
                      <span className="wn-update-title">
                        {r.title}
                        <ChevronRight size={15} className="wn-chevron" />
                      </span>
                      {!isOpen && <span className="wn-counts">{counts(r)}</span>}
                    </button>
                    {isOpen && (
                      <div className="wn-changes">
                        {KINDS.map((k) => {
                          const changes = r.changes.filter((c) => c.kind === k);
                          if (!changes.length) return null;
                          return (
                            <div key={k} className="wn-group">
                              <span className={`wn-group-label is-${k}`}>{KIND_LABEL[k]}</span>
                              <ul>
                                {changes.map((c, j) => (
                                  <li key={j}>
                                    <span className="wn-change-text">{c.text}</span>
                                    {c.detail && <span className="wn-change-detail">{c.detail}</span>}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </article>
                );
              })}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

/** "KestraVault was updated · See what's new", the first time the app opens after a release. */
export function UpdatedToast(props: { onOpen: () => void; onDismiss: () => void }) {
  return (
    <div className="toast wn-toast" role="status">
      <Sparkles size={15} strokeWidth={1.8} className="wn-toast-icon" />
      <button className="wn-toast-text" onClick={props.onOpen}>
        KestraVault was updated
      </button>
      <button className="toast-action" onClick={props.onOpen}>
        See what's new
      </button>
      <button className="toast-close" title="Dismiss" onClick={props.onDismiss}>
        <X size={14} />
      </button>
    </div>
  );
}

/** "A new version of KestraVault is ready · Restart", while a newer build is live on the server. */
export function UpdateReadyToast(props: { onRestart: () => void; onDismiss: () => void }) {
  return (
    <div className="toast wn-toast" role="status">
      <RefreshCw size={14} strokeWidth={2} className="wn-toast-icon" />
      <button className="wn-toast-text" onClick={props.onRestart}>
        A new version is ready
      </button>
      <button className="toast-action is-primary" onClick={props.onRestart}>
        Restart
      </button>
      <button className="toast-close" title="Later" onClick={props.onDismiss}>
        <X size={14} />
      </button>
    </div>
  );
}

const CHECK_LABEL = {
  idle: "Check for updates",
  checking: "Checking…",
  current: "You're up to date",
  ready: "Restart to update",
  offline: "Couldn't reach the server",
  dev: "No updates in development",
} as const;

/** "Check for updates" → "Checking…" → "You're up to date", or "Restart to update" when a newer build is live. */
export function CheckForUpdates(props: { className: string }) {
  const { state, check } = useUpdateCheck();
  const Icon = state === "current" ? Check : state === "offline" ? CloudOff : RefreshCw;
  return (
    <button
      className={`${props.className} is-${state}`}
      onClick={check}
      disabled={state === "checking"}
      aria-live="polite"
    >
      <Icon size={14} strokeWidth={2} className={state === "checking" ? "wn-spin" : undefined} />
      {CHECK_LABEL[state]}
    </button>
  );
}
