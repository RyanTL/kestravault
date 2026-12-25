import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../tokens.css";
import "../calendar.css";
import "./form.css";
import { FormScreen } from "./FormScreen";

// The page someone outside the workspace fills a form out on: a build of its
// own (vite.form.config.ts), so nothing of the app is published with it.

const dark = matchMedia("(prefers-color-scheme: dark)");
const paint = () => void (document.documentElement.dataset.theme = dark.matches ? "dark" : "light");
paint();
dark.addEventListener("change", paint);

const id = /^\/form\/([\w-]+)/.exec(location.pathname)?.[1] ?? "";
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <FormScreen id={id} />
  </StrictMode>,
);
