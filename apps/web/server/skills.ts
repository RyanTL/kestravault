import { randomUUID } from "node:crypto";
import { db } from "./db.ts";
import { fileIdFrom } from "./files.ts";
import { aiLockedIds, canAccess, docName, getPage, listVisible, loadDoc, pageText, pendingImport, type PageRow } from "./pages.ts";
import { skillSlug, writeSkillMd } from "../shared/skill.ts";

// ── Skills ───────────────────────────────────────────────────────────────────
// skills: a page of instructions an AI follows when it's asked to, or
// when a request fits its description. Any page can be one (pages.is_skill);
// on a database it makes every row one. Who can read or change a skill is the
// page's own access; whether it's in use is each person's own choice
// (skill_prefs), so nobody's AI follows instructions someone else wrote until
// they turned that skill on. A page locked from AI or archived can't be used.

export interface SkillSettings {
  /** In use for this person at all. On by default for skills they made. */
  enabled: boolean;
  /** The AI may pick it by itself when a request fits its description. */
  auto: boolean;
  /** Agents connected over MCP see it. */
  connected: boolean;
  /** Offered in a page: Edit with AI, the block menu and the "/" menu. */
  inPage: boolean;
  /** Offered in the chat's "/" menu. */
  inChat: boolean;
}

export interface SkillDto extends SkillSettings {
  id: string;
  title: string;
  /** What to type after "/": the title as one word. */
  slug: string;
  icon: string | null;
  description: string | null;
  private: boolean;
  createdBy: string | null;
  updatedAt: number;
  /** The database it's a row of, when that is what makes it a skill. */
  databaseId: string | null;
  /** Why the AI can't use it now. */
  hidden: "locked" | null;
  /** How often this person used it in the last 28 days. */
  uses: number;
}

interface PrefRow {
  page_id: string;
  enabled: number | null;
  auto: number | null;
  connected: number | null;
  in_page: number | null;
  in_chat: number | null;
}

const USES_DAYS = 28;
const COLUMN: Record<keyof SkillSettings, string> = {
  enabled: "enabled",
  auto: "auto",
  connected: "connected",
  inPage: "in_page",
  inChat: "in_chat",
};

/** Is this page itself a skill, or a row of a skills database? */
export function isSkill(page: PageRow): boolean {
  if (page.is_database) return false;
  if (page.is_skill) return true;
  const parent = page.parent_id ? getPage(page.parent_id) : undefined;
  return !!parent?.is_database && !!parent.is_skill;
}

function toSkill(page: PageRow, userId: string, pref: PrefRow | undefined, uses: number, locked: Set<string>): SkillDto {
  const on = (v: number | null | undefined, otherwise: boolean) => (v === null || v === undefined ? otherwise : v === 1);
  return {
    id: page.id,
    title: page.title || "Untitled",
    slug: skillSlug(page.title || "Untitled"),
    icon: page.icon,
    description: page.description,
    private: page.private_owner !== null,
    createdBy: page.created_by,
    updatedAt: page.updated_at,
    databaseId: page.is_skill ? null : page.parent_id,
    hidden: locked.has(page.id) ? "locked" : null,
    uses,
    enabled: on(pref?.enabled, page.created_by === userId),
    auto: on(pref?.auto, true),
    connected: on(pref?.connected, true),
    inPage: on(pref?.in_page, true),
    inChat: on(pref?.in_chat, true),
  };
}

