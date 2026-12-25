import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globalSetup: ["./vitest.global.ts"],
    // Each worker gets its own DATA_DIR: test files sharing one fresh SQLite
    // file in parallel race on the schema setup ("database is locked").
    setupFiles: ["./vitest.setup.ts"],
    // Node 25+ has its own `localStorage`, undefined unless started with
    // --localstorage-file, and it hides the one happy-dom provides.
    poolOptions: { forks: { execArgv: ["--no-experimental-webstorage"] } },
  },
});
