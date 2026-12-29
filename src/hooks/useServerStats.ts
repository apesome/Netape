import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

// ── Raw data from Rust (cumulative counters) ──────────────────────────────────
export interface DiskStat { mount: string; used: number; total: number; pct: number; }
interface RawNetIface { name: string; rx: number; tx: number; }
export interface ProcessInfo { pid: string; memPct: number; cmd: string; }
export interface StatsHistoryPoint {
  at: number;
  cpu: number;
  memory: number;
  rx: number;
  tx: number;
}
interface RawServerStats {
  cpuCores:   number;
  cpuTotal:   number;
  cpuIdle:    number;
  cpuPct:     number;
  cpuPerCore: [number, number][];
  memTotal:   number;
  memFree:    number;
  memBuffers: number;
  memCached:  number;
  swapTotal:  number;
  swapFree:   number;
  netIfaces:  RawNetIface[];
  topProcs:   ProcessInfo[];
  ts:         number;
}

// ── Computed stats exposed to the UI ──────────────────────────────────────────
export interface NetIfaceStat { name: string; rxSpeed: number; txSpeed: number; }
export interface ServerStats {
  cpu:        number;
  cpuCores:   number;
  cpuPerCore: number[];
  memTotal:   number;
  memUsed:    number;
  memFree:    number;
  memBuffers: number;
  memCached:  number;
  swapTotal:  number;
  swapUsed:   number;
  disks:      DiskStat[];
  diskUnavailable: boolean;
  netRx:      number;
  netTx:      number;
  netIfaces:  NetIfaceStat[];
  topProcs:   ProcessInfo[];
  latency:    number;
  history:    StatsHistoryPoint[];
  sampleAt:   number;
}


function computeStats(
  cur:     RawServerStats,
  prev:    RawServerStats | null,
  latency: number,
): Omit<ServerStats, "disks" | "diskUnavailable" | "history" | "sampleAt"> {
  let cpu = cur.cpuPct;
  let cpuPerCore: number[] = [];

  if (cur.cpuTotal > 0 && prev) {
    const dt = cur.cpuTotal - prev.cpuTotal;
    const di = cur.cpuIdle  - prev.cpuIdle;
    if (dt > 0) cpu = Math.max(0, Math.min(100, 100 - (di / dt * 100)));
    cpuPerCore = cur.cpuPerCore.map(([total, idle], i) => {
      const p = prev.cpuPerCore[i];
      if (!p) return 0;
      const dt2 = total - p[0];
      if (dt2 <= 0) return 0;
      return Math.max(0, Math.min(100, 100 - ((idle - p[1]) / dt2 * 100)));
    });
  } else if (cur.cpuPerCore.length === 0) {
    cpuPerCore = Array<number>(cur.cpuCores).fill(cpu);
  }

  const memUsed = Math.max(0, cur.memTotal - cur.memFree - cur.memBuffers - cur.memCached);
  const dtSec   = prev ? Math.max(0.5, (cur.ts - prev.ts) / 1000) : 1;

  let netRx = 0, netTx = 0;
  const netIfaces: NetIfaceStat[] = cur.netIfaces.map((iface) => {
    const p = prev?.netIfaces.find((x) => x.name === iface.name);
    const rxSpeed = p && iface.rx >= p.rx ? (iface.rx - p.rx) / dtSec : 0;
    const txSpeed = p && iface.tx >= p.tx ? (iface.tx - p.tx) / dtSec : 0;
    netRx += rxSpeed; netTx += txSpeed;
    return { name: iface.name, rxSpeed, txSpeed };
  });

  return {
    cpu: Math.round(cpu), cpuCores: cur.cpuCores, cpuPerCore,
    memTotal: cur.memTotal, memUsed, memFree: cur.memFree,
    memBuffers: cur.memBuffers, memCached: cur.memCached,
    swapTotal: cur.swapTotal, swapUsed: Math.max(0, cur.swapTotal - cur.swapFree),
    netRx, netTx, netIfaces,
    topProcs: cur.topProcs ?? [],
    latency,
  };
}

export function useServerStats(
  sessionId:  string | undefined,
  enabled  = true,
  intervalMs = 5000,
): ServerStats | null {
  const [stats, setStats] = useState<(ReturnType<typeof computeStats> & {
    sessionId: string;
    history: StatsHistoryPoint[];
    sampleAt: number;
  }) | null>(null);
  const [disk, setDisk] = useState<{ sessionId: string; values: DiskStat[]; unavailable: boolean } | null>(null);

  useEffect(() => {
    if (!sessionId || !enabled) return;
    let stopped = false;
    let previous: RawServerStats | null = null;
    let coreTimer: ReturnType<typeof setTimeout>;
    let diskTimer: ReturnType<typeof setTimeout>;
    let pingTimer: ReturnType<typeof setTimeout>;
    let latency = -1;
    let history: StatsHistoryPoint[] = [];

    const pollCore = async () => {
      try {
        const snapshot = await invoke<RawServerStats>("ssh_server_stats", { sessionId });
        if (stopped) return;
        const computed = computeStats(snapshot, previous, latency);
        const at = Date.now();
        history = [
          ...history,
          {
            at,
            cpu: computed.cpu,
            memory: computed.memTotal > 0 ? computed.memUsed / computed.memTotal * 100 : 0,
            rx: computed.netRx,
            tx: computed.netTx,
          },
        ].filter(point => at - point.at <= 30 * 60_000).slice(-900);
        setStats({ ...computed, sessionId, history, sampleAt: at });
        previous = snapshot;
      } catch {
        // Keep the last snapshot and try again on the same connection.
      } finally {
        if (!stopped) coreTimer = setTimeout(pollCore, intervalMs);
      }
    };
    const pollDisks = async () => {
      try {
        const values = await invoke<DiskStat[]>("ssh_disk_stats", { sessionId });
        if (!stopped) setDisk({ sessionId, values, unavailable: false });
      } catch {
        if (!stopped) setDisk({ sessionId, values: [], unavailable: true });
      } finally {
        if (!stopped) diskTimer = setTimeout(pollDisks, 30000);
      }
    };
    const pollPing = async () => {
      const started = performance.now();
      try {
        await invoke("ssh_ping", { sessionId });
        latency = Math.round(performance.now() - started);
      } catch {
        latency = -1;
      } finally {
        if (!stopped) {
          setStats(current => current?.sessionId === sessionId ? { ...current, latency } : current);
          pingTimer = setTimeout(pollPing, intervalMs);
        }
      }
    };

    coreTimer = setTimeout(pollCore, 1200);
    diskTimer = setTimeout(pollDisks, 1200);
    pingTimer = setTimeout(pollPing, 1200);
    return () => {
      stopped = true;
      clearTimeout(coreTimer);
      clearTimeout(diskTimer);
      clearTimeout(pingTimer);
    };
  }, [sessionId, enabled, intervalMs]);

  if (!stats || stats.sessionId !== sessionId) return null;
  const currentDisk = disk?.sessionId === sessionId ? disk : null;
  return { ...stats, disks: currentDisk?.values ?? [], diskUnavailable: currentDisk?.unavailable ?? false };
}
