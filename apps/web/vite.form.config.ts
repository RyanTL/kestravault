import { join } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The page a form shared on the web gets (src/form/web.tsx), built apart from
// the app into dist/form: it's the only part of the client that's ever public
// (server/index.ts, "Its page, from outside"). Runs after the app's own build,
// which empties dist.
export default defineConfig({
  root: join(import.meta.dirname, "src", "form"),
  base: "/form/",
  publicDir: false,
  plugins: [react()],
  build: { outDir: join(import.meta.dirname, "dist", "form"), emptyOutDir: true, chunkSizeWarningLimit: 1500 },
});
