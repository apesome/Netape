import ReactDOM from "react-dom/client";
import App from "./App";
import { invoke } from "@tauri-apps/api/core";
import { setLang } from "./i18n";
import "@xterm/xterm/css/xterm.css";
import "./styles.css";
import "./windowInit"; // kick off window-state restoration as early as possible

// Block WebView page-reload shortcuts (Ctrl+R / F5) to prevent accidental disconnect.
// Registered in capture phase so it fires before native WebView handling.
window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") e.preventDefault();
  if (e.key === "F5") e.preventDefault();
}, true);

// Disable the browser's built-in right-click context menu globally.
document.addEventListener("contextmenu", (e) => e.preventDefault());

async function start() {
  const language = await invoke<string | null>("settings_get", { key: "Setting.Appearance.language" }).catch(() => null);
  if (language) setLang(language);
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<App />);
}

void start();
