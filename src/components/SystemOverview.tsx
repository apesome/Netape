import { useState } from "react";
import { useServerStats } from "../hooks/useServerStats";
import { t, useT } from "../i18n";

export interface Series {
  values: number[];
  color: string;
  fill?: boolean;
}

function formatSpeed(bytes: number): string {
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(1)} GB/s`;
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB/s`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB/s`;
  return `${Math.round(bytes)} B/s`;
}

function formatMemory(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

export function TrendChart({ series, maxValue }: { series: Series[]; maxValue?: number }) {
  const width = 320;
  const height = 92;
  const count = Math.max(0, ...series.map(item => item.values.length));
  const rawMax = maxValue ?? Math.max(1, ...series.flatMap(item => item.values));
  const top = maxValue ?? rawMax * 1.15;
  const points = series.map(item => item.values.map((value, index) => ({
    x: count <= 1 ? 0 : index / (count - 1) * width,
    y: height - Math.min(1, Math.max(0, value / top)) * height,
  })));

  return (
    <svg className="sys-trend-chart" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      {[0.25, 0.5, 0.75].map(ratio => (
        <line key={ratio} x1="0" x2={width} y1={height * ratio} y2={height * ratio}
          stroke="var(--border)" strokeWidth="1" vectorEffect="non-scaling-stroke"/>
      ))}
      {series.map((item, seriesIndex) => {
        const coords = points[seriesIndex];
        if (!coords.length) return null;
        const line = coords.map((point, index) =>
          `${index === 0 ? "M" : "L"}${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(" ");
        const area = `${line} L${coords[coords.length - 1].x.toFixed(2)} ${height} L${coords[0].x.toFixed(2)} ${height} Z`;
        return (
          <g key={seriesIndex}>
            {item.fill && coords.length > 1 && <path d={area} fill={item.color} opacity="0.10"/>}
            <path d={line} fill="none" stroke={item.color} strokeWidth="1.8"
              strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>
            {coords.length === 1 && <circle cx={coords[0].x} cy={coords[0].y} r="2.4" fill={item.color}/>}
          </g>
        );
      })}
    </svg>
  );
}

