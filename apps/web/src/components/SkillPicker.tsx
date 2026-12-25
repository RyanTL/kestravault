import { useEffect, useRef } from "react";
import { Library, Plus } from "lucide-react";
import type { Skill } from "../api";
import { SkillIcon } from "./SkillMenu";

/** The "/" being typed at the cursor: at the start or after a space, without one in it. */
export function slashAt(text: string, cursor: number): { from: number; query: string } | null {
  const m = /(?:^|\s)\/([^\s/]*)$/.exec(text.slice(0, cursor));
  return m ? { from: cursor - m[1]!.length - 1, query: m[1]! } : null;
}

/** skill list over the chat's message box, open while a "/" is being typed. The box keeps the focus. */
export function SkillPicker(props: {
  skills: Skill[];
  selected: number;
  onPick: (skill: Skill) => void;
  onLibrary: () => void;
  onNew: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Braces: Chrome's scrollIntoView returns a promise, which React would take for a cleanup.
    list.current?.querySelector(".is-selected")?.scrollIntoView({ block: "nearest" });
  }, [props.selected, props.skills]);
  return (
    <div className="skill-picker" onMouseDown={(e) => e.preventDefault()}>
      <div className="skill-picker-head">
        <span className="grow">Skills</span>
        <button className="icon-btn" title="All skills" onClick={props.onLibrary}>
          <Library size={15} />
        </button>
        <button className="icon-btn" title="New skill" onClick={props.onNew}>
          <Plus size={15} />
        </button>
      </div>
      <div className="skill-picker-list" role="listbox" aria-label="Skills" ref={list}>
        {props.skills.map((s, i) => (
          <button
            key={s.id}
            role="option"
            aria-selected={i === props.selected}
            className={`skill-picker-item${i === props.selected ? " is-selected" : ""}`}
            onClick={() => props.onPick(s)}
          >
            <span className="skill-picker-icon">
              <SkillIcon icon={s.icon} size={16} />
            </span>
            <span className="skill-picker-title">{s.title}</span>
            <span className="skill-picker-desc">{s.description}</span>
          </button>
        ))}
        {!props.skills.length && <div className="skill-picker-none">No skills found</div>}
      </div>
    </div>
  );
}
