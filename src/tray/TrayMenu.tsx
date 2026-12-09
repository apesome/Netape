import { invoke } from "@tauri-apps/api/core";
import { useT } from "../i18n";

function TrayActionIcon({ kind }: { kind: "open" | "settings" | "quit" }) {
  if (kind === "open") return <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3.5" y="4" width="13" height="12" rx="1.5"/><path d="M3.5 7.5h13" /></svg>;
  if (kind === "settings") return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8.2 3.3h3.6l.5 2a5 5 0 0 1 1.1.6l2-.7 1.8 3.1-1.5 1.4v1.2l1.5 1.4-1.8 3.1-2-.7a5 5 0 0 1-1.1.6l-.5 2H8.2l-.5-2a5 5 0 0 1-1.1-.6l-2 .7-1.8-3.1 1.5-1.4V9.7L2.8 8.3l1.8-3.1 2 .7a5 5 0 0 1 1.1-.6l.5-2Z"/><circle cx="10" cy="10" r="2.2"/></svg>;
  return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.8v7M5.6 5.1a6.3 6.3 0 1 0 8.8 0" /></svg>;
}

export function TrayMenu() {
  const t = useT();
  const run = (action: "show" | "settings" | "quit" | "hide") => {
    void invoke("tray_menu_action", { action }).catch((error) => console.error(error));
  };
  return (
    <main className="tray-menu" role="menu" aria-label="Netape" onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); run("hide"); return; }
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      let next: number;
      if (event.key === "ArrowDown") next = (index + 1) % items.length;
      else if (event.key === "ArrowUp") next = (index - 1 + items.length) % items.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = items.length - 1;
      else return;
      event.preventDefault(); items[next]?.focus();
    }}>
      <div className="tray-actions">
        <button type="button" role="menuitem" className="tray-action" onClick={() => run("show")}>
          <TrayActionIcon kind="open" /><span>{t("tray.show")}</span>
        </button>
        <button type="button" role="menuitem" className="tray-action" onClick={() => run("settings")}>
          <TrayActionIcon kind="settings" /><span>{t("tray.settings")}</span>
        </button>
        <div className="tray-divider" role="separator" />
        <button type="button" role="menuitem" className="tray-action tray-action--quit" onClick={() => run("quit")}>
          <TrayActionIcon kind="quit" /><span>{t("tray.quit")}</span>
        </button>
      </div>
    </main>
  );
}
