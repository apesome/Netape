import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Host } from "../types";
import { getProtocol } from "../protocols";
import { useServerStats } from "../hooks/useServerStats";
import { openMonitorSsh } from "../monitorSsh";
import { t, useT } from "../i18n";
import SystemOverview, { TrendChart } from "./SystemOverview";
import HostSelectionTree from "./HostSelectionTree";
import CustomSelect from "./CustomSelect";
import { TerminalWindowIcon } from "./icons";

interface MonitorPanel {
  id: string;
  name: string;
  hostIds: string[];
}
interface MonitorConfig {
  panels: MonitorPanel[];
  activeId: string;
  view: "charts" | "list";
  intervalMs: number;
}
interface HostRuntime {
  status: "idle" | "connecting" | "live" | "error";
  sessionId?: string;
  owned: boolean;
  error?: string;
  users: Set<string>;
}
interface HostState {
  status: "connecting" | "live" | "error";
  sessionId?: string;
  error?: string;
}
interface PanelEditorState {
  id: string;
  name: string;
  hostIds: Set<string>;
  isNew: boolean;
}

const STORAGE_KEY = "netape.monitorPanels.v1";
const INTERVALS = [2000, 5000, 10000];

function defaultConfig(): MonitorConfig {
  const panel = { id: crypto.randomUUID(), name: t("monitor.defaultPanel"), hostIds: [] };
  return { panels: [panel], activeId: panel.id, view: "charts", intervalMs: 2000 };
}

function loadConfig(): MonitorConfig {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<MonitorConfig> | null;
    if (!raw || !Array.isArray(raw.panels)) return defaultConfig();
    const panels = raw.panels.flatMap((panel): MonitorPanel[] => {
      if (!panel || typeof panel.id !== "string" || typeof panel.name !== "string" || !panel.name.trim()) return [];
      return [{
        id: panel.id,
        name: panel.name.trim().slice(0, 80),
        hostIds: Array.isArray(panel.hostIds) ? [...new Set(panel.hostIds.filter((id): id is string => typeof id === "string"))] : [],
      }];
    });
    if (!panels.length) return defaultConfig();
    return {
      panels,
      activeId: panels.some(panel => panel.id === raw.activeId) ? raw.activeId! : panels[0].id,
      view: raw.view === "list" ? "list" : "charts",
      intervalMs: INTERVALS.includes(raw.intervalMs ?? 0) ? raw.intervalMs! : 2000,
    };
  } catch {
    return defaultConfig();
  }
}

