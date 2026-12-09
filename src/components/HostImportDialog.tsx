import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { useT } from "../i18n";
import { toast } from "./Toast";
import { InboxEmptyIcon } from "./icons";

const SOURCES = [
  { id: "json", label: "Netape JSON", extensions: ["json"] },
  { id: "csv", label: "CSV", extensions: ["csv", "tsv"] },
  { id: "xshell", label: "Xshell", extensions: ["xsh"], multiple: true },
  { id: "putty", label: "PuTTY", extensions: ["reg"] },
  { id: "electerm", label: "electerm", extensions: ["json"] },
  { id: "finalshell", label: "FinalShell", extensions: ["json"], multiple: true },
  { id: "windterm", label: "WindTerm", extensions: ["sessions", "json"] },
  { id: "securecrt", label: "SecureCRT", extensions: ["xml", "ini"], multiple: true },
  { id: "openssh", label: ".ssh/config", extensions: ["*"] },
  { id: "mobaxterm", label: "MobaXterm", extensions: ["mxtsessions", "moba", "ini"], multiple: true },
] as const;

export type HostTransferAction = "import" | "export" | "exportCsv";

export interface HostTransferScope {
  folderId: string;
  protocol: string;
}

interface ImportSource {
  paths: string[];
  format: typeof SOURCES[number]["id"];
  scope: HostTransferScope;
}

interface ImportRow {
  name: string;
  protocol: string;
  host: string;
  port: number;
  username: string;
  group: string[];
  dependency: boolean;
}

interface ImportPreview {
  fingerprint: string;
  rows: ImportRow[];
  skipped: number;
}

const PAGE_SIZE = 100;

const IMPORT_TEMPLATES: Record<ImportSource["format"], { filename: string; extension?: string }> = {
  json: { filename: "netape-hosts-template.json", extension: "json" },
  csv: { filename: "netape-hosts-template.csv", extension: "csv" },
  xshell: { filename: "xshell-session-template.xsh", extension: "xsh" },
  putty: { filename: "putty-sessions-template.reg", extension: "reg" },
  electerm: { filename: "electerm-bookmarks-template.json", extension: "json" },
  finalshell: { filename: "finalshell-connections-template.json", extension: "json" },
  windterm: { filename: "windterm-template.sessions", extension: "sessions" },
  securecrt: { filename: "securecrt-session-template.xml", extension: "xml" },
  openssh: { filename: "ssh-config-template" },
  mobaxterm: { filename: "mobaxterm-template.mxtsessions", extension: "mxtsessions" },
};