/** Every skill this person can open, in use or not, by name. */
export function listSkills(userId: string): SkillDto[] {
  const pages = listVisible(userId);
  const databases = new Set(pages.filter((p) => p.is_database && p.is_skill).map((p) => p.id));
  const skills = pages.filter((p) => !p.is_database && (p.is_skill || (p.parent_id !== null && databases.has(p.parent_id))));
  if (!skills.length) return [];
  const prefs = new Map(
    (db.prepare("SELECT * FROM skill_prefs WHERE user_id = ?").all(userId) as unknown as PrefRow[]).map((r) => [r.page_id, r]),
  );
  const uses = new Map(
    (
      db
        .prepare("SELECT page_id, COUNT(*) AS n FROM skill_uses WHERE user_id = ? AND used_at > ? GROUP BY page_id")
        .all(userId, Date.now() - USES_DAYS * 86_400_000) as { page_id: string; n: number }[]
    ).map((r) => [r.page_id, r.n]),
  );
  const locked = aiLockedIds();
  return skills
    .map((p) => toSkill(p, userId, prefs.get(p.id), uses.get(p.id) ?? 0, locked))
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** One skill as this person has it set up, or undefined when it isn't one they can open. */
export const getSkill = (userId: string, id: string): SkillDto | undefined => listSkills(userId).find((s) => s.id === id);

export function setSkill(userId: string, id: string, patch: Partial<Record<keyof SkillSettings, unknown>>): SkillDto {
  if (!getSkill(userId, id)) throw new Error("skill not found");
  for (const [key, column] of Object.entries(COLUMN)) {
    const v = patch[key as keyof SkillSettings];
    if (v === undefined) continue;
    if (typeof v !== "boolean") throw new Error(`${key} must be true or false`);
    db.prepare(
      `INSERT INTO skill_prefs (user_id, page_id, ${column}) VALUES (?, ?, ?)
       ON CONFLICT(user_id, page_id) DO UPDATE SET ${column} = excluded.${column}`,
    ).run(userId, id, v ? 1 : 0);
  }
  return getSkill(userId, id)!;
}

/** Skills the AI may use for this person: turned on, and not locked from AI. */
export const usableSkills = (userId: string): SkillDto[] => listSkills(userId).filter((s) => s.enabled && !s.hidden);

export function noteUse(userId: string, id: string, via: string | null): void {
  db.prepare("INSERT INTO skill_uses (id, page_id, user_id, used_at, via) VALUES (?, ?, ?, ?, ?)").run(randomUUID(), id, userId, Date.now(), via);
  db.prepare("DELETE FROM skill_uses WHERE used_at < ?").run(Date.now() - 2 * USES_DAYS * 86_400_000);
}

// ── Its content ──────────────────────────────────────────────────────────────

export interface SkillFile {
  id: string;
  name: string;
  mime: string;
  size: number;
}

/** The files in the page now (one taken out of it stays stored, for undo, but isn't part of the skill). */
export function skillFiles(page: PageRow): SkillFile[] {
  const files = db.prepare("SELECT id, name, mime, size FROM files WHERE page_id = ? ORDER BY created_at, rowid").all(page.id) as unknown as SkillFile[];
  if (!files.length) return [];
  const doc = loadDoc(docName(page.id));
  const body = `${doc ? Buffer.from(doc).toString("latin1") : ""}${pendingImport(page.id) ?? ""}`;
  return files.filter((f) => body.includes(f.id) && (!page.cover || fileIdFrom(page.cover) !== f.id));
}

/** The instructions: the page's body, without a row's property values. */
const instructions = (page: PageRow, userId: string, aiLocked?: Set<string>) => pageText(page.id, { aiLocked, userId, body: true }).trim();

const TEXT_FILE = /^text\/|json|xml|yaml|javascript|typescript/;
const TEXT_NAME = /\.(md|markdown|txt|csv|tsv|json|ya?ml|toml|xml|html?|css|js|mjs|ts|tsx|jsx|py|rb|sh|sql|tex)$/i;
const MAX_TEXT_FILE = 60_000;
const MAX_TEXT_FILES = 200_000;
const attr = (s: string) => s.replace(/[\r\n]+/g, " ").replace(/"/g, "'");

/** A skill as the model reads it: its instructions, its text files whole, and the names of the others. */
export function skillBlock(page: PageRow, userId: string, locked: Set<string>): string {
  const files = skillFiles(page);
  const parts = [instructions(page, userId, locked) || "(This skill has no instructions yet. Tell the user to write them in its page.)"];
  let room = MAX_TEXT_FILES;
  const others: string[] = [];
  for (const f of files) {
    if ((TEXT_FILE.test(f.mime) || TEXT_NAME.test(f.name)) && f.size <= Math.min(room, MAX_TEXT_FILE)) {
      const { data } = db.prepare("SELECT data FROM files WHERE id = ?").get(f.id) as { data: Uint8Array };
      parts.push(`<file name="${attr(f.name)}">\n${new TextDecoder().decode(data)}\n</file>`);
      room -= f.size;
    } else others.push(`${f.name} (${f.mime}, file id ${f.id})`);
  }
  if (others.length) parts.push(`Other files in this skill (view_image shows the pictures): ${others.join("; ")}`);
  return `<skill name="${attr(page.title || "Untitled")}" page="${page.id}">\n${parts.join("\n\n")}\n</skill>`;
}

/**
 * The skill's text for a request, or undefined when this person's AI can't read
 * it (any more): not theirs to open, no longer a skill, archived or locked.
 */
export function skillFor(userId: string, id: string, locked = aiLockedIds()): { page: PageRow; block: string } | undefined {
  const page = getPage(id);
  if (!canAccess(page, userId) || page.deleted_at !== null || page.archived_at !== null || locked.has(page.id) || !isSkill(page)) return undefined;
  return { page, block: skillBlock(page, userId, locked) };
}

/** By id, by "/name", or by title: one that's in use. */
export function findSkill(userId: string, key: string): SkillDto | undefined {
  const skills = usableSkills(userId);
  const name = key.trim().replace(/^\//, "");
  return (
    skills.find((s) => s.id === name) ??
    skills.find((s) => s.title.toLowerCase() === name.toLowerCase()) ??
    skills.find((s) => s.slug === skillSlug(name))
  );
}

const MAX_LISTED = 60;

/** For the system prompt: the skills the AI may pick by itself. */
export function skillsGuide(userId: string): string {
  const skills = usableSkills(userId).filter((s) => s.auto && s.description);
  if (!skills.length) return "";
  const line = (s: SkillDto) => `- ${attr(s.title)} (id ${s.id}): ${attr(s.description!).slice(0, 400)}`;
  return `The user has these skills, pages of instructions for work they do often. When a request fits one, call get_skill with its id first and follow what it says. Don't when none fits, and don't use the same one twice for one request.
<skills>
${skills.slice(0, MAX_LISTED).map(line).join("\n")}
</skills>`;
}

/** What the app's download needs: SKILL.md, and the files that go beside it. */
export function skillDownload(userId: string, id: string, origin: string): { name: string; markdown: string; files: { id: string; path: string }[] } {
  const page = getPage(id);
  if (!canAccess(page, userId) || !isSkill(page)) throw new Error("skill not found");
  const taken = new Set<string>();
  const files = skillFiles(page).map((f) => {
    const clean = f.name.replace(/[\\/:*?"<>|\s]+/g, "-") || "file";
    let name = clean;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = clean.replace(/(\.[^.]*)?$/, `-${n}$1`);
    taken.add(name.toLowerCase());
    return { id: f.id, path: `files/${name}` };
  });
  let body = instructions(page, userId)
    .replace(/@(\[[^\]]*\]\(\/p\/)/g, "$1")
    .replace(/@\[([^\]]*)\]\((?:user|date):[^)]*\)/g, "$1");
  const unnamed = files.filter((f) => !body.includes(f.id));
  for (const f of files) body = body.replaceAll(`/api/files/${f.id}`, f.path);
  body = body.replace(/\]\(\/p\//g, `](${origin}/p/`);
  if (unnamed.length) body += `\n\n## Files\n\n${unnamed.map((f) => `- [${f.path.slice(6)}](${f.path})`).join("\n")}`;
  const title = page.title || "Untitled";
  return { name: skillSlug(title), markdown: writeSkillMd({ title, description: page.description, body }), files };
}
