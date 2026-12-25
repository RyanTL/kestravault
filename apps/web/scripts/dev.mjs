// Starts both the API/collaboration server (:3000) and the Vite dev client
// (:5173) in one terminal, forwarding output and shutting both down cleanly on
// Ctrl+C across macOS, Linux, and Windows.
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const cwd = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const npx = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

const procs = [
  spawn(process.execPath, ["--watch", "server/index.ts"], { cwd, stdio: "inherit" }),
  spawn(npx, ["exec", "vite"], { cwd, stdio: "inherit" }),
];

let closing = false;
function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  for (const p of procs) {
    if (!p.killed) p.kill("SIGTERM");
  }
  process.exitCode = code;
}

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => shutdown(0));
for (const p of procs) p.on("exit", (code) => shutdown(code ?? 0));
