export interface PluginManifest {
  id: string; name: string; version: string; kind: string;
  protocol?: string; description?: string; author?: string;
}
export interface PluginEntry extends PluginManifest {
  source: "online" | "local";
  installed: boolean;
  installedVersion?: string;
  updateAvailable: boolean;
  compatible: boolean;
  unavailableReason?: "platform" | "appVersion";
}
export interface PluginProgress {
  id: string; requestId: string; phase: "preparing" | "downloading" | "verifying" | "installing";
  received: number; total: number;
}
export interface PluginMarketplace {
  entries: PluginEntry[]; target: string; fromCache: boolean; warning?: string;
  activeInstall?: PluginProgress;
}
export function pluginDisplay(plugin: PluginManifest, t: (key: string) => string) {
  const nameKey = `plugins.metadata.${plugin.id}.name`;
  const descriptionKey = `plugins.metadata.${plugin.id}.description`;
  const name = t(nameKey);
  const description = t(descriptionKey);
  return {
    name: name === nameKey ? plugin.name : name,
    description: description === descriptionKey ? plugin.description : description,
  };
}
export function pluginProgressPercent(progress: PluginProgress): number | null {
  return progress.phase === "downloading" && progress.total > 0
    ? Math.max(0, Math.min(100, Math.floor(progress.received * 100 / progress.total))) : null;
}
