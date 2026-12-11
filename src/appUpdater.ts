import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import { Update } from "@tauri-apps/plugin-updater";
import { getLang } from "./i18n/index.ts";

type UpdateSource = "cnb" | "github";
type UpdateCandidate = { package: Update; source: UpdateSource; preferred: UpdateSource };

type UpdateState =
  | { phase: "idle" | "checking" | "current" | "unsupported" }
  | { phase: "available" | "verifying" | "ready" | "installing"; version: string }
  | { phase: "downloading"; version: string; percent?: number }
  | { phase: "error"; operation: "checkFailed" | "downloadFailed" | "installFailed"; error: string };

let state: UpdateState = { phase: "idle" };
let update: UpdateCandidate | null = null;
let pendingCheck: Promise<string | null> | null = null;
let autoDownload: boolean | undefined;
const listeners = new Set<() => void>();
const autoDownloadKey = "Setting.Update.autoDownload";
const backgroundCheckInterval = 10 * 60 * 1000;
const packageDownloadTimeout = 5 * 60 * 1000;

function preferredUpdateSource(): UpdateSource {
  return getLang() === "zh_CN" ? "cnb" : "github";
}

function alternateSource(source: UpdateSource): UpdateSource {
  return source === "cnb" ? "github" : "cnb";
}

async function checkSource(source: UpdateSource, preferred: UpdateSource): Promise<UpdateCandidate | null> {
  const metadata = await invoke<ConstructorParameters<typeof Update>[0] | null>("app_update_check", { source });
  return metadata ? { package: new Update(metadata), source, preferred } : null;
}

async function findUpdate(preferred: UpdateSource): Promise<UpdateCandidate | null> {
  let foundCurrent = false;
  let lastError: unknown;
  for (const source of [preferred, alternateSource(preferred)]) {
    try {
      const candidate = await checkSource(source, preferred);
      if (candidate) return candidate;
      foundCurrent = true;
    } catch (error) {
      lastError = error;
    }
  }
  if (foundCurrent) return null;
  throw lastError;
}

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
        void previous?.package.close().catch(() => {});
        setState({ phase: "unsupported" });
        return null;
      }
      const candidate = await findUpdate(preferredUpdateSource());
      // A background refresh must not replace a package the user is downloading.
      if (keepAvailable && (state.phase !== "available" || !candidate || (
        candidate.package.version === previous?.package.version &&
        candidate.source === previous?.source && candidate.preferred === previous?.preferred
      ))) {
        void candidate?.package.close().catch(() => {});
        return previous?.package.version ?? null;
      }
      update = candidate;
      void previous?.package.close().catch(() => {});
      setState(update ? { phase: "available", version: update.package.version } : { phase: "current" });
      return update?.package.version ?? null;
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
  if (update.preferred !== preferredUpdateSource()) {
    await checkAppUpdate();
    if (!update || getUpdatePhase() !== "available" || update.preferred !== preferredUpdateSource()) return;
  }
  const candidate = update;
  const { version } = candidate.package;
  const download = async (pkg: Update) => {
    let received = 0;
    let total = 0;
    setState({ phase: "downloading", version });
    await pkg.download(event => {
      if (getUpdatePhase() !== "downloading") return;
      if (event.event === "Finished") {
        setState({ phase: "verifying", version });
      } else if (event.event === "Started") {
        total = event.data.contentLength ?? 0;
      } else {
        received += event.data.chunkLength;
        setState({ phase: "downloading", version, percent: total > 0 ? Math.min(100, Math.floor(received * 100 / total)) : undefined });
      }
    }, { timeout: packageDownloadTimeout });
  };
  try {
    try {
      await download(candidate.package);
    } catch (error) {
      const fallback = await checkSource(alternateSource(candidate.source), candidate.preferred).catch(() => null);
      if (fallback?.package.version !== version) {
        void fallback?.package.close().catch(() => {});
        throw error;
      }
      try {
        await download(fallback.package);
      } catch (fallbackError) {
        void fallback.package.close().catch(() => {});
        throw fallbackError;
      }
      update = fallback;
      void candidate.package.close().catch(() => {});
    }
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
  setState({ phase: "installing", version: update.package.version });
  try {
    await update.package.install();
    await relaunch();
  } catch (error) {
    setState({ phase: "error", operation: "installFailed", error: String(error) });
    return false;
  }
}
