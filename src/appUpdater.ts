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
const listeners = new Set<() => void>();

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

export function checkAppUpdate(): Promise<string | null> {
  if (pendingCheck) return pendingCheck;
  if (["downloading", "verifying", "ready", "installing"].includes(state.phase)) {
    return Promise.resolve(null);
  }
  setState({ phase: "checking" });
  pendingCheck = (async () => {
    try {
      const previous = update;
      update = null;
      if (previous) await previous.close();
      if (!await invoke<boolean>("app_update_supported")) {
        setState({ phase: "unsupported" });
        return null;
      }
      update = await check({ timeout: 12000 });
      setState(update ? { phase: "available", version: update.version } : { phase: "current" });
      return update?.version ?? null;
    } catch (error) {
      setState({ phase: "error", operation: "checkFailed", error: String(error) });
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
  }
}