export default function HostImportDialog({ scope, destination, onClose, onImported }: {
  scope: HostTransferScope;
  destination: string;
  onClose: () => void;
  onImported: () => void;
}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const formatControl = useRef<HTMLButtonElement>(null);
  const formatMenu = useRef<HTMLDivElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const [format, setFormat] = useState<ImportSource["format"]>("json");
  const [formatOpen, setFormatOpen] = useState(false);
  const [formatCursor, setFormatCursor] = useState(0);
  const [formatMenuPosition, setFormatMenuPosition] = useState({ top: 0, left: 0, width: 0 });
  const [prepared, setPrepared] = useState<{ source: ImportSource; preview: ImportPreview }>();
  const [busy, setBusy] = useState<"opening" | "importing" | "template">();
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);

  useEffect(() => {
    dialog.current?.showModal();
    formatControl.current?.focus();
  }, []);
  useEffect(() => {
    if (prepared) previewHeading.current?.focus();
  }, [prepared]);
  useEffect(() => {
    if (!formatOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (!formatMenu.current?.contains(event.target as Node)) setFormatOpen(false);
    };
    const closeEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setFormatOpen(false);
        formatControl.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeEscape, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeEscape, true);
    };
  }, [formatOpen]);
  useLayoutEffect(() => {
    const menu = formatMenu.current?.querySelector<HTMLElement>(".host-import-picker-list");
    if (!menu) return;
    menu.setAttribute("popover", "manual");
    if (formatOpen) {
      const rect = formatControl.current?.getBoundingClientRect();
      if (rect) {
        const width = Math.min(rect.width, window.innerWidth - 24);
        const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
        setFormatMenuPosition({ top: rect.bottom + 6, left, width });
        if (!menu.matches(":popover-open")) menu.showPopover();
        const top = rect.bottom + 6 + menu.offsetHeight > window.innerHeight - 12
          ? Math.max(12, rect.top - menu.offsetHeight - 6)
          : rect.bottom + 6;
        setFormatMenuPosition({ top, left, width });
      }
    } else if (menu.matches(":popover-open")) {
      menu.hidePopover();
    }
  }, [formatOpen]);

  const chooseFiles = async () => {
    const option = SOURCES.find((source) => source.id === format)!;
    setError("");
    setBusy("opening");
    try {
      const result = await open({
        multiple: "multiple" in option,
        filters: option.id === "openssh" ? undefined : [{ name: option.label, extensions: [...option.extensions] }],
      });
      const paths = Array.isArray(result) ? result : result ? [result] : [];
      if (paths.length === 0) return;
      const source = { paths, format, scope };
      const preview = await invoke<ImportPreview>("host_preview_import", { source });
      setQuery("");
      setPage(0);
      setPrepared({ source, preview });
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(undefined);
    }
  };

  const downloadTemplate = async () => {
    const template = IMPORT_TEMPLATES[format];
    setError("");
    setBusy("template");
    try {
      const path = await save({
        defaultPath: template.filename,
        filters: template.extension ? [{ name: format.toUpperCase(), extensions: [template.extension] }] : undefined,
      });
      if (typeof path !== "string") return;
      await invoke("host_write_import_template", { path, format });
      toast(t("host.backup.templateSaved"), "success");
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(undefined);
    }
  };

  const confirmImport = async () => {
    if (!prepared || prepared.preview.rows.length === 0 || busy) return;
    setError("");
    setBusy("importing");
    try {
      const count = await invoke<number>("host_import_backup", {
        source: prepared.source, fingerprint: prepared.preview.fingerprint,
      });
      onImported();
      onClose();
      toast(t("host.backup.imported", { count }), "success");
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(undefined);
    }
  };

  const rows = prepared?.preview.rows ?? [];
  const needle = query.trim().toLowerCase();
  const visible = rows.filter((row) => !needle || [row.name, row.host, row.username, row.protocol, ...row.group]
    .some((value) => value.toLowerCase().includes(needle)));
  const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const fileNames = prepared?.source.paths.map((path) => path.split(/[/\\]/).pop()).join(", ");
  const protocolLabel = (protocol: string) => protocol === "Folder" ? t("host.backup.folder") : protocol;

  return (
    <dialog
      ref={dialog}
      className="dialog host-import-dialog"
      aria-labelledby="host-import-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="host-import-header">
        <div className="host-import-title-row">
          <span className="host-import-mark" aria-hidden="true">⇅</span>
          <div className="host-import-heading">
            <h2 id="host-import-title" ref={previewHeading} tabIndex={-1}>
              {t(prepared ? "host.backup.preview" : "host.backup.chooseFormat")}
            </h2>
            <p>{t("host.backup.destination", { path: destination })}</p>
          </div>
          <button type="button" className="host-import-close" aria-label={t("confirm.cancel")}
            disabled={!!busy} onClick={onClose}>×</button>
        </div>
      </div>
      <div className="host-import-body">
        {!prepared ? (
          <>
          <div className="host-import-format">
            <span className="host-import-format-label">{t("host.backup.format")}</span>
            <div className="host-import-picker" ref={formatMenu}>
              <button
                ref={formatControl}
                type="button"
                className="host-import-picker-trigger"
                aria-haspopup="listbox"
                aria-expanded={formatOpen}
                aria-controls="host-import-format-options"
                aria-activedescendant={formatOpen ? "host-import-format-" + SOURCES[formatCursor]?.id : undefined}
                disabled={!!busy}
                onClick={() => {
                  setFormatCursor(SOURCES.findIndex((source) => source.id === format));
                  setFormatOpen((open) => !open);
                }}
                onKeyDown={(event) => {
                  const current = SOURCES.findIndex((source) => source.id === format);
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    const direction = event.key === "ArrowDown" ? 1 : -1;
                    if (!formatOpen) {
                      setFormatCursor(current);
                      setFormatOpen(true);
                    } else {
                      setFormatCursor((cursor) => (cursor + direction + SOURCES.length) % SOURCES.length);
                    }
                  } else if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    if (!formatOpen) setFormatOpen(true);
                    else {
                      const selected = SOURCES[formatCursor] ?? SOURCES[current];
                      setFormat(selected.id);
                      setError("");
                      setFormatOpen(false);
                    }
                  } else if (event.key === "Escape" && formatOpen) {
                    event.preventDefault();
                    setFormatOpen(false);
                  }
                }}
              >
                <span className="host-import-picker-value">{SOURCES.find((source) => source.id === format)?.label}</span>
                <span className={"host-import-picker-chevron" + (formatOpen ? " is-open" : "")} aria-hidden="true" />
              </button>
              {formatOpen && (
                <div id="host-import-format-options" className="host-import-picker-list" role="listbox"
                  aria-label={t("host.backup.format")}
                  style={{ top: formatMenuPosition.top, left: formatMenuPosition.left, width: formatMenuPosition.width }}>
                  {SOURCES.map((source, index) => (
                    <button key={source.id} id={"host-import-format-" + source.id} type="button" role="option"
                      aria-selected={source.id === format}
                      className={"host-import-picker-option" + (source.id === format ? " is-selected" : "") +
                        (index === formatCursor ? " is-active" : "")}
                      onMouseEnter={() => setFormatCursor(index)}
                      onClick={() => {
                        setFormat(source.id);
                        setError("");
                        setFormatOpen(false);
                        formatControl.current?.focus();
                      }}>
                      <span>{source.label}</span>
                      <span className="host-import-picker-check" aria-hidden="true">{source.id === format ? "✓" : ""}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button type="button" className="host-import-template" onClick={() => void downloadTemplate()} disabled={!!busy}>
              {t("host.backup.downloadTemplate")}
            </button>
          </div>
          <div className="list-empty-state host-import-empty" role="status">
            <InboxEmptyIcon />
            <p className="list-empty-state-text">{t(busy === "opening" ? "host.backup.loading" : "host.backup.emptyPreview")}</p>
          </div>
          </>
        ) : (
          <>
            <div className="host-import-summary">
              <div>
                <strong className="host-import-count">{t("host.backup.ready", { count: rows.length })}</strong>
                <span className="host-import-files" title={fileNames}>{fileNames}</span>
              </div>
              {rows.length > 0 && (
                <input type="search" aria-label={t("host.backup.filter")} placeholder={t("host.backup.filter")}
                  value={query} onChange={(event) => {
                    setQuery(event.target.value);
                    setPage(0);
                  }} />
              )}
            </div>
            {prepared.preview.skipped > 0 && (
              <p className="host-import-warning" role="status">{t("host.backup.skipped", { count: prepared.preview.skipped })}</p>
            )}
            {rows.length > 0 && (
              <>
                <div className="host-import-table" tabIndex={0} role="region" aria-label={t("host.backup.preview")}>
                  <table>
                    <thead><tr>
                      {["name", "protocol", "address", "port", "username", "folder"].map((key) => (
                        <th key={key} scope="col">{t("host.backup." + key)}</th>
                      ))}
                    </tr></thead>
                    <tbody>
                      {visible.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((row, index) => (
                        <tr key={index}>
                          <td title={row.name}>{row.name}</td>
                          <td>{protocolLabel(row.protocol)}</td>
                          <td title={row.host}>{row.host || "—"}</td>
                          <td>{row.port || "—"}</td>
                          <td title={row.username}>{row.username || "—"}</td>
                          <td title={row.group.join(" / ")}>
                            {row.dependency ? t("host.backup.dependency") : row.group.join(" / ") || "—"}
                          </td>
                        </tr>
                      ))}
                      {visible.length === 0 && <tr><td colSpan={6}>{t("host.backup.noResults")}</td></tr>}
                    </tbody>
                  </table>
                </div>
                {pages > 1 && <div className="host-import-pages">
                  <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)} aria-label={t("host.backup.previous")}>‹</button>
                  <span>{page + 1} / {pages}</span>
                  <button type="button" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)} aria-label={t("host.backup.next")}>›</button>
                </div>}
              </>
            )}
            {rows.length === 0 && <div className="list-empty-state host-import-empty">
              <InboxEmptyIcon />
              <p className="list-empty-state-text">{t("host.backup.noMatches")}</p>
            </div>}
          </>
        )}
        {error && <p className="host-import-error" role="alert">{error}</p>}
      </div>
      <div className="dialog-actions">
        {prepared && <p className="host-import-note">{t("host.backup.previewNote")}</p>}
        <button type="button" onClick={onClose} disabled={!!busy}>{t("confirm.cancel")}</button>
        {prepared ? (
          <>
            <button type="button" disabled={!!busy} onClick={() => {
              setPrepared(undefined);
              setError("");
              requestAnimationFrame(() => formatControl.current?.focus());
            }}>{t("host.backup.back")}</button>
            <button type="button" className="btn-primary" disabled={!!busy || rows.length === 0} onClick={() => void confirmImport()}>
              {t(busy === "importing" ? "host.backup.importing" : "host.backup.confirm")}
            </button>
          </>
        ) : (
          <button type="button" className="btn-primary" disabled={!!busy} onClick={() => void chooseFiles()}>
            {t(busy === "opening" ? "host.backup.loading" : "host.backup.pick")}
          </button>
        )}
      </div>
    </dialog>
  );
}
