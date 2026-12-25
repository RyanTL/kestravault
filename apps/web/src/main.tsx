import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import "@mantine/core/styles/baseline.css";
import "@mantine/core/styles/default-css-variables.css";
import "@mantine/core/styles/global.css";
import { App } from "./App";
import "./styles.css";
import { trackKeyboard } from "./mobile";
import { startOfflineSync } from "./offline/sync";
import { registerServiceWorker } from "./offline/register";

trackKeyboard();
// Keep a full copy of the workspace on this device, and the app itself, for when the server is out of reach.
startOfflineSync();
registerServiceWorker();

// A file dropped where nothing takes it would open in the window, replacing the
// app. Drop zones (the editor, a page) cancel these events first.
for (const type of ["dragover", "drop"] as const) {
  addEventListener(type, (e) => {
    if (
      e.defaultPrevented ||
      !e.dataTransfer ||
      !Array.from(e.dataTransfer.types).includes("Files")
    )
      return;
    e.preventDefault();
    if (type === "dragover") e.dataTransfer.dropEffect = "none";
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MantineProvider>
      <App />
    </MantineProvider>
  </StrictMode>,
);