function formatMemory(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

function formatSpeed(bytes: number): string {
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(1)} GB/s`;
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB/s`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB/s`;
  return `${Math.round(bytes)} B/s`;
}

function formatClock(at: number): string {
  return at > 0 ? new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "--:--:--";
}

function HostIcon() {
  return <span className="monitor-host-icon"><TerminalWindowIcon/></span>;
}

function MonitorHostCard({
  host, view, running, state, intervalMs, onOpen,
}: {
  host: Host;
  view: "charts" | "list";
  running: boolean;
  state?: HostState;
  intervalMs: number;
  onOpen: () => void;
}) {
  useT();
  const sessionId = running && state?.status === "live" ? state.sessionId : undefined;
  const stats = useServerStats(sessionId, Boolean(sessionId), intervalMs);
  const memPct = stats && stats.memTotal > 0 ? stats.memUsed / stats.memTotal * 100 : 0;
  const recent = stats?.history.slice(-60) ?? [];
  const disks = stats?.disks.slice().sort((a, b) => b.pct - a.pct).slice(0, 2) ?? [];
  const status = !running ? "stopped" : state?.status === "live" ? "live" : state?.status === "error" ? "error" : "connecting";
  const statusLabel = t(`monitor.status.${status}`);
  const tooltip = stats
    ? `${host.name || host.host} · ${statusLabel}\nCPU ${stats.cpu}% · ${t("monitor.memory")} ${memPct.toFixed(1)}%\n↓ ${formatSpeed(stats.netRx)} · ↑ ${formatSpeed(stats.netTx)}\n${t("monitor.openDetail")}`
    : `${host.name || host.host} · ${statusLabel}\n${t("monitor.openDetail")}`;

  if (view === "list") {
    return (
      <div className="monitor-list-row" data-tooltip={tooltip} data-tooltip-pos="above"
        role="button" tabIndex={0} onClick={onOpen}
        onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(); } }}>
        <div className="monitor-list-host"><HostIcon/><span><strong>{host.name || host.host}</strong><small>{host.username ? `${host.username}@` : ""}{host.host}</small></span></div>
        <span className={`monitor-state monitor-state--${status}`}><i/>{statusLabel}</span>
        <span>{stats ? `${stats.cpu}%` : "--"}</span>
        <span>{stats ? `${memPct.toFixed(1)}%` : "--"}</span>
        <span>{stats ? `↓ ${formatSpeed(stats.netRx)}` : "--"}</span>
        <span>{stats ? `↑ ${formatSpeed(stats.netTx)}` : "--"}</span>
        <span>{stats ? formatClock(stats.sampleAt) : "--"}</span>
      </div>
    );
  }

  return (
    <article className="monitor-host-card" role="button" tabIndex={0} onClick={onOpen}
      onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(); } }}>
      <header className="monitor-card-head">
        <HostIcon/>
        <div className="monitor-card-title">
          <strong>{host.name || host.host}</strong>
          <span>{host.username ? `${host.username}@` : ""}{host.host}</span>
        </div>
        <span className={`monitor-state monitor-state--${status}`}><i/>{statusLabel}</span>
      </header>
      {state?.status === "error" && running && <div className="monitor-card-error" data-tooltip={state.error}>{state.error}</div>}
      <div className="monitor-card-metrics">
        <div>
          <span className="monitor-metric-label"><i className="cpu"/>CPU</span>
          <strong style={{ color: (stats?.cpu ?? 0) >= 85 ? "var(--clr-red)" : "var(--accent)" }}>{stats ? `${stats.cpu}%` : "--"}</strong>
          <small>{stats ? t("stats.sysinfo.cpuCores", { n: stats.cpuCores }) : host.protocol}</small>
        </div>
        <div>
          <span className="monitor-metric-label"><i className="mem"/>{t("monitor.memory")}</span>
          <strong style={{ color: memPct >= 85 ? "var(--clr-red)" : "var(--clr-green)" }}>{stats ? `${memPct.toFixed(1)}%` : "--"}</strong>
          <small>{stats ? `${formatMemory(stats.memUsed)} / ${formatMemory(stats.memTotal)}` : "--"}</small>
        </div>
      </div>
      <div className="monitor-card-sparks">
        <div><TrendChart maxValue={100} series={[{ values: recent.map(point => point.cpu), color: "var(--accent)" }]}/></div>
        <div><TrendChart maxValue={100} series={[{ values: recent.map(point => point.memory), color: "var(--clr-green)" }]}/></div>
      </div>
      <div className="monitor-card-partitions">
        <div className="monitor-card-section-title">{t("monitor.partitions")}</div>
        {disks.length ? disks.map(disk => (
          <div className="monitor-partition" key={disk.mount}>
            <span>{disk.mount}</span>
            <div><i style={{ width: `${Math.min(100, disk.pct)}%`,
              background: disk.pct >= 90 ? "var(--clr-red)" : disk.pct >= 80 ? "var(--clr-yellow)" : "var(--accent)" }}/></div>
            <b>{disk.pct}%</b>
          </div>
        )) : <div className="monitor-card-placeholder">{stats ? t("stats.disk.empty") : t("monitor.waitingData")}</div>}
      </div>
      <footer className="monitor-card-foot">
        <span className="rx">↓ {stats ? formatSpeed(stats.netRx) : "--"}</span>
        <span className="tx">↑ {stats ? formatSpeed(stats.netTx) : "--"}</span>
        <span className="clock">{stats ? formatClock(stats.sampleAt) : "--:--:--"}</span>
      </footer>
    </article>
  );
}

export default function MonitorWorkspace({
  hosts, connectedSessions,
}: {
  hosts: Host[];
  connectedSessions: Record<string, string>;
}) {
  useT();
  const [config, setConfig] = useState<MonitorConfig>(loadConfig);
  const [running, setRunning] = useState<Set<string>>(new Set());
  const [hostStates, setHostStates] = useState<Record<string, HostState>>({});
  const [search, setSearch] = useState("");
  const [editor, setEditor] = useState<PanelEditorState | null>(null);
  const [editorError, setEditorError] = useState("");
  const [editorSearch, setEditorSearch] = useState("");
  const [editorWidth, setEditorWidth] = useState(420);
  const [detailHostId, setDetailHostId] = useState<string | null>(null);
  const [detailWidth, setDetailWidth] = useState(460);
  const runtimeRef = useRef(new Map<string, HostRuntime>());
  const hostsRef = useRef(hosts);
  const connectedRef = useRef(connectedSessions);
  hostsRef.current = hosts;
  connectedRef.current = connectedSessions;

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(config)); } catch { /**/ }
  }, [config]);

  useEffect(() => { setDetailHostId(null); }, [config.activeId]);

  const publishRuntime = () => {
    setHostStates(Object.fromEntries([...runtimeRef.current].map(([id, state]) => [id, {
      status: state.status === "idle" ? "connecting" : state.status, sessionId: state.sessionId, error: state.error,
    }])));
  };

  const connectHost = async (hostId: string) => {
    const runtime = runtimeRef.current.get(hostId);
    const host = hostsRef.current.find(item => item.id === hostId);
    if (!runtime || !host || runtime.status === "connecting" || runtime.status === "live") return;
    runtime.status = "connecting";
    runtime.error = undefined;
    publishRuntime();
    try {
      const sessionId = await openMonitorSsh(host);
      const current = runtimeRef.current.get(hostId);
      if (!current || current.users.size === 0) {
        invoke("ssh_close", { sessionId }).catch(() => {});
        return;
      }
      current.status = "live";
      current.sessionId = sessionId;
      current.owned = true;
      publishRuntime();
    } catch (error) {
      const current = runtimeRef.current.get(hostId);
      if (!current) return;
      current.status = "error";
      current.error = String(error);
      publishRuntime();
    }
  };

  const startPanel = async (panel: MonitorPanel) => {
    if (running.has(panel.id)) return;
    setRunning(previous => new Set(previous).add(panel.id));
    for (const hostId of panel.hostIds) {
      let runtime = runtimeRef.current.get(hostId);
      if (!runtime) {
        runtime = { status: "idle", owned: false, users: new Set() };
        runtimeRef.current.set(hostId, runtime);
      }
      runtime.users.add(panel.id);
      const shared = connectedRef.current[hostId];
      if (!runtime.sessionId && shared) {
        runtime.status = "live";
        runtime.sessionId = shared;
        runtime.owned = false;
      }
      publishRuntime();
      if (!shared && !runtime.sessionId) void connectHost(hostId);
    }
  };

  const stopPanel = (panelId: string) => {
    setRunning(previous => {
      const next = new Set(previous);
      next.delete(panelId);
      return next;
    });
    const panel = config.panels.find(item => item.id === panelId);
    for (const hostId of panel?.hostIds ?? []) {
      const runtime = runtimeRef.current.get(hostId);
      if (!runtime) continue;
      runtime.users.delete(panelId);
      if (runtime.users.size === 0) {
        runtimeRef.current.delete(hostId);
        if (runtime.owned && runtime.sessionId) invoke("ssh_close", { sessionId: runtime.sessionId }).catch(() => {});
      }
    }
    publishRuntime();
  };

  useEffect(() => () => {
    for (const runtime of runtimeRef.current.values()) {
      if (runtime.owned && runtime.sessionId) invoke("ssh_close", { sessionId: runtime.sessionId }).catch(() => {});
    }
    runtimeRef.current.clear();
  }, []);

  useEffect(() => {
    let changed = false;
    for (const [hostId, runtime] of runtimeRef.current) {
      if (runtime.owned || !runtime.sessionId || runtime.users.size === 0) continue;
      const shared = connectedSessions[hostId];
      if (shared) {
        if (shared !== runtime.sessionId) {
          runtime.sessionId = shared;
          runtime.status = "live";
          changed = true;
        }
      } else if (runtime.status === "live") {
        runtime.sessionId = undefined;
        runtime.status = "idle";
        changed = true;
        void connectHost(hostId);
      }
    }
    if (changed) publishRuntime();
  }, [connectedSessions]); // eslint-disable-line react-hooks/exhaustive-deps

  const activePanel = config.panels.find(panel => panel.id === config.activeId) ?? config.panels[0];
  const eligible = hosts.filter(host =>
    !host.deleted && (host.protocol === "Folder" || getProtocol(host.protocol)?.id === "SSH"));
  const query = search.trim().toLowerCase();
  const panelHosts = activePanel.hostIds
    .map(id => hosts.find(host => host.id === id && !host.deleted))
    .filter((host): host is Host => Boolean(host))
    .filter(host => !query || [host.name, host.host, host.username].some(value => value.toLowerCase().includes(query)));
  const isRunning = activePanel ? running.has(activePanel.id) : false;

  const openEditor = (panel?: MonitorPanel) => {
    if (panel && running.has(panel.id)) stopPanel(panel.id);
    setDetailHostId(null);
    setEditorError("");
    setEditorSearch("");
    setEditor(panel
      ? { id: panel.id, name: panel.name, hostIds: new Set(panel.hostIds), isNew: false }
      : { id: crypto.randomUUID(), name: t("monitor.newPanelName"), hostIds: new Set(), isNew: true });
  };

  const saveEditor = () => {
    if (!editor) return;
    const name = editor.name.trim();
    if (!name) { setEditorError(t("monitor.nameRequired")); return; }
    if (!editor.hostIds.size) { setEditorError(t("monitor.hostRequired")); return; }
    if (config.panels.some(panel => panel.id !== editor.id && panel.name.toLowerCase() === name.toLowerCase())) {
      setEditorError(t("monitor.duplicateName"));
      return;
    }
    const next: MonitorPanel = { id: editor.id, name, hostIds: [...editor.hostIds] };
    setConfig(previous => ({
      ...previous,
      panels: previous.panels.some(panel => panel.id === next.id)
        ? previous.panels.map(panel => panel.id === next.id ? next : panel)
        : [...previous.panels, next],
      activeId: next.id,
    }));
    setEditor(null);
  };

  const deletePanel = () => {
    if (!editor || editor.isNew || config.panels.length <= 1) return;
    setConfig(previous => {
      const panels = previous.panels.filter(panel => panel.id !== editor.id);
      return { ...previous, panels, activeId: previous.activeId === editor.id ? panels[0].id : previous.activeId };
    });
    setEditor(null);
  };

  const onEditorResizeMouseDown = (event: React.MouseEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = editorWidth;
    const onMove = (move: MouseEvent) => {
      setEditorWidth(Math.max(320, Math.min(720, startWidth + startX - move.clientX)));
    };
    const onUp = () => {
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const openDetail = (hostId: string) => {
    setEditor(null);
    setDetailHostId(hostId);
  };

  const onDetailResizeMouseDown = (event: React.MouseEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = detailWidth;
    const onMove = (move: MouseEvent) => {
      setDetailWidth(Math.max(380, Math.min(760, startWidth + startX - move.clientX)));
    };
    const onUp = () => {
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const detailHost = detailHostId ? hosts.find(host => host.id === detailHostId && !host.deleted) : undefined;
  const detailRuntime = detailHostId ? hostStates[detailHostId] : undefined;
  const detailSessionId = detailHost && isRunning && detailRuntime?.status === "live" ? detailRuntime.sessionId : undefined;
  const detailStatus = !isRunning ? "stopped" : detailRuntime?.status ?? "connecting";

  return (
    <div className="monitor-workspace">
      <div className="monitor-main">
      <div className="monitor-head">
        <div>
          <h1>{t("monitor.title")}</h1>
          <span>{t("monitor.subtitle")}</span>
        </div>
        <div className="monitor-toolbar">
          <div className="monitor-view-toggle">
            <button className={config.view === "list" ? "active" : ""} onClick={() => setConfig(previous => ({ ...previous, view: "list" }))}>{t("monitor.list")}</button>
            <button className={config.view === "charts" ? "active" : ""} onClick={() => setConfig(previous => ({ ...previous, view: "charts" }))}>{t("monitor.charts")}</button>
          </div>
          <input className="hf-ctrl monitor-search-input" value={search} onChange={event => setSearch(event.target.value)} placeholder={t("monitor.search")}/>
          <CustomSelect className="monitor-interval-select" portalMenu value={String(config.intervalMs)}
            ariaLabel={t("monitor.interval")}
            options={INTERVALS.map(ms => ({ value: String(ms), label: t("monitor.every", { n: ms / 1000 }) }))}
            onChange={value => setConfig(previous => ({ ...previous, intervalMs: Number(value) }))}/>
        </div>
        <div className="monitor-head-actions">
          <CustomSelect className="monitor-panel-select" portalMenu value={activePanel?.id ?? ""}
            ariaLabel={t("monitor.panelName")}
            options={config.panels.map(panel => ({ value: panel.id, label: panel.name }))}
            onChange={value => setConfig(previous => ({ ...previous, activeId: value }))}/>
          <button onClick={() => activePanel && openEditor(activePanel)}>{t("monitor.edit")}</button>
          <button onClick={() => openEditor()}>{t("monitor.newPanel")}</button>
          <button className={isRunning ? "monitor-stop" : "monitor-start"} disabled={!activePanel?.hostIds.length}
            onClick={() => activePanel && (isRunning ? stopPanel(activePanel.id) : void startPanel(activePanel))}>
            {isRunning ? t("monitor.stop") : t("monitor.start")}
          </button>
        </div>
      </div>

      <div className="monitor-content">
        {!activePanel?.hostIds.length ? (
          <div className="monitor-empty">
            <strong>{t("monitor.emptyTitle")}</strong>
            <span>{t("monitor.emptyDetail")}</span>
            <button onClick={() => openEditor(activePanel)}>{t("monitor.chooseHosts")}</button>
          </div>
        ) : (
          <div className={config.view === "list" ? "monitor-list" : "monitor-grid"}>
            {config.view === "list" && (
              <div className="monitor-list-head">
                <span>{t("monitor.host")}</span><span>{t("monitor.status")}</span><span>CPU</span><span>{t("monitor.memory")}</span>
                <span>{t("monitor.download")}</span><span>{t("monitor.upload")}</span><span>{t("monitor.updated")}</span>
              </div>
            )}
            {panelHosts.map(host => <MonitorHostCard key={host.id} host={host} view={config.view} running={isRunning}
              state={hostStates[host.id]} intervalMs={config.intervalMs} onOpen={() => openDetail(host.id)}/>)}
          </div>
        )}
      </div>
      </div>

      {editor && (<>
          <div className="monitor-editor-resizer" onMouseDown={onEditorResizeMouseDown}/>
          <aside className="monitor-editor" style={{ width: editorWidth }}>
            <div className="monitor-editor-head">
              <strong>{editor.isNew ? t("monitor.createPanel") : t("monitor.editPanel")}</strong>
              <button onClick={() => setEditor(null)}>✕</button>
            </div>
            <label>{t("monitor.panelName")}
              <input className="hf-ctrl" value={editor.name} maxLength={80} onChange={event => setEditor({ ...editor, name: event.target.value })}/>
            </label>
            <div className="monitor-editor-hosts-title">{t("monitor.selectHosts", { n: editor.hostIds.size })}</div>
            <input className="hf-ctrl monitor-editor-search" value={editorSearch} onChange={event => setEditorSearch(event.target.value)}
              placeholder={t("monitor.search")}/>
            <div className="monitor-editor-hosts">
              <HostSelectionTree hosts={eligible} filter={editorSearch}
                emptyLabel={t(editorSearch.trim() ? "sftp.noMatchedHosts" : "monitor.noSshHosts")}
                canPick={host => getProtocol(host.protocol)?.id === "SSH"} selectedIds={editor.hostIds}
                onPick={host => {
                  const next = new Set(editor.hostIds);
                  next.has(host.id) ? next.delete(host.id) : next.add(host.id);
                  setEditor({ ...editor, hostIds: next });
                }}
                onPickMany={(items, selected) => {
                  const next = new Set(editor.hostIds);
                  for (const host of items) {
                    if (selected) next.add(host.id);
                    else next.delete(host.id);
                  }
                  setEditor({ ...editor, hostIds: next });
                }}/>
            </div>
            {editorError && <div className="monitor-editor-error">{editorError}</div>}
            <div className="monitor-editor-actions">
              {!editor.isNew && config.panels.length > 1 && <button className="danger" onClick={deletePanel}>{t("monitor.delete")}</button>}
              <span/>
              <button onClick={() => setEditor(null)}>{t("confirm.cancel")}</button>
              <button className="primary" onClick={saveEditor}>{t("host.dialog.save")}</button>
            </div>
          </aside>
      </>)}

      {detailHost && (
        <>
          <div className="monitor-editor-resizer" onMouseDown={onDetailResizeMouseDown}/>
          <aside className="monitor-detail-drawer" style={{ width: detailWidth }}>
            <div className="monitor-detail-head">
              <HostIcon/>
              <div className="monitor-detail-title">
                <strong>{detailHost.name || detailHost.host}</strong>
                <span>{detailHost.username ? `${detailHost.username}@` : ""}{detailHost.host}</span>
              </div>
              <span className={`monitor-state monitor-state--${detailStatus}`}><i/>{t(`monitor.status.${detailStatus}`)}</span>
              <button type="button" onClick={() => setDetailHostId(null)} aria-label={t("sys.close")} data-tooltip={t("sys.close")}>✕</button>
            </div>
            <div className="monitor-detail-body">
              {detailSessionId
                ? <SystemOverview sessionId={detailSessionId}/>
                : <div className="monitor-detail-empty">
                    <strong>{t(`monitor.status.${detailStatus}`)}</strong>
                    <span>{detailStatus === "error" ? detailRuntime?.error : detailStatus === "stopped" ? t("monitor.detailStopped") : t("monitor.detailConnecting")}</span>
                  </div>}
            </div>
          </aside>
        </>
      )}
    </div>
  );
}
