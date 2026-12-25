import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// In dev, Vite serves the client on :5173 and proxies the API + collaboration
// socket to the Node server (`pnpm dev:server`, :3000). In production the Node
// server serves the built `dist/` itself, so there's one port to expose.
const target = process.env.KV_SERVER ?? "http://localhost:3000";

// @blocknote/mantine/style.css pulls in the stylesheet of every Mantine
// component (~250 kB of CSS, render-blocking on every load) but the editor
// renders only these. The list is BlockNote's own "base" set plus what
// @blocknote/mantine imports from @mantine/core and what those import in turn.
// If an editor menu looks unstyled after a BlockNote upgrade, its component is
// missing here.
const BLOCKNOTE_MANTINE = new Set(
  (
    "ScrollArea UnstyledButton VisuallyHidden Paper Popover CloseButton Group Loader Overlay ModalBase Input Flex " +
    "Accordion ActionIcon Avatar Badge Button Card Checkbox Chip Divider LoadingOverlay Menu Radio Skeleton Stack " +
    "Tabs Text Title Tooltip"
  ).split(" "),
);

function trimBlockNoteMantineCss(): Plugin {
  const MANTINE_IMPORT = /@import url\("@mantine\/core\/styles\/(\w+)\.css"\);\n?/g;
  const ANY_IMPORT = /@import url\("[^"]+"\);\n?/g;
  return {
    name: "kv:trim-blocknote-mantine-css",
    enforce: "pre",
    transform(code, id) {
      if (!/@blocknote[\\/]mantine[\\/]src[\\/]style\.css$/.test(id)) return;
      // style.css is just two @imports; inline both files so the unused
      // component imports can be dropped (nested @imports skip plugins).
      const mantine = readFileSync(join(dirname(id), "mantineStyles.css"), "utf8");
      const blocknote = readFileSync(join(dirname(id), "blocknoteStyles.css"), "utf8");
      const kept = [...mantine.matchAll(MANTINE_IMPORT)]
        .filter((m) => BLOCKNOTE_MANTINE.has(m[1]!))
        .map((m) => m[0]);
      const nested = [...blocknote.matchAll(ANY_IMPORT)].map((m) => m[0]);
      if (!kept.length || code.replace(/\/\*[\s\S]*?\*\//g, "").match(ANY_IMPORT)?.length !== 2)
        this.error(
          "@blocknote/mantine's stylesheet changed shape; update trimBlockNoteMantineCss in vite.config.ts",
        );
      return [
        ...kept,
        ...nested,
        mantine.replace(ANY_IMPORT, ""),
        blocknote.replace(ANY_IMPORT, ""),
      ].join("\n");
    },
  };
}

// BlockNote styles suggested changes to whole blocks with `:has()` rules, which
// make the browser look at every block again on each keystroke: 100 ms on a page
// of 3,000. Suggested edits here have their own marks (editor/suggestStyles.ts)
// and never use those classes, so the rules go.
const dropSlowBlockNoteRules = {
  postcssPlugin: "kv-drop-slow-blocknote-rules",
  Rule(rule: { selector: string; remove: () => void }) {
    if (rule.selector.includes(".bn-suggestion-node") && rule.selector.includes(":has(")) rule.remove();
  },
};

// Brotli and gzip copies of the built assets, written once at build time; the
// server sends them to browsers that accept them (serveStatic `precompressed`),
// so the editor's 1 MB of JS crosses the network as ~250 kB with no CPU spent
// per request.
function precompress(): Plugin {
  let outDir = "dist";
  return {
    name: "kv:precompress",
    apply: "build",
    configResolved: (config) => void (outDir = config.build.outDir),
    closeBundle() {
      const dir = join(outDir, "assets");
      for (const name of readdirSync(dir)) {
        if (!/\.(js|css|svg|json)$/.test(name)) continue;
        const data = readFileSync(join(dir, name));
        if (data.length < 1024) continue;
        writeFileSync(
          join(dir, `${name}.br`),
          brotliCompressSync(data, {
            params: {
              [constants.BROTLI_PARAM_QUALITY]: 11,
              [constants.BROTLI_PARAM_SIZE_HINT]: data.length,
            },
          }),
        );
        writeFileSync(join(dir, `${name}.gz`), gzipSync(data, { level: 9 }));
      }
    },
  };
}

// The service worker (src/offline/sw.js) saves this build's files on install,
// so the app opens with no server. Its copy in dist/ gets the file list and a
// build id written in; a new build is a new worker, which replaces the old
// one's copy.
function offlineWorker(): Plugin {
  let outDir = "dist";
  return {
    name: "kv:offline-worker",
    apply: "build",
    configResolved: (config) => void (outDir = config.build.outDir),
    closeBundle() {
      const assets = readdirSync(join(outDir, "assets"))
        .filter((name) => !/\.(br|gz)$/.test(name))
        // Older font formats only a browser without woff2 asks for: fetched on demand instead.
        .filter((name) => !/\.(woff|ttf)$/.test(name))
        .map((name) => `/assets/${name}`)
        .sort();
      const files = [...assets, "/favicon.svg", "/manifest.webmanifest", "/icon-192.png", "/apple-touch-icon.png"];
      const build = createHash("sha256").update(files.join("\n")).digest("hex").slice(0, 12);
      const source = readFileSync(join(import.meta.dirname, "src", "offline", "sw.js"), "utf8");
      writeFileSync(
        join(outDir, "sw.js"),
        source.replace("__KV_BUILD__", build).replace('"__KV_ASSETS__"', JSON.stringify(JSON.stringify(files))),
      );
    },
  };
}

export default defineConfig({
  plugins: [trimBlockNoteMantineCss(), react(), precompress(), offlineWorker()],
  css: { postcss: { plugins: [dropSlowBlockNoteRules] } },
  server: {
    port: 5173,
    proxy: {
      "/api": { target, changeOrigin: false },
      "^/form/[^/]+/(data|responses|image)": { target, changeOrigin: false },
      "/collab": { target: target.replace(/^http/, "ws"), ws: true },
    },
  },
  build: {
    outDir: "dist",
    chunkSizeWarningLimit: 3000,
    rollupOptions: {
      output: {
        // Every push to main ships, so keep the big, rarely-changing libraries
        // in their own chunks: browsers and the apps' offline cache keep them
        // across releases instead of re-downloading ~1.5 MB of editor each time.
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "react";
          if (
            /@blocknote|prosemirror|@tiptap|[\\/]yjs[\\/]|y-prosemirror|y-protocols|lib0|@hocuspocus|@mantine|@floating-ui/.test(
              id,
            )
          )
            return "editor";
        },
      },
    },
  },
});
