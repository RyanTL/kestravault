import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Every test file makes a workspace of its own (vitest.setup.ts). They go in
// one folder per run, thrown away at the end: left behind, they filled the disk.
export default function setup(): () => void {
  const root = mkdtempSync(join(tmpdir(), "kv-web-test-"));
  process.env.KV_TEST_ROOT = root;
  return () => rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
