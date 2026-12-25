import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = join(process.env.KV_TEST_ROOT ?? tmpdir(), `kv-web-test-${process.pid}-${process.env.VITEST_POOL_ID ?? "0"}`);
