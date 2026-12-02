import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";

type UpdateState =
  | { phase: "idle" | "checking" | "current" | "unsupported" }
  | { phase: "available" | "verifying" | "ready" | "installing"; version: string }
  | { phase: "downloading"; version: string; percent?: number }
  | { phase: "error"; operation: "checkFailed" | "downloadFailed" | "installFailed"; error: string };

let state: UpdateState = { phase: "idle" };
let update: Update | null = null;
let pendingCheck: Promise<string | null> | null = null;
let autoDownload: boolean | undefined;
const listeners = new Set<() => void>();
const autoDownloadKey = "Setting.Update.autoDownload";
const backgroundCheckInterval = 10 * 60 * 1000;

function setState(next: UpdateState) {
  state = next;
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useAppUpdate() {
  return useSyncExternalStore(subscribe, () => state);
}

export function useAutoDownloadUpdates() {
  return useSyncExternalStore(subscribe, () => autoDownload);
}

export async function saveAutoDownloadUpdates(enabled: boolean) {
  await invoke("settings_set", { key: autoDownloadKey, value: String(enabled) });
  autoDownload = enabled;
  listeners.forEach(listener => listener());
  if (enabled) void downloadAppUpdate();
}

export function startBackgroundAppUpdates() {
  let lastAttempt = -Infinity;
  let timer: number;
  let stopped = false;

  const checkAndDownload = async () => {
    if (["unsupported", "downloading", "verifying", "ready", "installing"].includes(state.phase)) return;
    await checkAppUpdate(true);
    if (!stopped && autoDownload) await downloadAppUpdate();
  };

  const checkInBackground = () => {
    const now = Date.now();
    const elapsed = now - lastAttempt;
    const due = elapsed < 0 || elapsed >= backgroundCheckInterval;
    window.clearTimeout(timer);
    timer = window.setTimeout(checkInBackground, due ? backgroundCheckInterval : backgroundCheckInterval - elapsed);
    if (due) {
      lastAttempt = now;
      void checkAndDownload();
    }
  };
  const onVisibilityChange = () => {
    if (!document.hidden) checkInBackground();
  };

  void invoke<string | null>("settings_get", { key: autoDownloadKey })
    .catch(() => null)
    .then(value => {
      if (stopped) return;
      autoDownload = value === "true";
      listeners.forEach(listener => listener());
      checkInBackground();
      window.addEventListener("focus", checkInBackground);
      document.addEventListener("visibilitychange", onVisibilityChange);
    });
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    window.removeEventListener("focus", checkInBackground);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}

export function checkAppUpdate(background = false): Promise<string | null> {
  if (pendingCheck) return pendingCheck;
  if (["downloading", "verifying", "ready", "installing"].includes(state.phase)) {
    return Promise.resolve(null);
  }
  const keepAvailable = background && state.phase === "available";
  if (!keepAvailable) setState({ phase: "checking" });
  pendingCheck = (async () => {
    try {
      const previous = update;
      if (!keepAvailable && !await invoke<boolean>("app_update_supported")) {
        update = null;
        void previous?.close().catch(() => {});
        setState({ phase: "unsupported" });
        return null;
      }
      const candidate = await check({ timeout: 12000 });
      // A background refresh must not replace a package the user is downloading.
      if (keepAvailable && (state.phase !== "available" || candidate?.version === previous?.version)) {
        void candidate?.close().catch(() => {});
        return previous?.version ?? null;
      }
      update = candidate;
      void previous?.close().catch(() => {});
      setState(update ? { phase: "available", version: update.version } : { phase: "current" });
      return update?.version ?? null;
    } catch (error) {
      if (!keepAvailable) setState({ phase: "error", operation: "checkFailed", error: String(error) });
      return null;
    } finally {
      pendingCheck = null;
    }
  })();
  return pendingCheck;
}

export async function downloadAppUpdate() {
  if (!update || state.phase !== "available") return;
  const candidate = update;
  const { version } = candidate;
  let received = 0;
  let total = 0;
  setState({ phase: "downloading", version });
  try {
    await candidate.download(event => {
      if (getUpdatePhase() !== "downloading") return;
      if (event.event === "Finished") {
        setState({ phase: "verifying", version });
      } else if (event.event === "Started") {
        total = event.data.contentLength ?? 0;
      } else {
        received += event.data.chunkLength;
        setState({ phase: "downloading", version, percent: total > 0 ? Math.min(100, Math.floor(received * 100 / total)) : undefined });
      }
    });
    setState({ phase: "ready", version });
  } catch (error) {
    setState({ phase: "error", operation: "downloadFailed", error: String(error) });
    return false;
  }
}

function getUpdatePhase() {
  return state.phase;
}

export async function installAppUpdate() {
  if (!update || state.phase !== "ready") return;
  setState({ phase: "installing", version: update.version });
  try {
    await update.install();
    await relaunch();
  } catch (error) {
    setState({ phase: "error", operation: "installFailed", error: String(error) });
    return false;
  }
}
