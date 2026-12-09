export const SHORTCUTS = {
  newHost: "N",
  toggleSidebar: "Shift+B",
  closeTab: "W",
  nextTab: "Tab",
  prevTab: "Shift+Tab",
  settings: "Shift+S",
  newLocalTerminal: "T",
  notes: "Shift+P",
  sftp: "Shift+G",
} as const;

export type Shortcut = keyof typeof SHORTCUTS;
export type ShortcutOverrides = Partial<Record<Shortcut, string>>;
export const shortcutStorageKey = "netape.shortcuts.v1";

export function loadShortcuts(): ShortcutOverrides {
  try {
    const stored = JSON.parse(localStorage.getItem(shortcutStorageKey) ?? "{}");
    const overrides: ShortcutOverrides = {};
    for (const id of Object.keys(SHORTCUTS) as Shortcut[]) {
      if (/^Shift\+Alt\+[A-Z]$/.test(stored?.[id]) && !Object.values(overrides).includes(stored[id])) {
        overrides[id] = stored[id];
      }
    }
    return overrides;
  } catch {
    return {};
  }
}

export function matchesShortcut(event: KeyboardEvent, id: Shortcut, overrides: ShortcutOverrides): boolean {
  if (event.isComposing || !(event.ctrlKey || event.metaKey) || event.getModifierState("AltGraph")) return false;
  const key = event.altKey && /^Key[A-Z]$/.test(event.code)
    ? event.code.slice(3) : event.key.length === 1 ? event.key.toUpperCase() : event.key;
  const value = (event.shiftKey ? "Shift+" : "") + (event.altKey ? "Alt+" : "") + key;
  return value === (overrides[id] ?? SHORTCUTS[id]);
}
