import { useEffect, useSyncExternalStore } from "react";
import { api, uuid, type Skill, type SkillSettings } from "./api";
import { askAi } from "./aiSelection";
import { readZip, writeZip, type ZipFiles } from "./importer/zip";
import type { Workspace } from "./store";
import { readSkillMd } from "../shared/skill.ts";

// ── Skills ───────────────────────────────────────────────────────────────────
// Pages of instructions Kestra AI and connected agents follow (server/skills.ts).
// One list for the whole app: the Skills screen, the panel on a skill's page,
// the chat's "/" menu, the AI card, the block menu and the editor's "/" menu.

export const SKILLS_PATH = "/skills";
/** The tab strip stores page ids; the Skills screen gets this one. */
export const SKILLS_TAB = "skills";

let skills: Skill[] | null = null;
/** The skill the chat's next message runs. */
let forChat: Skill | null = null;
const listeners = new Set<() => void>();
const changed = () => {
  for (const fn of [...listeners]) fn();
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

export async function loadSkills(): Promise<void> {
  const got = await api.get<{ skills: Skill[] }>("/api/skills").catch(() => null); // offline: the ones we had
  if (!got) return;
  skills = got.skills;
  if (forChat) forChat = skills.find((s) => s.id === forChat!.id && !s.hidden) ?? null;
  changed();
}

/** Keeps the list current: refetched a moment after any page changes. */
export function useSkillsSync(ws: Workspace): void {
  useEffect(() => {
    const t = setTimeout(() => void loadSkills(), skills ? 400 : 0);
    return () => clearTimeout(t);
  }, [ws.pages]);
}

export const useSkills = () => useSyncExternalStore(subscribe, () => skills);

/** Skills this person can run in one place, the ones they use most first. */
export const skillsFor = (where: "inPage" | "inChat", list = skills): Skill[] =>
  (list ?? []).filter((s) => s.enabled && !s.hidden && s[where]).sort((a, b) => b.uses - a.uses || a.title.localeCompare(b.title));

/** The ones whose name has what was typed, those starting with it first. */
export function matchSkills(list: Skill[], query: string): Skill[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  const rank = (s: Skill) => (s.title.toLowerCase().startsWith(q) || s.slug.startsWith(q) ? 0 : 1);
  return list.filter((s) => s.title.toLowerCase().includes(q) || s.slug.includes(q)).sort((a, b) => rank(a) - rank(b));
}

export async function setSkill(id: string, patch: Partial<SkillSettings>): Promise<void> {
  skills = skills?.map((s) => (s.id === id ? { ...s, ...patch } : s)) ?? null;
  changed();
  try {
    await api.patch(`/api/skills/${id}`, patch);
  } catch (err) {
    alert(`Couldn't change this skill: ${(err as Error).message}`);
    await loadSkills();
  }
}

// ── In the chat ──

export const useChatSkill = () => useSyncExternalStore(subscribe, () => forChat);
export function setChatSkill(skill: Skill | null): void {
  if (skill === forChat) return;
  forChat = skill;
  changed();
}
/** A skill's Run button: the chat opens with it ready to send. */
export function runInChat(skill: Skill): void {
  setChatSkill(skill);
  askAi();
}

// ── New, from a file and to a file ──

/** An empty skill, private until it's moved. Returns its page's id. */
export async function newSkill(ws: Workspace): Promise<string> {
  const page = await ws.createPage({ private: true });
  await ws.updatePage(page.id, { skill: true });
  await loadSkills();
  return page.id;
}

/** Save a skill as other tools read it: a .zip with a folder that has SKILL.md and its files. */
export async function downloadSkill(id: string): Promise<void> {
  const got = await api.get<{ name: string; markdown: string; files: { id: string; path: string }[] }>(`/api/skills/${id}/download`);
  const zip: ZipFiles = new Map([[`${got.name}/SKILL.md`, new TextEncoder().encode(got.markdown)]]);
  for (const f of got.files) {
    const res = await fetch(`/api/files/${f.id}`);
    if (!res.ok) throw new Error(`${f.path} couldn't be read.`);
    zip.set(`${got.name}/${f.path}`, new Uint8Array(await res.arrayBuffer()));
  }
  const url = URL.createObjectURL(new Blob([writeZip(zip)], { type: "application/zip" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${got.name}.zip`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export interface SkillDraft {
  title: string;
  description: string;
  markdown: string;
  files: { id: string; name: string; data: Uint8Array }[];
}

const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The skills in an uploaded .md, or in a .zip or .skill with a SKILL.md in each skill's folder. */
export async function readSkillFile(name: string, bytes: Uint8Array): Promise<SkillDraft[]> {
  const text = (b: Uint8Array) => new TextDecoder().decode(b);
  if (!/\.(zip|skill)$/i.test(name)) {
    const s = readSkillMd(text(bytes), base(name).replace(/\.[^.]+$/, ""));
    return [{ title: s.title, description: s.description, markdown: s.body, files: [] }];
  }
  const zip = await readZip(bytes);
  const mains = [...zip.keys()].filter((p) => base(p).toLowerCase() === "skill.md");
  if (!mains.length) throw new Error("There's no SKILL.md in this file.");
  return mains.map((main) => {
    const dir = main.slice(0, main.length - base(main).length);
    const s = readSkillMd(text(zip.get(main)!), base(dir.slice(0, -1)) || base(name).replace(/\.[^.]+$/, ""));
    let markdown = s.body;
    const unlinked: string[] = [];
    const files = [...zip.entries()]
      // Its own folder, without another skill's inside it.
      .filter(([p]) => p !== main && p.startsWith(dir) && !base(p).startsWith(".") && !mains.some((m) => m !== main && m.startsWith(dir) && p.startsWith(m.slice(0, m.length - base(m).length))))
      .map(([p, data]) => {
        const id = uuid();
        const path = p.slice(dir.length);
        const url = `/api/files/${id}`;
        // `[text](path)` and `![alt](./path)`, with the path as it is or URL-encoded.
        const link = new RegExp(`\\]\\(<?(?:\\./)?(?:${escaped(path)}|${escaped(encodeURI(path))})>?\\)`, "g");
        const next = markdown.replace(link, `](${url})`);
        if (next === markdown) unlinked.push(`- [${path}](${url})`);
        markdown = next;
        return { id, name: base(path), data };
      });
    if (unlinked.length) markdown = `${markdown.trim()}\n\n## Files\n\n${unlinked.join("\n")}`;
    return { title: s.title, description: s.description, markdown, files };
  });
}

/** Make a skill of each one in the file. Returns the pages' ids. */
export async function uploadSkill(ws: Workspace, file: File): Promise<string[]> {
  const drafts = await readSkillFile(file.name, new Uint8Array(await file.arrayBuffer()));
  const made: string[] = [];
  for (const d of drafts) {
    const page = await ws.createPage({ private: true, title: d.title, markdown: d.markdown });
    made.push(page.id);
    // Not uploadFile: the page's text already names each file by its id.
    for (const f of d.files) {
      const res = await fetch(`/api/files/${f.id}?page=${page.id}&name=${encodeURIComponent(f.name)}`, {
        method: "PUT",
        headers: { "Content-Type": mimeOf(f.name) },
        body: f.data as Uint8Array<ArrayBuffer>,
      });
      if (!res.ok) throw new Error(`${f.name} couldn't be uploaded.`);
    }
    await ws.updatePage(page.id, { skill: true, description: d.description || null });
  }
  await loadSkills();
  return made;
}

const MIMES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  pdf: "application/pdf", json: "application/json", md: "text/markdown", csv: "text/csv", html: "text/html", txt: "text/plain",
};
const mimeOf = (name: string) => MIMES[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";
