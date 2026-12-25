// SKILL.md, the file Claude Code, Codex, Cursor and others load a skill from:
// YAML front matter with a name and a description, then the instructions.
// Written by the server's download and read by the app's upload.

/** A skill's folder and command name: "Weekly update" → "weekly-update". */
export function skillSlug(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return slug || "skill";
}

export function writeSkillMd(skill: { title: string; description: string | null; body: string }): string {
  const description = (skill.description ?? "").replace(/\s+/g, " ").trim();
  return `---\nname: ${skillSlug(skill.title)}\ndescription: ${JSON.stringify(description || skill.title)}\n---\n\n# ${skill.title}\n\n${skill.body.trim()}\n`;
}

/** One front matter value: quoted, folded over several lines (`>` or `|`), or as it is. */
function value(lines: string[], at: number, first: string): string {
  const raw = first.trim();
  if (/^[>|][+-]?$/.test(raw) || raw === "") {
    const more: string[] = [];
    for (let i = at + 1; i < lines.length && /^(\s+\S|\s*$)/.test(lines[i]!); i++) more.push(lines[i]!.trim());
    return more.join(raw.startsWith("|") ? "\n" : " ").trim();
  }
  if (raw.startsWith('"')) {
    try {
      return String(JSON.parse(raw));
    } catch {
      return raw.replace(/^"|"$/g, "");
    }
  }
  if (raw.startsWith("'")) return raw.replace(/^'|'$/g, "").replace(/''/g, "'");
  return raw;
}

/** Read a SKILL.md (or any Markdown): its title, its description and what's left, the instructions. */
export function readSkillMd(text: string, fallback = "New skill"): { title: string; description: string; body: string } {
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const front = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(source);
  const fields: Record<string, string> = {};
  if (front) {
    const lines = front[1]!.split("\n");
    lines.forEach((line, i) => {
      const m = /^([A-Za-z][\w-]*):(.*)$/.exec(line);
      if (m) fields[m[1]!.toLowerCase()] = value(lines, i, m[2]!);
    });
  }
  let body = source.slice(front?.[0].length ?? 0).trim();
  const heading = /^#[ \t]+(.+?)[ \t]*#*(?:\n+|$)/.exec(body);
  if (heading) body = body.slice(heading[0].length).trim();
  const words = (fields.name || fallback).replace(/[-_]+/g, " ").trim();
  const title = heading?.[1]?.trim() || (words ? words[0]!.toUpperCase() + words.slice(1) : "New skill");
  return { title: title.slice(0, 500), description: (fields.description ?? "").slice(0, 2000), body };
}
