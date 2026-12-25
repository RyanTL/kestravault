import { useEffect } from "react";
import {
  CalendarClock,
  Archive,
  Contrast,
  FileUp,
  LogOut,
  Moon,
  ScrollText,
  Settings,
  Sparkles,
  SquareCheckBig,
  Sun,
  Trash2,
} from "lucide-react";
import type { User } from "../api";
import type { Theme } from "../store";

// ── Account menu ─────────────────────────────────────────────────────────────
// Opens from the workspace name (desktop) or the avatar (phone): who you are,
// a Light / Dark / System switch, then Settings and Log out together. On a phone it also
// holds My Tasks, Skills, Routines, Import, Trash and What's new, which live in the sidebar footer on desktop.

export function ProfileMenu(props: {
  user: User;
  workspaceName: string;
  theme: Theme;
  onTheme: (t: Theme) => void;
  onSettings: (tab?: string) => void;
  onLogout: () => void;
  onClose: () => void;
  /** Phone layout: drops down from the avatar and adds My Tasks / Skills / Routines / Import / Trash. */
  mobile?: boolean;
  onTasks?: () => void;
  onSkills?: () => void;
  onRoutines?: () => void;
  onImport?: () => void;
  onTrash?: () => void;
  onArchive?: () => void;
  onWhatsNew?: () => void;
  whatsNewUnseen?: boolean;
}) {
  const { onClose } = props;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);
  const run = (fn?: () => void) => () => {
    onClose();
    fn?.();
  };
  const themes: { id: Theme; label: string; icon: React.ReactNode }[] = [
    { id: "light", label: "Light", icon: <Sun size={17} strokeWidth={1.8} /> },
    { id: "dark", label: "Dark", icon: <Moon size={17} strokeWidth={1.8} /> },
    { id: "system", label: "Use system setting", icon: <Contrast size={17} strokeWidth={1.8} /> },
  ];

  return (
    <>
      <div className="profile-backdrop" onPointerDown={onClose} />
      <div className={`profile-menu${props.mobile ? " is-mobile" : ""}`} role="menu">
        <div className="profile-head">
          <div className="profile-name">{props.user.name}</div>
          <div className="profile-email">{props.user.email}</div>
          <button className="profile-pill" onClick={run(() => props.onSettings("members"))}>
            Invite members
          </button>
        </div>
        <div className="profile-group profile-theme">
          <span>Theme</span>
          <div className="profile-seg" role="radiogroup" aria-label="Theme">
            {themes.map((t) => (
              <button
                key={t.id}
                role="radio"
                aria-checked={props.theme === t.id}
                title={t.label}
                className={props.theme === t.id ? "is-on" : ""}
                onClick={() => props.onTheme(t.id)}
              >
                {t.icon}
              </button>
            ))}
          </div>
        </div>
        {props.mobile && (
          <div className="profile-group">
            <button className="profile-item" onClick={run(props.onTasks)}>
              <SquareCheckBig size={19} strokeWidth={1.7} /> My Tasks
            </button>
            <button className="profile-item" onClick={run(props.onSkills)}>
              <ScrollText size={19} strokeWidth={1.7} /> Skills
            </button>
            <button className="profile-item" onClick={run(props.onRoutines)}>
              <CalendarClock size={19} strokeWidth={1.7} /> Routines
            </button>
            <button className="profile-item" onClick={run(props.onImport)}>
              <FileUp size={19} strokeWidth={1.7} /> Import
            </button>
            <button className="profile-item" onClick={run(props.onArchive)}>
              <Archive size={19} strokeWidth={1.7} /> Archive
            </button>
            <button className="profile-item" onClick={run(props.onTrash)}>
              <Trash2 size={19} strokeWidth={1.7} /> Trash
            </button>
            <button className="profile-item" onClick={run(props.onWhatsNew)}>
              <Sparkles size={19} strokeWidth={1.7} /> What's new
              {props.whatsNewUnseen && <span className="profile-new">New</span>}
            </button>
          </div>
        )}
        <div className="profile-group">
          <button className="profile-item" onClick={run(() => props.onSettings())}>
            <Settings size={19} strokeWidth={1.7} /> Settings
          </button>
          <button className="profile-item" onClick={run(props.onLogout)}>
            <LogOut size={19} strokeWidth={1.7} /> Log out
          </button>
        </div>
        <div className="profile-foot">{props.workspaceName}</div>
      </div>
    </>
  );
}
