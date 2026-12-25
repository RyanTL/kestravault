import { describe, expect, it, vi } from "vitest";
import type { Skill } from "./api";
import { slashAt } from "./components/SkillPicker";
import { writeZip } from "./importer/zip";
import { matchSkills, readSkillFile, skillsFor } from "./skills";

const enc = (s: string) => new TextEncoder().encode(s);
const skill = (title: string, over: Partial<Skill> = {}): Skill => ({
  id: title,
  title,
  slug: title.toLowerCase().replace(/ /g, "-"),
  icon: null,
  description: null,
  private: false,
  createdBy: null,
  updatedAt: 0,
  databaseId: null,
  hidden: null,
  uses: 0,
  enabled: true,
  auto: true,
  connected: true,
  inPage: true,
  inChat: true,
  ...over,
});

vi.stubGlobal("isSecureContext", true);

describe("a skill's file", () => {
  it("is a SKILL.md on its own", async () => {
    expect(await readSkillFile("weekly-update.md", enc("Look, then write."))).toEqual([
      { title: "Weekly update", description: "", markdown: "Look, then write.", files: [] },
    ]);
  });

  it("is a zip of its folder, its files linked where the text names them", async () => {
    const zip = writeZip(
      new Map([
        ["brand/SKILL.md", enc("---\nname: brand\ndescription: On-brand text\n---\nUse [the words](./refs/words.md) and ![logo](assets/my%20logo.png).")],
        ["brand/refs/words.md", enc("hello")],
        ["brand/assets/my logo.png", enc("png")],
        ["brand/scripts/run.py", enc("print()")],
        ["brand/.DS_Store", enc("x")],
        ["README.md", enc("not a skill's")],
      ]),
    );
    const [s, ...rest] = await readSkillFile("brand.zip", zip);
    expect(rest).toEqual([]);
    expect(s).toMatchObject({ title: "Brand", description: "On-brand text" });
    const id = (name: string) => s!.files.find((f) => f.name === name)!.id;
    expect(s!.files.map((f) => f.name)).toEqual(["words.md", "my logo.png", "run.py"]);
    expect(s!.markdown).toBe(
      `Use [the words](/api/files/${id("words.md")}) and ![logo](/api/files/${id("my logo.png")}).\n\n## Files\n\n- [scripts/run.py](/api/files/${id("run.py")})`,
    );
  });

  it("can be a zip of several, each with its own files", async () => {
    const zip = writeZip(new Map([["SKILL.md", enc("Top")], ["a.txt", enc("a")], ["two/SKILL.md", enc("Second")], ["two/b.txt", enc("b")]]));
    const got = await readSkillFile("both.zip", zip);
    expect(got.map((s) => [s.title, s.files.map((f) => f.name)])).toEqual([["Both", ["a.txt"]], ["Two", ["b.txt"]]]);
    await expect(readSkillFile("none.zip", writeZip(new Map([["x.md", enc("x")]])))).rejects.toThrow("no SKILL.md");
  });
});

describe("picking a skill", () => {
  it("offers the ones that are on, most used first, and finds them by name", () => {
    const list = [skill("Weekly update"), skill("Brand", { uses: 3 }), skill("Off", { enabled: false }), skill("Locked", { hidden: "locked" }), skill("Pages only", { inChat: false })];
    expect(skillsFor("inChat", list).map((s) => s.title)).toEqual(["Brand", "Weekly update"]);
    expect(skillsFor("inPage", list)).toHaveLength(3);
    expect(matchSkills(list, "weekly-u").map((s) => s.title)).toEqual(["Weekly update"]);
    expect(matchSkills([skill("My brand"), skill("Brand")], "bra").map((s) => s.title)).toEqual(["Brand", "My brand"]);
  });

  it("opens on a / that starts a word", () => {
    expect(slashAt("/", 1)).toEqual({ from: 0, query: "" });
    expect(slashAt("run /we now", 7)).toEqual({ from: 4, query: "we" });
    expect(slashAt("and/or", 6)).toBeNull();
    expect(slashAt("/weekly now", 11)).toBeNull();
  });
});
