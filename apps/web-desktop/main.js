// KestraVault — desktop shell for the self-hosted workspace (apps/web).
//
// Two ways to run, chosen on first launch and switchable from the menu:
//   • Local workspace — the app starts the same server you'd self-host, on
//     127.0.0.1, using Electron's bundled Node (≥ 22: built-in SQLite + TS
//     type stripping), with data in the app's user-data folder. AI uses this
//     computer's `claude /login` session, i.e. your Claude subscription.
//   • Server — connect to your self-hosted instance (e.g. over Tailscale).
//     The server's web client is kept on disk (app-cache.js), so the window
//     still opens, from that copy, when the server can't be reached.
//
// Plain ESM JavaScript on purpose: no build step for the shell itself.

import { app, BrowserWindow, Menu, dialog, ipcMain, net, powerMonitor, session, shell, nativeTheme } from "electron";
import { execFile, spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appCache, classify, versionId } from "./app-cache.js";
import { LINK_SCHEME, isSwitchLink, linkInArgs, linkedServer } from "./links.js";

const here = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = app.isPackaged ? join(process.resourcesPath, "web") : resolve(here, "../web");
const CONFIG_FILE = () => join(app.getPath("userData"), "config.json");
const DATA_DIR = () => join(app.getPath("userData"), "workspace");
const CACHE_ROOT = () => join(app.getPath("userData"), "app-cache");

/** @typedef {{ mode?: "local" | "remote", url?: string, recent?: string[], localPort?: number }} Config */

/** @returns {Config} */
function readConfig() {
  try {
    return JSON.parse(readFileSync(CONFIG_FILE(), "utf8"));
  } catch {
    return {};
  }
}

/** @param {Config} cfg */
function writeConfig(cfg) {
  mkdirSync(dirname(CONFIG_FILE()), { recursive: true });
  writeFileSync(CONFIG_FILE(), JSON.stringify(cfg, null, 2));
}

// ── Local server ─────────────────────────────────────────────────────────────

/** @type {import("node:child_process").ChildProcess | null} */
let serverProc = null;
let localUrl = "";

/** Resolves the port actually bound (pass 0 for any free port). */
function freePort(preferred = 0) {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", rej);
    srv.listen(preferred, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => res(port));
    });
  });
}

