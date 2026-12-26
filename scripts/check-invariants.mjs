#!/usr/bin/env node
/**
 * Deterministic architectural & security invariant checks for KestraVault.
 * Fast (<1s), zero external dependencies, runs in `pnpm check` and CI.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const errors = [];

function check(condition, message) {
  if (!condition) errors.push(message);
}

function read(relPath) {
  const full = join(ROOT, relPath);
  if (!existsSync(full)) {
    errors.push(`Missing required file: ${relPath}`);
    return null;
  }
  return readFileSync(full, "utf8");
}

// 1. Additive SQLite schema guard (apps/web/server/db.ts)
{
  const dbSource = read("apps/web/server/db.ts");
  if (dbSource) {
    // Strip JS line/block comments and SQL -- comments so prose notes don't false-positive.
    const stripped = dbSource
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/^\s*--.*$/gm, "");
    const forbidden = [
      { re: /\bDROP\s+TABLE\b/i, label: "DROP TABLE" },
      { re: /\bDROP\s+COLUMN\b/i, label: "DROP COLUMN" },
      { re: /\bRENAME\s+COLUMN\b/i, label: "RENAME COLUMN" },
      { re: /\bALTER\s+TABLE\s+\S+\s+RENAME\s+TO\b/i, label: "ALTER TABLE ... RENAME TO" },
    ];
    for (const { re, label } of forbidden) {
      check(
        !re.test(stripped),
        `apps/web/server/db.ts contains destructive DDL (${label}). Database changes must be strictly additive for rollback safety.`,
      );
    }
  }
}

// 2. Built-in AI tool sandbox guard (apps/web/server/ai-tools.ts & ai.ts)
{
  const aiTools = read("apps/web/server/ai-tools.ts");
  if (aiTools) {
    const builtinMatch = /export\s+const\s+BUILTIN_TOOLS\s*=\s*\[([\s\S]*?)\];/.exec(aiTools);
    check(Boolean(builtinMatch), "apps/web/server/ai-tools.ts must export BUILTIN_TOOLS.");
    if (builtinMatch) {
      for (const toolName of ["Bash", "Edit", "Write", "Read", "WebFetch", "WebSearch", "Glob", "Grep"]) {
        check(
          builtinMatch[1].includes(`"${toolName}"`),
          `apps/web/server/ai-tools.ts BUILTIN_TOOLS must include "${toolName}" so built-in agent tools stay disabled.`,
        );
      }
    }
    const withheldMatch = /export\s+const\s+WITHHELD_TOOLS[\s\S]*?new\s+Set\(\[([\s\S]*?)\]\)/.exec(aiTools);
    check(Boolean(withheldMatch), "apps/web/server/ai-tools.ts must export WITHHELD_TOOLS.");
    if (withheldMatch) {
      for (const toolName of ["trash_page", "delete_database_property"]) {
        check(
          withheldMatch[1].includes(`"${toolName}"`),
          `apps/web/server/ai-tools.ts WITHHELD_TOOLS must withhold destructive tool "${toolName}" from the built-in chat.`,
        );
      }
    }
  }

  const aiRunner = read("apps/web/server/ai.ts");
  if (aiRunner) {
    check(
      /\btools\s*:\s*\[\s*\]/.test(aiRunner),
      "apps/web/server/ai.ts must pass `tools: []` to the Claude Agent SDK so built-in tools stay disabled.",
    );
    check(
      /\bdisallowedTools\s*:/.test(aiRunner),
      "apps/web/server/ai.ts must pass `disallowedTools` to the Claude Agent SDK.",
    );
  }
}

// 3. MCP tool <-> apps/web/README.md documentation parity guard
{
  const mcpSource = read("apps/web/server/mcp.ts");
  const webReadme = read("apps/web/README.md");
  if (mcpSource && webReadme) {
    const startIdx = mcpSource.indexOf("const TOOLS:");
    const endIdx = mcpSource.indexOf("export const TOOL_DEFS");
    check(
      startIdx !== -1 && endIdx > startIdx,
      "Could not locate `const TOOLS:` ... `export const TOOL_DEFS` block in apps/web/server/mcp.ts.",
    );
    if (startIdx !== -1 && endIdx > startIdx) {
      const toolsBlock = mcpSource.slice(startIdx, endIdx);
      const toolNames = [...toolsBlock.matchAll(/^\s{4}name:\s*"([a-z0-9_]+)"/gm)].map((m) => m[1]);
      check(toolNames.length > 0, "Expected at least one MCP tool in apps/web/server/mcp.ts.");
      const missingDocs = toolNames.filter((name) => !webReadme.includes(`\`${name}\``));
      check(
        missingDocs.length === 0,
        `MCP tools missing from apps/web/README.md: ${missingDocs.join(", ")}. Document every tool in the Tools: list.`,
      );
    }
  }
}

// 4. Electron desktop renderer security guard (when apps/web-desktop exists)
if (existsSync(join(ROOT, "apps/web-desktop/main.js"))) {
  const desktopMain = read("apps/web-desktop/main.js");
  if (desktopMain) {
    check(
      /contextIsolation\s*:\s*true/.test(desktopMain),
      "apps/web-desktop/main.js must enable `contextIsolation: true`.",
    );
    check(
      /sandbox\s*:\s*true/.test(desktopMain),
      "apps/web-desktop/main.js must enable renderer `sandbox: true`.",
    );
    check(
      !/contextIsolation\s*:\s*false/.test(desktopMain),
      "apps/web-desktop/main.js must never set `contextIsolation: false`.",
    );
    check(
      !/nodeIntegration\s*:\s*true/.test(desktopMain),
      "apps/web-desktop/main.js must never set `nodeIntegration: true`.",
    );
  }
}

// 5. Agent discovery, scoped AGENTS.md, and repo-local skills integrity
{
  const requiredFiles = [
    "AGENTS.md",
    "CLAUDE.md",
    "GEMINI.md",
    ".github/copilot-instructions.md",
    ".cursor/rules/kestravault.mdc",
    "docs/ARCHITECTURE.md",
    "llms.txt",
  ];
  for (const rel of requiredFiles) {
    check(existsSync(join(ROOT, rel)), `Missing agent-readiness file: ${rel}`);
  }

  const claudeMd = read("CLAUDE.md");
  if (claudeMd) {
    check(claudeMd.includes("AGENTS.md"), "CLAUDE.md must reference AGENTS.md.");
  }
  const geminiMd = read("GEMINI.md");
  if (geminiMd) {
    check(geminiMd.includes("AGENTS.md"), "GEMINI.md must reference AGENTS.md.");
  }

  // Every app under apps/ with a README.md should have a scoped AGENTS.md.
  const appsDir = join(ROOT, "apps");
  if (existsSync(appsDir)) {
    for (const entry of readdirSync(appsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const appReadme = join(appsDir, entry.name, "README.md");
      const appAgents = join(appsDir, entry.name, "AGENTS.md");
      if (existsSync(appReadme)) {
        check(
          existsSync(appAgents),
          `Missing scoped agent guide: apps/${entry.name}/AGENTS.md`,
        );
      }
    }
  }

  // Every skill in .agents/skills/*/SKILL.md must have YAML frontmatter with name and description.
  const skillsDir = join(ROOT, ".agents/skills");
  check(existsSync(skillsDir), "Missing .agents/skills directory.");
  if (existsSync(skillsDir)) {
    const skillDirs = readdirSync(skillsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    check(skillDirs.length > 0, "Expected at least one skill under .agents/skills/.");
    for (const dir of skillDirs) {
      const skillRel = `.agents/skills/${dir.name}/SKILL.md`;
      const content = read(skillRel);
      if (content) {
        const fm = /^---\n([\s\S]*?)\n---/.exec(content);
        check(Boolean(fm), `${skillRel} must start with YAML frontmatter (--- ... ---).`);
        if (fm) {
          check(/^name:\s*\S+/m.test(fm[1]), `${skillRel} frontmatter must include \`name:\`.`);
          check(/^description:\s*\S+/m.test(fm[1]), `${skillRel} frontmatter must include \`description:\`.`);
        }
      }
    }
  }
}

// 6. Tracked secret-file guard (git ls-files)
if (existsSync(join(ROOT, ".git"))) {
  try {
    const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    const forbiddenFiles = tracked.filter((file) => {
      const base = file.split("/").pop() ?? "";
      if (base === ".env" || (base.startsWith(".env.") && base !== ".env.example")) return true;
      if (base.endsWith(".pem") || base === "Server.local.xcconfig") return true;
      return false;
    });
    check(
      forbiddenFiles.length === 0,
      `Secret/local config file(s) tracked in git: ${forbiddenFiles.join(", ")}`,
    );
  } catch {
    // Not a git checkout or git unavailable — skip tracked-files check.
  }
}

if (errors.length > 0) {
  console.error("Invariant check failed:\n");
  for (const err of errors) console.error(`  ✗ ${err}`);
  process.exit(1);
}

console.log("✓ All architectural and security invariants passed.");
