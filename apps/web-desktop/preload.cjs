// Bridge for connect.html only (the workspace window gets no preload at all).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("kv", {
  config: () => ipcRenderer.invoke("connect:config"),
  useLocal: () => ipcRenderer.invoke("connect:local"),
  connect: (url) => ipcRenderer.invoke("connect:remote", url),
  cancel: () => ipcRenderer.invoke("connect:cancel"),
  onError: (fn) => ipcRenderer.on("connect:error", (_e, msg) => fn(msg)),
});
