// electron-builder afterPack hook (see electron-builder.yml).
//
// 1. Adds the staged server's dependencies (out/web/node_modules, from
//    build/stage-web.mjs) to Resources/web. electron-builder never copies a
//    node_modules folder through extraResources, whatever the filter says.
//
// 2. On macOS, ad-hoc signs the app. With no signing certificate
//    (electron-builder.yml sets `identity: null`), electron-builder skips
//    signing entirely, so the .app keeps only the stock Electron linker
//    signature. That counts as a *broken* bundle signature, and Gatekeeper
//    rejects quarantined downloads with "KestraVault is damaged and
//    can't be opened" — no bypass offered. A valid ad-hoc signature downgrades
//    that to the normal unverified-developer warning, which System Settings →
//    Open Anyway clears. This runs after packing because an afterSign hook is
//    skipped when nothing is signed.
//
// CommonJS (.cjs) because the package is "type": "module".
const { execFileSync } = require("node:child_process");
const { cpSync, existsSync } = require("node:fs");
const path = require("node:path");

exports.default = async function afterPack(context) {
  const mac = context.electronPlatformName === "darwin";
  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const resources = mac ? path.join(appPath, "Contents", "Resources") : path.join(context.appOutDir, "resources");

  const deps = path.join(context.packager.info.appDir, "out", "web", "node_modules");
  if (!existsSync(deps)) throw new Error(`after-pack: ${deps} is missing; run build/stage-web.mjs first`);
  cpSync(deps, path.join(resources, "web", "node_modules"), { recursive: true, verbatimSymlinks: true });

  if (!mac) return;
  console.log(`  • ad-hoc signing (no certificate) ${appPath}`);
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", appPath], { stdio: "inherit" });
  // Fail the build if the result doesn't verify.
  execFileSync("codesign", ["--verify", "--deep", "--strict", appPath], { stdio: "inherit" });
};
