import { useEffect, useRef, useState } from "react";
import { AlignLeft, MoreHorizontal, Play, Power, ScrollText } from "lucide-react";
import type { Page, Skill } from "../api";
import { runInChat, setSkill } from "../skills";
import type { Workspace } from "../store";
import { SkillMenu } from "./SkillMenu";

/** Under a skill page's title: when to use it, whether you do, and Run. */
export function SkillPanel({ page, skill, ws }: { page: Page; skill: Skill; ws: Workspace }) {
  const [menu, setMenu] = useState<DOMRect | null>(null);
  return (
    <div className="skill-panel">
      <div className="skill-panel-head">
        <ScrollText size={15} strokeWidth={1.7} />
        <span>AI skill</span>
        {skill.hidden && <span className="skill-panel-note">Locked from AI, so it can't be used</span>}
        <span className="grow" />
        <button
          className="btn skill-run"
          disabled={!skill.enabled || !!skill.hidden}
          title={skill.enabled ? "Open the chat with this skill" : "Turn it on to run it"}
          onClick={() => runInChat(skill)}
        >
          <Play size={13} /> Run
        </button>
        <button className="icon-btn" title="Skill settings" onClick={(e) => setMenu(e.currentTarget.getBoundingClientRect())}>
          <MoreHorizontal size={16} />
        </button>
      </div>
      <div className="skill-panel-row">
        <span className="skill-panel-name">
          <AlignLeft size={14} /> Description
        </span>
        <Description page={page} ws={ws} />
      </div>
      <div className="skill-panel-row">
        <span className="skill-panel-name">
          <Power size={14} /> Enabled
        </span>
        <button
          className="skill-panel-switch"
          role="switch"
          aria-checked={skill.enabled}
          aria-label="Enabled"
          onClick={() => void setSkill(skill.id, { enabled: !skill.enabled })}
        >
          <span className={`kv-switch${skill.enabled ? " is-on" : ""}`} aria-hidden />
          <span>{skill.enabled ? "For you" : "Off for you"}</span>
        </button>
      </div>
      {menu && <SkillMenu skill={skill} ws={ws} anchor={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

function Description({ page, ws }: { page: Page; ws: Workspace }) {
  const saved = page.description ?? "";
  const [value, setValue] = useState(saved);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setValue(saved), [saved]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // As tall as its text, also when the page gets narrower.
    const fit = () => {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    let width = el.offsetWidth;
    const watch = new ResizeObserver(() => {
      if (el.offsetWidth === width) return;
      width = el.offsetWidth;
      fit();
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [value]);
  return (
    <textarea
      ref={ref}
      className="skill-panel-desc"
      rows={1}
      value={value}
      placeholder="What it does and when to use it, so AI knows when to pick it"
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => value.trim() !== saved && void ws.updatePage(page.id, { description: value.trim() || null })}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
    />
  );
}
