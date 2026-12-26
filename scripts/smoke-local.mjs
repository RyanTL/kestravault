#!/usr/bin/env node
/**
 * Disposable local server smoke test for KestraVault web.
 * Boots apps/web/server/index.ts in a temporary DATA_DIR with KV_AI_MOCK=1 on an
 * ephemeral port and verifies health, unauthenticated API rejection, and MCP auth.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return await res.json();
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Server did not become healthy within ${timeoutMs}ms: ${String(lastErr)}`);
}

const dataDir = mkdtempSync(join(tmpdir(), "kestravault-smoke-"));
const port = await getFreePort();
const baseUrl = `http://127.0.0.1:${port}`;
let logs = "";

const child = spawn(process.execPath, ["apps/web/server/index.ts"], {
  cwd: ROOT,
  env: {
    ...process.env,
    DATA_DIR: dataDir,
    HOST: "127.0.0.1",
    PORT: String(port),
    KV_AI_MOCK: "1",
    KV_VERSION: "smoke",
  },
  stdio: ["ignore", "pipe", "pipe"],
});

child.stdout.on("data", (d) => {
  logs += d.toString();
});
child.stderr.on("data", (d) => {
  logs += d.toString();
});

let failed = false;
try {
  const health = await waitForHealth(baseUrl);
  if (health?.ok !== true || health?.version !== "smoke") {
    throw new Error(`Unexpected /api/health payload: ${JSON.stringify(health)}`);
  }

  const authStateRes = await fetch(`${baseUrl}/api/auth/state`);
  const authState = await authStateRes.json();
  if (!authStateRes.ok || authState?.needsSetup !== true || authState?.user !== null) {
    throw new Error(`Unexpected /api/auth/state payload: ${JSON.stringify(authState)}`);
  }

  const pagesRes = await fetch(`${baseUrl}/api/pages`);
  if (pagesRes.status !== 401) {
    throw new Error(`Expected unauthenticated GET /api/pages to return 401, got ${pagesRes.status}`);
  }

  const mcpRes = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  if (mcpRes.status !== 401) {
    throw new Error(`Expected unauthenticated POST /mcp to return 401, got ${mcpRes.status}`);
  }

  console.log(`✓ Local server smoke test passed (${baseUrl}, health/auth/MCP verified).`);
} catch (err) {
  failed = true;
  console.error(`✗ Local server smoke test failed: ${err instanceof Error ? err.message : String(err)}`);
  if (logs.trim()) {
    console.error("\n--- Server output ---\n" + logs.trim());
  }
} finally {
  child.kill("SIGTERM");
  await Promise.race([
    new Promise((done) => child.once("exit", done)),
    new Promise((done) => setTimeout(done, 3000)),
  ]);
  if (child.exitCode === null) child.kill("SIGKILL");
  rmSync(dataDir, { recursive: true, force: true });
}

if (failed) process.exit(1);
