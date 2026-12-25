import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, FileText, Play, ScrollText, X } from "lucide-react";
import type { Skill, SkillSettings } from "../api";
import { downloadSkill, runInChat, setSkill } from "../skills";
import type { Workspace } from "../store";
import { PageIcon } from "./PageIcon";

/** A skill's ••• menu, on its page and on the Skills screen: where and how you use it, and what to do with it. */
export function SkillMenu(props: {
  skill: Skill;
  ws: Workspace;
  anchor: DOMRect;
  onClose: () => void;
  /** Shown on the Skills screen. */
  onOpen?: () => void;
}) {
  const { skill, ws, anchor, onClose } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>();
  useLayoutEffect(() => {
    const el = ref.current!;
    setPos({
      left: Math.max(8, Math.min(anchor.right - el.offsetWidth, innerWidth - el.offsetWidth - 8)),
      top: Math.max(8, Math.min(anchor.bottom + 4, innerHeight - el.offsetHeight - 8)),
    });
  }, [anchor]);
  useEffect(() => {
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("mousedown", onDown, true);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("mousedown", onDown, true);
      removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const toggle = (key: keyof SkillSettings, label: string, hint: string, off?: boolean) => (
    <button
      className="menu-item db-config-switch"
      role="switch"
      aria-checked={skill[key] && !off}
      disabled={!skill.enabled || off}
      onClick={() => void setSkill(skill.id, { [key]: !skill[key] })}
    >
      <span>
        {label}
        <small>{hint}</small>
      </span>
      <span className={`kv-switch${skill[key] && !off ? " is-on" : ""}`} aria-hidden />
    </button>
  );
  return createPortal(
    <div ref={ref} className="popover page-menu skill-menu" style={{ ...pos, visibility: pos ? "visible" : "hidden" }}>
      <button className="menu-item" disabled={!skill.enabled || !!skill.hidden} onClick={run(() => runInChat(skill))}>
        <Play size={15} /> Run in chat
      </button>
      {props.onOpen && (
        <button className="menu-item" onClick={run(props.onOpen)}>
          <FileText size={15} /> Open page
        </button>
      )}
      <div className="menu-sep" />
      {toggle(
        "auto",
        "Use automatically",
        skill.description ? "When a request fits its description" : "Needs a description first",
        !skill.description,
      )}
      {toggle("connected", "Use in connected agents", "Claude, ChatGPT and others over MCP")}
      <div className="menu-label">Show skill in</div>
      {toggle("inPage", "Pages", "Edit with AI, the block menu and /")}
      {toggle("inChat", "Chat", "The / menu")}
      <div className="menu-sep" />
      <button
        className="menu-item"
        onClick={run(() => void downloadSkill(skill.id).catch((err: Error) => alert(`Couldn't download this skill: ${err.message}`)))}
      >
        <Download size={15} /> Download
      </button>
      {!skill.databaseId && (
        <button
          className="menu-item"
          title="The page stays; it's no longer offered to AI as a skill."
          onClick={run(() => void ws.updatePage(skill.id, { skill: false }))}
        >
          <X size={15} /> Stop using as skill
        </button>
      )}
    </div>,
    document.querySelector(".app") ?? document.body,
  );
}

/** A skill's icon: its page's, or the one every skill has. */
export const SkillIcon = ({ icon, size }: { icon: string | null; size: number }) => (
  <PageIcon icon={icon} size={size} fallback={<ScrollText size={size} strokeWidth={1.7} />} />
);
