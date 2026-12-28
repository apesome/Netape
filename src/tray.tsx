import React from "react";
import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { setLang } from "./i18n";
import { TrayMenu } from "./tray/TrayMenu";
import "./tray.css";

void Promise.all([
  invoke<string | null>("settings_get", { key: "Setting.Appearance.language" }),
  invoke<string | null>("settings_get", { key: "Setting.Appearance.theme" }),
]).then(([language, theme]) => {
  setLang(language ?? "zh_CN");
  if (theme === "System") {
    const systemTheme = window.matchMedia("(prefers-color-scheme: light)");
    const applySystemTheme = () => {
      document.documentElement.dataset.theme = systemTheme.matches ? "light" : "dark";
    };
    systemTheme.addEventListener("change", applySystemTheme);
    applySystemTheme();
  } else {
    document.documentElement.dataset.theme = theme?.toLowerCase() === "light" ? "light" : "dark";
  }
}).catch(() => {
  setLang("zh_CN");
  document.documentElement.dataset.theme = "dark";
}).finally(() => {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode><TrayMenu /></React.StrictMode>,
  );
});
