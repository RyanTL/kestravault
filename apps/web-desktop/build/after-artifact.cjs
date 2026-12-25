// electron-builder artifactBuildCompleted hook (see electron-builder.yml).
//
// Recompresses the .dmg as ULMO (LZMA), about a quarter smaller than the zlib
// UDZO electron-builder writes and doesn't let you change. ULMO needs macOS
// 10.15 or newer; the app needs 12 anyway.
//
// CommonJS (.cjs) because the package is "type": "module".
const { execFileSync } = require("node:child_process");
const { renameSync, rmSync } = require("node:fs");

exports.default = async function afterArtifact({ file }) {
  if (!file?.endsWith(".dmg")) return;
  const tmp = `${file}.ulmo.dmg`;
  rmSync(tmp, { force: true });
  console.log(`  • recompressing (LZMA) ${file}`);
  execFileSync("hdiutil", ["convert", file, "-format", "ULMO", "-o", tmp, "-quiet"], { stdio: "inherit" });
  renameSync(tmp, file);
};
