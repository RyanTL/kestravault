// Trims a `pnpm deploy --prod` (hoisted) copy of the server's dependencies
// down to what Node actually loads. The Dockerfile runs it on the image's
// runtime tree:
//
//   node scripts/slim-runtime.ts <dir>     (dir holds package.json + node_modules)
//
// apps/web-desktop/build/stage-web.mjs does the same for the desktop app, which
// also drops the Agent SDK's Claude Code binary; here it stays, since the
// server's AI runs it.
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(process.argv[2] ?? ".");
const nm = join(root, "node_modules");
if (!existsSync(join(root, "package.json")) || !existsSync(nm))
  throw new Error(`slim-runtime: ${root} has no package.json and node_modules`);

rmSync(join(nm, ".bin"), { recursive: true, force: true });
// Peer dependencies of the Agent SDK for its types only; sdk.mjs imports
// nothing but Node built-ins. removeUnreachable() then drops what only they needed.
for (const name of ["@anthropic-ai/sdk", "@modelcontextprotocol/sdk"])
  rmSync(join(nm, name), { recursive: true, force: true });
dropUnusedClaudeBinaries();
removeUnreachable();
removeJunk(nm, true);

const sdk = join(nm, "@anthropic-ai");
if (!readdirSync(sdk).some((n) => n.startsWith("claude-agent-sdk-")))
  throw new Error("slim-runtime: no Claude Code binary left for the Agent SDK");
console.log(`Slimmed ${nm}`);

/**
 * The SDK picks `claude-agent-sdk-<platform>-<arch>` and, on Linux, falls back
 * to the `-musl` build (tried first only on a musl libc). pnpm may install
 * both; keep the one this glibc image runs.
 */
function dropUnusedClaudeBinaries() {
  const dir = join(nm, "@anthropic-ai");
  const own = `claude-agent-sdk-${process.platform}-${process.arch}`;
  if (!existsSync(join(dir, own))) return;
  for (const name of readdirSync(dir))
    if (name.startsWith("claude-agent-sdk-") && name !== own) rmSync(join(dir, name), { recursive: true });
}

/** Deletes every installed package that nothing reachable from root/package.json depends on. */
function removeUnreachable() {
  const reachable = new Set<string>();
  type Manifest = Record<"dependencies" | "optionalDependencies" | "peerDependencies", Record<string, string> | undefined>;
  const manifest = (dir: string): Manifest => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const depsOf = (pkg: Manifest) =>
    Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies });
  /** Node's lookup: dir/node_modules/name, then each parent's node_modules up to root. */
  const resolveFrom = (dir: string, name: string) => {
    for (let d = dir; d.startsWith(root); d = dirname(d)) {
      const p = join(d, "node_modules", name);
      if (existsSync(join(p, "package.json"))) return p;
      if (d === root) break;
    }
    return null;
  };
  const visit = (dir: string) => {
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
  const sweep = (modules: string) => {
    if (!existsSync(modules)) return;
    for (const e of readdirSync(modules, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      const dirs = e.name.startsWith("@")
        ? readdirSync(join(modules, e.name)).map((n) => join(modules, e.name, n))
        : [join(modules, e.name)];
      for (const dir of dirs) {
        if (!reachable.has(dir)) rmSync(dir, { recursive: true });
        else sweep(join(dir, "node_modules"));
      }
      const scope = join(modules, e.name);
      if (e.name.startsWith("@") && readdirSync(scope).length === 0) rmSync(scope, { recursive: true });
    }
  };
  sweep(nm);
}

/**
 * Type declarations, source maps, TypeScript sources (Node never strips types
 * under node_modules), docs and test folders. `isModules`: dir is a
 * node_modules or @scope folder, so its subfolders are packages.
 */
function removeJunk(dir: string, isModules: boolean) {
  const junkDir = /^(coverage|__tests__|\.github)$/;
  const junkFile = /\.([cm]?tsx?|map|md|markdown)$/i;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (!e.isDirectory()) {
      if (junkFile.test(e.name) && !/^licen[cs]e/i.test(e.name)) rmSync(p);
    } else if (isModules) removeJunk(p, e.name.startsWith("@"));
    else if (junkDir.test(e.name)) rmSync(p, { recursive: true });
    else removeJunk(p, e.name === "node_modules");
  }
}
