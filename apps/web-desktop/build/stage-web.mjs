// Assembles the workspace server for the packaged app: out/web/ holds
// apps/web's server source, its built client (dist/) and a flat copy of its
// locked production dependencies. electron-builder.yml ships that folder as
// Contents/Resources/web, which is where main.js looks when packaged.
//
//   node build/stage-web.mjs     (run from apps/web-desktop; `pnpm dist:mac` does it)
//
// Dependencies are installed for the machine running this script, so build the
// macOS arm64 app on an arm64 Mac: the Claude Agent SDK ships a per-platform
// binary.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const out = resolve(here, "../out/web");

const pnpm = (...args) => execFileSync("pnpm", args, { cwd: repo, stdio: "inherit" });

pnpm("--filter", "@kestravault/web", "build");

// `pnpm deploy` with the shared lockfile (inject-workspace-packages) keeps the
// exact locked versions; the hoisted linker gives a plain node_modules with no
// symlinks, which survives packaging and code signing.
const tmp = mkdtempSync(join(tmpdir(), "kv-web-"));
try {
  pnpm(
    "--filter", "@kestravault/web", "deploy", "--prod",
    "--config.inject-workspace-packages=true", "--config.node-linker=hoisted",
    join(tmp, "web"),
  );
  rmSync(out, { recursive: true, force: true });
  // Only what the server needs at runtime: never data/, deploy/ or .env.
  const notTest = (src) => !/\.test\.[jt]s$/.test(src);
  // shared/ is imported by both the server and the client (property types, filters).
  for (const p of ["package.json", "server", "shared", "node_modules"])
    cpSync(join(tmp, "web", p), join(out, p), { recursive: true, filter: p === "node_modules" ? undefined : notTest });
  cpSync(join(repo, "apps/web/dist"), join(out, "dist"), { recursive: true });
  rmSync(join(out, "node_modules/.bin"), { recursive: true, force: true });
  prune(join(out, "node_modules"));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// ── Trimming ────────────────────────────────────────────────────────────────
// What the app never loads, which used to be most of its size:
//   • The Agent SDK's Claude Code binary (~215 MB): the packaged app runs this
//     Mac's own Claude Code instead (main.js finds it), the same install whose
//     `claude /login` the local workspace's AI already relies on.
//   • @anthropic-ai/sdk and @modelcontextprotocol/sdk: peer dependencies of the
//     Agent SDK for its types only; sdk.mjs imports nothing but Node built-ins.
//     Then every package that only they needed.
//   • Type declarations, source maps, TypeScript sources (Node never strips
//     types under node_modules), docs and test coverage.
function prune(nm) {
  for (const name of readdirSync(join(nm, "@anthropic-ai")))
    if (name.startsWith("claude-agent-sdk-")) rmSync(join(nm, "@anthropic-ai", name), { recursive: true });
  for (const name of ["@anthropic-ai/sdk", "@modelcontextprotocol/sdk"]) rmSync(join(nm, name), { recursive: true, force: true });
  removeUnreachable(nm);
  const junkDir = /^(coverage|__tests__|\.github)$/;
  const junkFile = /\.([cm]?tsx?|map|md|markdown)$/i;
  /** `isModules`: dir is a node_modules or @scope folder, so its subfolders are packages. */
  const walk = (dir, isModules) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (!e.isDirectory()) {
        if (junkFile.test(e.name) && !/^licen[cs]e/i.test(e.name)) rmSync(p);
      } else if (isModules) walk(p, e.name.startsWith("@"));
      else if (junkDir.test(e.name)) rmSync(p, { recursive: true });
      else walk(p, e.name === "node_modules");
    }
  };
  walk(nm, true);
}

/** Deletes every installed package that nothing reachable from out/web/package.json depends on. */
function removeUnreachable(nm) {
  const root = dirname(nm);
  const reachable = new Set();
  const manifest = (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const depsOf = (pkg) => Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies });
  /** Node's lookup: dir/node_modules/name, then each parent's node_modules up to out/web. */
  const resolveFrom = (dir, name) => {
    for (let d = dir; d.startsWith(root); d = dirname(d)) {
      const p = join(d, "node_modules", name);
      if (existsSync(join(p, "package.json"))) return p;
      if (d === root) break;
    }
    return null;
  };
  const visit = (dir) => {
    if (reachable.has(dir)) return;
    reachable.add(dir);
    for (const name of depsOf(manifest(dir))) {
      const p = resolveFrom(dir, name);
      if (p) visit(p);
    }
  };
  for (const name of Object.keys(manifest(root).dependencies ?? {})) {
    const p = resolveFrom(root, name);
    if (p) visit(p);
  }
  const sweep = (modules) => {
    if (!existsSync(modules)) return;
    for (const e of readdirSync(modules, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      const dirs = e.name.startsWith("@") ? readdirSync(join(modules, e.name)).map((n) => join(modules, e.name, n)) : [join(modules, e.name)];
      for (const dir of dirs) {
        if (!reachable.has(dir)) rmSync(dir, { recursive: true });
        else sweep(join(dir, "node_modules"));
      }
    }
  };
  sweep(nm);
}

for (const f of ["server/index.ts", "shared/dbschema.ts", "dist/index.html"])
  if (!existsSync(join(out, f))) throw new Error(`stage-web: missing ${f}`);
console.log(`Staged the workspace server in ${out}`);
