import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronLeft, FileUp, MoreHorizontal, Plus, ScrollText, Search, X } from "lucide-react";
import type { Skill } from "../api";
import { matchSkills, newSkill, setSkill, uploadSkill, useSkills } from "../skills";
import type { Workspace } from "../store";
import { SkillIcon, SkillMenu } from "./SkillMenu";

// ── Skills ───────────────────────────────────────────────────────────────────
// Library → Skills: the ones you use under Enabled, the rest of the
// workspace's under Discover, and New skill (a page, or an uploaded SKILL.md).

export function SkillsView(props: { ws: Workspace; onNavigate: (path: string) => void; onBack?: () => void }) {
  const { ws } = props;
  const skills = useSkills();
  const [tab, setTab] = useState<"enabled" | "discover">("enabled");
  const [query, setQuery] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [menu, setMenu] = useState<{ skill: Skill; anchor: DOMRect } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    document.title = "Skills · KestraVault";
  }, []);
  useEffect(() => {
    if (!adding) return;
    const onDown = (e: MouseEvent) => !addRef.current?.contains(e.target as Node) && setAdding(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setAdding(false);
    addEventListener("mousedown", onDown, true);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("mousedown", onDown, true);
      removeEventListener("keydown", onKey);
    };
  }, [adding]);

  // One switched off here stays in the list until you leave the tab, so it can be switched back.
  const [kept, setKept] = useState<Set<string>>(new Set());
  const list = useMemo(
    () => matchSkills((skills ?? []).filter((s) => s.enabled === (tab === "enabled") || kept.has(s.id)), query ?? ""),
    [skills, tab, query, kept],
  );
  const others = (skills ?? []).filter((s) => !s.enabled).length;
  const show = (t: typeof tab) => {
    setTab(t);
    setKept(new Set());
  };
  const attempt = async (run: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await run();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const create = () => void attempt(async () => props.onNavigate(`/p/${await newSkill(ws)}`));
  const upload = (f: File) =>
    void attempt(async () => {
      const made = await uploadSkill(ws, f);
      if (made.length === 1) props.onNavigate(`/p/${made[0]}`);
      else show("enabled");
    });
  const maker = (s: Skill) => {
    const who = ws.members.find((m) => m.id === s.createdBy);
    return s.private ? "Private" : who ? `By ${who.name}` : "Workspace";
  };

  return (
    <div
      className="page-shell"
      onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
      onDrop={(e) => {
        const f = e.dataTransfer.files[0];
        if (!f) return;
        e.preventDefault();
        upload(f);
      }}
    >
      <header className="topbar">
        {props.onBack && (
          <button className="icon-btn m-back" title="Back" onClick={props.onBack}>
            <ChevronLeft size={24} strokeWidth={1.8} />
          </button>
        )}
        <nav className="crumbs">
          <span className="crumb-wrap">
            <span className="crumb">
              <span className="crumb-icon">
                <ScrollText size={14} strokeWidth={1.8} />
              </span>
              <span className="crumb-title">Skills</span>
            </span>
          </span>
        </nav>
      </header>
      <div className="page-scroll">
        <article className="page is-wide tasks-page">
          <h1 className="tasks-title">Skills</h1>
          <div className="db-bar tasks-bar">
            <div className="db-tabs" role="tablist">
              <button role="tab" aria-selected={tab === "enabled"} className={`db-tab${tab === "enabled" ? " is-active" : " is-off"}`} onClick={() => show("enabled")}>
                Enabled
              </button>
              <button role="tab" aria-selected={tab === "discover"} className={`db-tab${tab === "discover" ? " is-active" : " is-off"}`} onClick={() => show("discover")}>
                Discover{others > 0 && <span className="skills-count">{others}</span>}
              </button>
            </div>
            <div className="db-tools">
              {query === null ? (
                <button className="icon-btn" title="Search" onClick={() => setQuery("")}>
                  <Search size={15} />
                </button>
              ) : (
                <span className="tasks-search">
                  <Search size={14} />
                  <input autoFocus value={query} placeholder="Type to search…" onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setQuery(null)} />
                  <button className="icon-btn" title="Clear" onClick={() => setQuery(null)}>
                    <X size={13} />
                  </button>
                </span>
              )}
              <span className="anchor tasks-new" ref={addRef}>
                <button className="btn tasks-new-btn" disabled={busy} onClick={create}>
                  New skill
                </button>
                <button className="btn tasks-new-more" title="More ways to add a skill" onClick={() => setAdding(!adding)}>
                  <ChevronDown size={14} />
                </button>
                {adding && (
                  <div className="popover tasks-menu is-right">
                    <button className="menu-item" onClick={() => (setAdding(false), create())}>
                      <Plus size={15} /> Write a new one
                    </button>
                    <button className="menu-item db-config-switch" onClick={() => (setAdding(false), file.current?.click())}>
                      <FileUp size={15} />
                      <span>
                        Upload
                        <small>A SKILL.md, or a .zip of its folder</small>
                      </span>
                    </button>
                  </div>
                )}
              </span>
              <input
                ref={file}
                type="file"
                accept=".md,.markdown,.zip,.skill"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) upload(f);
                }}
              />
            </div>
          </div>
          {error && <div className="chat-error">{error}</div>}
          {skills && (
            <div className="skills-list">
              {list.map((s) => (
                <div key={s.id} className="skill-row">
                  <button className="skill-open" onClick={() => props.onNavigate(`/p/${s.id}`)}>
                    <span className="skill-row-icon">
                      <SkillIcon icon={s.icon} size={18} />
                    </span>
                    <span className="skill-row-text">
                      <span className="skill-row-title">{s.title}</span>
                      <span className="skill-row-desc">{s.hidden ? "Locked from AI" : s.description || "No description yet"}</span>
                    </span>
                  </button>
                  <span className="skill-row-meta">
                    <span>{maker(s)}</span>
                    {s.uses > 0 && <span title="In the last 28 days">Used {s.uses === 1 ? "once" : `${s.uses} times`}</span>}
                  </span>
                  <button
                    className="skill-row-switch"
                    role="switch"
                    aria-checked={s.enabled}
                    aria-label={`Use ${s.title}`}
                    onClick={() => {
                      setKept((k) => new Set(k).add(s.id));
                      void setSkill(s.id, { enabled: !s.enabled });
                    }}
                  >
                    <span className={`kv-switch${s.enabled ? " is-on" : ""}`} aria-hidden />
                  </button>
                  <button className="icon-btn" title={`Settings of ${s.title}`} onClick={(e) => setMenu({ skill: s, anchor: e.currentTarget.getBoundingClientRect() })}>
                    <MoreHorizontal size={16} />
                  </button>
                </div>
              ))}
              {!list.length && (
                <div className="skills-empty">
                  <ScrollText size={28} strokeWidth={1.4} />
                  {query ? (
                    <p>No skills match your search.</p>
                  ) : tab === "enabled" ? (
                    <>
                      <p>
                        <strong>Teach AI how you like things done</strong>
                      </p>
                      <p>
                        A skill is a page of instructions. Run one by typing / in the chat or on a line of a page, or let
                        Kestra AI use it by itself when a request fits.
                      </p>
                      <button className="btn" onClick={create}>
                        <Plus size={14} /> New skill
                      </button>
                    </>
                  ) : (
                    <p>Skills others share with the workspace show up here. You turn on the ones you want.</p>
                  )}
                </div>
              )}
            </div>
          )}
        </article>
      </div>
      {menu && (
        <SkillMenu
          skill={skills?.find((s) => s.id === menu.skill.id) ?? menu.skill}
          ws={ws}
          anchor={menu.anchor}
          onOpen={() => props.onNavigate(`/p/${menu.skill.id}`)}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