async function waitForHealth(url, timeoutMs, alive = () => true) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && alive()) {
    try {
      const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

/**
 * Locate the computer's Claude Code CLI for local AI workspaces (the packaged
 * app doesn't bundle its own copy), or "" if not found. On macOS/Linux, apps
 * launched from the GUI don't inherit the login shell's PATH, so ask the shell;
 * the server also checks standard install locations itself (server/ai.ts).
 * @returns {Promise<string>}
 */
function findClaudeCode() {
  return new Promise((res) => {
    if (process.platform === "win32") {
      execFile("where", ["claude"], { timeout: 5000 }, (err, stdout) => {
        const path = err ? "" : (String(stdout).trim().split(/\r?\n/)[0] ?? "").trim();
        res(path && existsSync(path) ? path : "");
      });
      return;
    }
    const sh = process.env.SHELL || "/bin/zsh";
    execFile(sh, ["-ilc", "command -v claude"], { timeout: 5000 }, (err, stdout) => {
      const path = err ? "" : (String(stdout).trim().split("\n").at(-1) ?? "");
      res(path.startsWith("/") && existsSync(path) ? path : "");
    });
  });
}

/** @type {Promise<string> | null} */
let starting = null;

/** The local workspace's URL, starting its server unless it's running (or starting) already. */
function startLocalServer() {
  if (serverProc && localUrl) return Promise.resolve(localUrl);
  return (starting ??= launchLocalServer().finally(() => (starting = null)));
}

async function launchLocalServer() {
  const entry = join(WEB_DIR, "server", "index.ts");
  const staticDir = join(WEB_DIR, "dist");
  if (!existsSync(entry)) throw new Error(`Workspace server not found at ${entry}`);
  if (!existsSync(join(staticDir, "index.html")))
    throw new Error("The web client isn't built yet. Run: pnpm --filter @kestravault/web build");

  // Keep the same port across launches: the page's origin (and with it the
  // browser-side preferences such as theme and expanded pages) depends on it.
  const cfg = readConfig();
  const port = await freePort(cfg.localPort ?? 0).catch(() => freePort(0));
  if (port !== cfg.localPort) writeConfig({ ...cfg, localPort: port });
  mkdirSync(DATA_DIR(), { recursive: true });
  const log = createWriteStream(join(app.getPath("userData"), "server.log"), { flags: "a" });
  const claudePath = await findClaudeCode();
  const proc = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", entry], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1", // run Electron's binary as plain Node
      PORT: String(port),
      HOST: "127.0.0.1",
      DATA_DIR: DATA_DIR(),
      STATIC_DIR: staticDir,
      NODE_ENV: "production",
      KV_CLAUDE_PATH: claudePath,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  serverProc = proc;
  proc.stdout?.pipe(log);
  proc.stderr?.pipe(log);
  proc.on("exit", (code, signal) => {
    // Switching to a server or quitting stops it on purpose (stopLocalServer).
    if (serverProc !== proc) return;
    const wasRunning = !!localUrl; // while starting, launchLocalServer reports it
    serverProc = null;
    localUrl = "";
    if (wasRunning && !quitting)
      dialog.showErrorBox(
        "Local workspace stopped",
        `The local server exited (${signal ?? `code ${code}`}). See server.log in the app data folder.`,
      );
  });

  const url = `http://127.0.0.1:${port}`;
  if (!(await waitForHealth(url, 20_000, () => serverProc === proc))) {
    const exited = serverProc !== proc;
    if (!exited) stopLocalServer();
    throw new Error(
      exited
        ? "The local workspace server stopped while starting. See server.log in the app data folder."
        : "The local workspace server didn't start in time.",
    );
  }
  localUrl = url;
  return url;
}

function stopLocalServer() {
  serverProc?.kill();
  serverProc = null;
  localUrl = "";
}

// ── Windows ──────────────────────────────────────────────────────────────────

/** @type {BrowserWindow | null} */
let mainWin = null;
/** @type {BrowserWindow | null} */
let connectWin = null;
let quitting = false;
let currentOrigin = "";
/** The configured server's origin while connected to one ("" for the local workspace). */
let remoteOrigin = "";

// Makes the web UI feel native: draggable header areas, room for the macOS
// traffic lights. Injected so apps/web stays a plain web app.
const DESKTOP_CSS = `
  .sb-header { ${process.platform === "darwin" ? "padding-left: 78px !important;" : ""} -webkit-app-region: drag; }
  .tabbar, .topbar, .rp-head { -webkit-app-region: drag; }
  .sb-header button, .tabbar button, .tab, .topbar button, .topbar a, .topbar input, .topbar .popover, .share,
  .rp-head button, .presence, .crumbs { -webkit-app-region: no-drag; }
  ${process.platform === "darwin" ? ".app:not(:has(.sidebar)) .tabbar { padding-left: 80px !important; }" : ""}
  .auth { -webkit-app-region: drag; }
  .auth-card { -webkit-app-region: no-drag; }
  #kv-desktop-banner { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 2147483647;
    display: flex; align-items: center; gap: 10px; max-width: calc(100vw - 32px); padding: 7px 12px; border-radius: 8px;
    background: rgba(30, 30, 30, 0.94); color: #ececec; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25);
    font: 12.5px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif; -webkit-app-region: no-drag; }
  #kv-desktop-banner::before { content: ""; flex: none; width: 7px; height: 7px; border-radius: 50%; background: #e0a43a; }
  #kv-desktop-banner[data-state="online"]::before { background: #4caf7a; }
  #kv-desktop-banner button { border: 1px solid rgba(255, 255, 255, 0.25); background: none; color: inherit;
    border-radius: 6px; padding: 2px 8px; font: inherit; cursor: pointer; }
`;

// ── Cached client ────────────────────────────────────────────────────────────
//
// While the server is reachable the window loads it directly, exactly as a
// browser would, and once a page has run fine for STABLE_MS the server's
// client is copied into the cache (app-cache.js; plain Node fetch, so no
// cookies). The cache is only *served* in two cases, by intercepting the
// server's scheme on the window's session:
//   • "offline"  — the server is unreachable. Pages: network first, then the
//                  cached index.html. Hashed assets: cache first.
//   • "rollback" — the server's newest client crashed or failed right after
//                  loading, so the previous, known-good one runs instead.
// /api and everything else not cached still go to the server and fail just as
// they would without the cache; /collab is a WebSocket and never intercepted.
// While offline we poll the server and stop intercepting once it's back.

const STABLE_MS = 10_000;

/** @type {{ cache: ReturnType<typeof appCache>, version: string, reason: "offline" | "rollback" } | null} */
let cached = null;
let interceptedScheme = "";
/** @type {ReturnType<typeof setInterval> | undefined} */
let healthTimer;
/** The window's current top-level load. @type {{ source: "network" | "cache", stable: boolean } | null} */
let load = null;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let stableTimer;

/**
 * @param {ReturnType<typeof appCache>} cache
 * @param {string} version
 * @param {"offline" | "rollback"} reason
 */
function startCachedMode(cache, version, reason) {
  stopCachedMode();
  cached = { cache, version, reason };
  interceptedScheme = new URL(cache.origin).protocol.slice(0, -1);
  session.defaultSession.protocol.handle(interceptedScheme, serveCached);
  if (reason === "offline") healthTimer = setInterval(() => void checkBackOnline(), 10_000);
}

function stopCachedMode() {
  const { protocol } = session.defaultSession;
  if (interceptedScheme && protocol.isProtocolHandled(interceptedScheme)) protocol.unhandle(interceptedScheme);
  interceptedScheme = "";
  cached = null;
  clearInterval(healthTimer);
}

/** @param {GlobalRequest} req */
async function serveCached(req) {
  const c = cached;
  const kind = c ? classify(req.url, c.cache.origin) : "passthrough";
  if (c && kind !== "passthrough" && (req.method === "GET" || req.method === "HEAD")) {
    if (kind === "document" && c.reason === "offline") {
      const res = await passThrough(req, 3000).catch(() => null);
      if (res?.ok) {
        void checkBackOnline();
        return res;
      }
    }
    const hit = c.cache.read(c.version, new URL(req.url).pathname, kind);
    if (hit)
      return new Response(req.method === "HEAD" ? null : hit.body, { headers: { "content-type": hit.type } });
  }
  // A network error, exactly what the page would get without the cache.
  return passThrough(req).catch(() => Response.error());
}

/**
 * The request as the network answers it; rejects like any fetch while offline.
 * @param {GlobalRequest} req
 */
function passThrough(req, timeoutMs = 0) {
  /** @type {RequestInit & { bypassCustomProtocolHandlers: boolean, duplex?: "half" }} */
  const init = { bypassCustomProtocolHandlers: true };
  // The server's own cookies, as the browser itself would send them.
  if (cached && new URL(req.url).origin === cached.cache.origin) init.credentials = "include";
  if (req.body) init.duplex = "half";
  if (timeoutMs) init.signal = AbortSignal.timeout(timeoutMs);
  return net.fetch(req, init);
}

async function checkBackOnline() {
  const c = cached;
  if (!c || c.reason !== "offline" || !(await waitForHealth(c.cache.origin, 2500))) return;
  if (cached !== c) return;
  stopCachedMode();
  setBanner("online");
  notifyRendererResume();
}

/** Tell the web app the computer woke or the server is reachable again, so stale sockets reconnect at once. */
function notifyRendererResume() {
  const wc = mainWin?.webContents;
  if (!wc || wc.isDestroyed()) return;
  void wc.executeJavaScript(`window.dispatchEvent(new Event("kv-desktop-resume"))`).catch(() => {});
}

/**
 * A small status pill at the bottom of the page.
 * @param {"offline" | "rollback" | "online" | null} state
 */
function setBanner(state) {
  const wc = mainWin?.webContents;
  if (!wc) return;
  const text = {
    offline: "Offline — showing the cached app. It reconnects when the server is back.",
    rollback: "The server's latest version didn't load, so this is the previous version.",
    online: "Back online.",
  };
  const s = { state, text: state ? text[state] : "", action: state === "online" ? "Reload" : "" };
  void wc
    .executeJavaScript(
      `(() => {
        const s = ${JSON.stringify(s)};
        let el = document.getElementById("kv-desktop-banner");
        clearTimeout(window.__kvBannerTimer);
        if (!s.state) return void el?.remove();
        if (!el) {
          el = document.createElement("div");
          el.id = "kv-desktop-banner";
          el.setAttribute("role", "status");
          document.body.appendChild(el);
        }
        el.dataset.state = s.state;
        el.replaceChildren(Object.assign(document.createElement("span"), { textContent: s.text }));
        if (s.action) {
          const b = Object.assign(document.createElement("button"), { textContent: s.action });
          b.onclick = () => location.reload();
          el.appendChild(b);
        }
        if (s.state === "online") window.__kvBannerTimer = setTimeout(() => el.remove(), 20000);
      })()`,
    )
    .catch(() => {});
}

/** Loads `url` in the main window; failures surface through did-fail-load. */
function loadMain(win, url) {
  return win.loadURL(url).catch(() => {});
}

/** Version id of the client the server serves right now, or null if it can't be reached. */
async function serverVersion(origin) {
  try {
    const r = await fetch(`${origin}/`, { redirect: "manual", signal: AbortSignal.timeout(4000) });
    return r.status === 200 ? versionId(await r.text()) : null;
  } catch {
    return null;
  }
}

/**
 * The window failed to load (did-fail-load) or crashed before settling. With
 * a cached client, keep the window usable instead of showing connect.html.
 */
async function recover(message, url, crashed) {
  const win = mainWin;
  if (!remoteOrigin || !win) return showConnect(message);
  const target = url.startsWith(`${remoteOrigin}/`) ? url : remoteOrigin;
  const cache = appCache(CACHE_ROOT(), remoteOrigin);
  if (cached) {
    // The cached client itself failed: roll back to the version before it.
    const reason = cached.reason;
    const previous = cache.rollback();
    if (!previous) {
      stopCachedMode();
      return showConnect(message);
    }
    startCachedMode(cache, previous, reason);
    return loadMain(win, target);
  }
  const version = cache.usableVersion();
  if (!version) return showConnect(message);
  if (crashed) {
    // A crash of the very build we know works isn't the cache's to fix.
    const live = await serverVersion(remoteOrigin);
    if (live === version) return;
    startCachedMode(cache, version, live ? "rollback" : "offline");
  } else startCachedMode(cache, version, "offline");
  return loadMain(win, target);
}

/** The page has been up for STABLE_MS: if it came from the server, cache that build. */
function onStable(l) {
  if (!l || l !== load) return;
  l.stable = true;
  if (l.source !== "network" || !remoteOrigin || cached) return;
  appCache(CACHE_ROOT(), remoteOrigin)
    .refresh(fetch)
    .catch((err) => console.warn("Couldn't update the offline copy of the app:", err?.message ?? err));
}

function createMainWindow() {
  mainWin = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: "KestraVault",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#191919" : "#ffffff",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    trafficLightPosition: { x: 16, y: 14 },
    icon: join(here, "build", "icon.png"),
    webPreferences: { contextIsolation: true, sandbox: true, spellcheck: true },
  });
  mainWin.once("ready-to-show", () => mainWin?.show());
  mainWin.on("closed", () => {
    mainWin = null;
    clearTimeout(stableTimer);
    stopCachedMode();
  });

  const wc = mainWin.webContents;
  wc.on("did-start-navigation", (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    clearTimeout(stableTimer);
    load = { source: cached ? "cache" : "network", stable: false };
  });
  wc.on("did-finish-load", () => {
    void wc.insertCSS(DESKTOP_CSS);
    if (cached) setBanner(cached.reason);
    const l = load;
    clearTimeout(stableTimer);
    stableTimer = setTimeout(() => onStable(l), STABLE_MS);
  });
  // A workspace page ("Open in new tab/window") opens in another app window;
  // links to other sites open in the browser, never inside the app.
  wc.setWindowOpenHandler(({ url }) => {
    if (currentOrigin && url.startsWith(currentOrigin + "/")) {
      return { action: "allow", overrideBrowserWindowOptions: { width: 1100, height: 800 } };
    }
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  wc.on("will-navigate", (e, url) => {
    // Settings → Desktop app → Switch workspace links to kestravault-pages://switch.
    if (isSwitchLink(url)) {
      e.preventDefault();
      return void handleLink(url);
    }
    if (currentOrigin && !url.startsWith(currentOrigin)) {
      e.preventDefault();
      if (/^https?:/.test(url)) void shell.openExternal(url);
    }
  });
  wc.on("did-fail-load", (_e, code, desc, url, isMainFrame) => {
    if (code === -3 || !isMainFrame) return; // aborted (navigation replaced), or an iframe
    void recover(`Couldn't load ${url}: ${desc}`, url, false);
  });
  wc.on("render-process-gone", (_e, details) => {
    // Only a crash while loading or right after is a sign of a broken build.
    if (details.reason === "clean-exit" || !load || load.stable) return;
    void recover(`The app stopped while loading (${details.reason}).`, wc.getURL(), true);
  });
  return mainWin;
}

async function openWorkspace() {
  const cfg = readConfig();
  if (!cfg.mode) return showConnect();
  let url;
  /** @type {{ cache: ReturnType<typeof appCache>, version: string } | null} */
  let offline = null;
  try {
    if (cfg.mode === "local") {
      url = await startLocalServer();
      stopCachedMode();
    } else {
      url = (cfg.url ?? "").replace(/\/+$/, "");
      const cache = appCache(CACHE_ROOT(), url);
      const version = cache.usableVersion();
      // With a cached copy to fall back on, don't keep the window waiting long.
      if (await waitForHealth(url, version ? 3000 : 6000)) stopCachedMode();
      else if (version) offline = { cache, version };
      else throw new Error(`Can't reach ${url}. Is the server running?`);
      stopLocalServer();
    }
  } catch (err) {
    return showConnect(/** @type {Error} */ (err).message);
  }
  currentOrigin = new URL(url).origin;
  remoteOrigin = cfg.mode === "local" ? "" : currentOrigin;
  connectWin?.close();
  const win = mainWin ?? createMainWindow();
  if (offline) startCachedMode(offline.cache, offline.version, "offline");
  await loadMain(win, url);
  buildMenu();
}

function showConnect(error) {
  if (connectWin) {
    connectWin.webContents.send("connect:error", error ?? "");
    connectWin.focus();
    return;
  }
  connectWin = new BrowserWindow({
    width: 520,
    height: 560,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: "KestraVault",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#191919" : "#ffffff",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    icon: join(here, "build", "icon.png"),
    parent: mainWin ?? undefined,
    modal: !!mainWin,
    webPreferences: { preload: join(here, "preload.cjs"), contextIsolation: true, sandbox: true },
  });
  connectWin.on("closed", () => {
    connectWin = null;
    if (!mainWin && !quitting) app.quit();
  });
  void connectWin.loadFile(join(here, "connect.html"), { query: { error: error ?? "" } });
}

ipcMain.handle("connect:config", () => readConfig());
ipcMain.handle("connect:local", async () => {
  writeConfig({ ...readConfig(), mode: "local" });
  await openWorkspace();
});
/** Remembers `rawUrl` as the server to use and opens it. Throws on an address that isn't one. */
async function connectTo(rawUrl) {
  let url = String(rawUrl ?? "").trim();
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  const parsed = new URL(url); // throws on garbage → shown in the form
  const clean = parsed.origin;
  const cfg = readConfig();
  const recent = [clean, ...(cfg.recent ?? []).filter((u) => u !== clean)].slice(0, 5);
  writeConfig({ ...cfg, mode: "remote", url: clean, recent });
  await openWorkspace();
}
ipcMain.handle("connect:remote", (_e, rawUrl) => connectTo(rawUrl));
ipcMain.handle("connect:cancel", () => connectWin?.close());

// ── Links from the web app ───────────────────────────────────────────────────
//
// Settings → Desktop app on a server links to
// kestravault-pages://connect?server=<that server's address>, which opens this
// app already pointed at it. A link can come from any web page, so switching
// servers always asks first.

/** A link that arrived before the app was ready. @type {string | null} */
let pendingLink = null;

async function handleLink(link) {
  if (isSwitchLink(link)) return showConnect();
  const server = linkedServer(link);
  const cfg = readConfig();
  if (!server || (cfg.mode === "remote" && cfg.url === server)) {
    // Nothing to switch: just show the app (opening it if the link launched it).
    if (!mainWin) return void (connectWin ? connectWin.focus() : openWorkspace());
    if (mainWin.isMinimized()) mainWin.restore();
    return mainWin.focus();
  }
  const { response } = await dialog.showMessageBox({
    type: "question",
    buttons: ["Connect", "Cancel"],
    defaultId: 0,
    cancelId: 1,
    message: `Connect to ${server.replace(/^https?:\/\//, "")}?`,
    detail:
      cfg.mode === "local"
        ? "The app switches from your local workspace to this server. Your local workspace stays on this computer; switch back any time with File → Use Local Workspace."
        : "The app opens this server's workspace. Switch any time with File → Switch Workspace….",
  });
  if (response !== 0) {
    if (!mainWin && !connectWin) void openWorkspace();
    return;
  }
  await connectTo(server).catch((err) => showConnect(/** @type {Error} */ (err).message));
}

// ── Menu ─────────────────────────────────────────────────────────────────────

function buildMenu() {
  const cfg = readConfig();
  const isMac = process.platform === "darwin";
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [
    ...(isMac ? [{ role: "appMenu" }] : []),
    {
      label: "File",
      submenu: [
        {
          label: "New Page",
          accelerator: "CmdOrCtrl+N",
          click: () =>
            mainWin?.webContents.executeJavaScript(
              "fetch('/api/pages',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(r=>r.json()).then(d=>{history.pushState(null,'','/p/'+d.page.id);dispatchEvent(new PopStateEvent('popstate'))})",
            ),
        },
        { type: "separator" },
        { label: "Switch Workspace…", accelerator: "CmdOrCtrl+Shift+O", click: () => showConnect() },
        {
          label: cfg.mode === "local" ? "Using Local Workspace" : "Use Local Workspace",
          type: "checkbox",
          checked: cfg.mode === "local",
          click: async () => {
            writeConfig({ ...readConfig(), mode: "local" });
            await openWorkspace();
          },
        },
        {
          label: "Show Local Data Folder",
          click: () => {
            mkdirSync(DATA_DIR(), { recursive: true });
            void shell.openPath(DATA_DIR());
          },
        },
        {
          label: "Open in Browser",
          enabled: !!currentOrigin,
          click: () => mainWin && void shell.openExternal(mainWin.webContents.getURL()),
        },
        { type: "separator" },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Go",
      submenu: [
        { label: "Back", accelerator: "CmdOrCtrl+[", click: () => mainWin?.webContents.navigationHistory.goBack() },
        { label: "Forward", accelerator: "CmdOrCtrl+]", click: () => mainWin?.webContents.navigationHistory.goForward() },
      ],
    },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

// The data folder keeps its original name ("KestraVault Pages") so installs from before the rename find their notes.
app.setName("KestraVault");
app.setPath("userData", process.env.KV_PAGES_USER_DATA || join(app.getPath("appData"), "KestraVault Pages"));
if (!app.requestSingleInstanceLock()) app.quit();
else {
  // Packaged on macOS the scheme is also declared in Info.plist (electron-builder.yml).
  if (process.defaultApp) app.setAsDefaultProtocolClient(LINK_SCHEME, process.execPath, [resolve(process.argv[1] ?? ".")]);
  else app.setAsDefaultProtocolClient(LINK_SCHEME);
  pendingLink = linkInArgs(process.argv);
  // macOS: may fire before "ready" when the link is what launched the app.
  app.on("open-url", (e, url) => {
    e.preventDefault();
    if (app.isReady()) void handleLink(url);
    else pendingLink = url;
  });
  app.on("second-instance", (_e, argv) => {
    const link = linkInArgs(argv);
    if (link) return void handleLink(link);
    const w = mainWin ?? connectWin;
    if (w) {
      if (w.isMinimized()) w.restore();
      w.focus();
    }
  });

  app.whenReady().then(() => {
    if (process.platform === "darwin" && !app.isPackaged) app.dock?.setIcon(join(here, "build", "icon.png"));
    buildMenu();
    // After macOS/Windows sleep or lock, Tailscale / Wi-Fi sockets can be half-open:
    // immediately check cached mode and tell the web app to probe & reconnect live channels.
    const onWake = () => {
      if (cached?.reason === "offline") void checkBackOnline();
      notifyRendererResume();
    };
    powerMonitor.on("resume", onWake);
    powerMonitor.on("unlock-screen", onWake);
    if (pendingLink) void handleLink(pendingLink);
    else void openWorkspace();
    app.on("activate", () => {
      if (!mainWin && !connectWin) void openWorkspace();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  app.on("before-quit", () => {
    quitting = true;
    stopLocalServer();
  });
}