export default function SystemOverview({ sessionId }: { sessionId?: string }) {
  useT();
  const [intervalMs, setIntervalMs] = useState(2000);
  const stats = useServerStats(sessionId, true, intervalMs);

  if (!stats || !stats.sampleAt) {
    return (
      <div className="sys-overview-empty">
        <span className="sys-overview-spinner"/>
        <span>{t("sys.overview.waiting")}</span>
      </div>
    );
  }

  const recent = stats.history.slice(-180);
  const memPct = stats.memTotal > 0 ? stats.memUsed / stats.memTotal * 100 : 0;
  const networkMax = Math.max(1024, ...recent.flatMap(point => [point.rx, point.tx]));
  const usedPct = stats.memTotal > 0 ? stats.memUsed / stats.memTotal * 100 : 0;
  const buffersPct = stats.memTotal > 0 ? stats.memBuffers / stats.memTotal * 100 : 0;
  const cachedPct = stats.memTotal > 0 ? stats.memCached / stats.memTotal * 100 : 0;
  const freePct = Math.max(0, 100 - usedPct - buffersPct - cachedPct);

  return (
    <div className="sys-overview">
      <div className="sys-overview-meta">
        <span className="sys-overview-live"><i/>{t("sys.overview.live")}</span>
        <span>{t("sys.overview.samples", { n: stats.history.length })}</span>
        {stats.latency >= 0 && <span>{t("stats.net.latency", { val: `${stats.latency} ms` })}</span>}
        <div className="sys-overview-intervals">
          {[2000, 5000, 10000].map(ms => (
            <button key={ms} className={intervalMs === ms ? "active" : ""} onClick={() => setIntervalMs(ms)}>
              {ms / 1000}s
            </button>
          ))}
        </div>
      </div>

      <div className="sys-monitor-grid">
        <section className="sys-monitor-card">
          <div className="sys-monitor-head">
            <span>{t("sys.overview.cpu")}</span>
            <strong style={{ color: stats.cpu >= 85 ? "var(--clr-red)" : "var(--accent)" }}>{stats.cpu}%</strong>
          </div>
          <TrendChart series={[{ values: recent.map(point => point.cpu), color: "var(--accent)", fill: true }]} maxValue={100}/>
          <div className="sys-monitor-foot">{t("sys.overview.coresSummary", { n: stats.cpuCores })}</div>
        </section>

        <section className="sys-monitor-card">
          <div className="sys-monitor-head">
            <span>{t("sys.overview.memory")}</span>
            <strong style={{ color: memPct >= 85 ? "var(--clr-red)" : "var(--clr-green)" }}>{memPct.toFixed(1)}%</strong>
          </div>
          <TrendChart series={[{ values: recent.map(point => point.memory), color: "var(--clr-green)", fill: true }]} maxValue={100}/>
          <div className="sys-monitor-foot">{formatMemory(stats.memUsed)} / {formatMemory(stats.memTotal)}</div>
        </section>

        <section className="sys-monitor-card sys-monitor-card--wide">
          <div className="sys-monitor-head">
            <span>{t("sys.overview.network")}</span>
            <span className="sys-net-legend">
              <i className="rx"/>{t("sys.overview.download")} {formatSpeed(stats.netRx)}
              <i className="tx"/>{t("sys.overview.upload")} {formatSpeed(stats.netTx)}
            </span>
          </div>
          <TrendChart maxValue={networkMax} series={[
            { values: recent.map(point => point.rx), color: "var(--clr-green)" },
            { values: recent.map(point => point.tx), color: "var(--accent)" },
          ]}/>
        </section>
      </div>

      <section className="sys-monitor-section">
        <div className="sys-monitor-section-title">{t("sys.overview.cores")}</div>
        <div className="sys-core-grid">
          {stats.cpuPerCore.map((value, index) => (
            <div className="sys-core-item" key={index}>
              <span>C{index}</span>
              <div className="sys-core-track">
                <i style={{ width: `${Math.min(100, Math.max(0, value))}%`,
                  background: value >= 85 ? "var(--clr-red)" : value >= 70 ? "var(--clr-yellow)" : "var(--clr-green)" }}/>
              </div>
              <b>{Math.round(value)}%</b>
            </div>
          ))}
        </div>
      </section>

      <section className="sys-monitor-section">
        <div className="sys-monitor-section-title">{t("sys.overview.memoryDetail")}</div>
        <div className="sys-memory-stack">
          <i style={{ width: `${usedPct}%`, background: "var(--clr-green)" }}/>
          <i style={{ width: `${buffersPct}%`, background: "var(--accent)" }}/>
          <i style={{ width: `${cachedPct}%`, background: "var(--clr-yellow)" }}/>
          <i style={{ width: `${freePct}%`, background: "var(--border)" }}/>
        </div>
        <div className="sys-memory-legend">
          <span><i style={{ background: "var(--clr-green)" }}/>{t("stats.mem.used")} {formatMemory(stats.memUsed)}</span>
          <span><i style={{ background: "var(--accent)" }}/>{t("stats.mem.buffers")} {formatMemory(stats.memBuffers)}</span>
          <span><i style={{ background: "var(--clr-yellow)" }}/>{t("stats.mem.cached")} {formatMemory(stats.memCached)}</span>
          <span><i style={{ background: "var(--border2)" }}/>{t("stats.mem.free")} {formatMemory(stats.memFree)}</span>
        </div>
      </section>

      <section className="sys-monitor-section">
        <div className="sys-monitor-section-title">{t("sys.overview.disks")}</div>
        {stats.disks.length === 0
          ? <div className="sys-overview-empty-inline">{t(stats.diskUnavailable ? "stats.disk.unavailable" : "stats.disk.empty")}</div>
          : stats.disks.map(disk => (
            <div className="sys-disk-row" key={disk.mount}>
              <span className="sys-disk-mount" title={disk.mount}>{disk.mount}</span>
              <div className="sys-res-track"><i style={{ width: `${Math.min(100, disk.pct)}%`,
                background: disk.pct >= 90 ? "var(--clr-red)" : disk.pct >= 80 ? "var(--clr-yellow)" : "var(--accent)" }}/></div>
              <b>{disk.pct}%</b>
              <small>{disk.used.toFixed(0)}/{disk.total.toFixed(0)} G</small>
            </div>
          ))}
      </section>

      <section className="sys-monitor-section">
        <div className="sys-monitor-section-title">{t("sys.overview.processes")}</div>
        {stats.topProcs.length === 0
          ? <div className="sys-overview-empty-inline">{t("sys.overview.noProcesses")}</div>
          : stats.topProcs.slice(0, 8).map(proc => (
            <div className="sys-overview-proc" key={proc.pid}>
              <span className="sys-overview-proc-name" title={proc.cmd}>{proc.cmd}</span>
              <span className="sys-overview-proc-pid">PID {proc.pid}</span>
              <div className="sys-res-track"><i style={{ width: `${Math.min(100, proc.memPct * 4)}%`, background: "var(--accent)" }}/></div>
              <b>{proc.memPct.toFixed(1)}%</b>
            </div>
          ))}
      </section>
    </div>
  );
}
