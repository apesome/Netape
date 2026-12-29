import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { invoke } from "@tauri-apps/api/core";
import type { Host } from "../types";
import { AiIcon, aiLabel } from "./AiCommon";
import { t as i18nT, useT } from "../i18n";

const IcCopy = () => <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="5" y="5" width="9" height="9" rx="1.5"/><path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 2 0 0 0 2 3.5v6A1.5 2 0 0 0 3.5 11H5"/></svg>;
const IcOk = () => <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 8l4 4 6-7"/></svg>;
const IcSearch = () => <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="6.5" cy="6.5" r="4"/><path d="M9.5 9.5l3.5 3.5"/></svg>;
const IcSystem = () => <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="1" y="1" width="14" height="10" rx="1.5"/><path d="M5 14h6M8 11v3"/><path d="M4 4h8M4 7h5"/></svg>;
const IcInfo = () => <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="8" cy="8" r="6.5"/><path d="M8 7.5v4M8 5.5v.5"/></svg>;

interface SysInfoData {
  hostname: string;
  user: string;
  ipAddr: string;
  osName: string;
  osVer: string;
  kernel: string;
  arch: string;
  cpuModel: string;
  cpuCores: string;
  memTotal: string;
  uptime: string;
}

function SysInfoPop({ info, password }: { info: SysInfoData; password: string }) {
  const [copied, setCopied] = useState<string | null>(null);
  const osLabel = [info.osName, info.osVer].filter(Boolean).join(" ");
  const cpuLabel = info.cpuCores
    ? `${info.cpuModel}${info.cpuModel ? ` · ${i18nT("stats.sysinfo.cpuCores", { n: info.cpuCores })}` : i18nT("stats.sysinfo.cpuCores", { n: info.cpuCores })}`
    : info.cpuModel;
  const rows = [
    ["hostname", i18nT("stats.sysinfo.hostname"), info.hostname],
    ["user", i18nT("stats.sysinfo.user"), info.user],
    ["ip", i18nT("stats.sysinfo.ip"), info.ipAddr],
    ["os", i18nT("stats.sysinfo.os"), osLabel],
    ["kernel", i18nT("stats.sysinfo.kernel"), info.kernel],
    ["arch", i18nT("stats.sysinfo.arch"), info.arch],
    ["cpu", i18nT("stats.sysinfo.cpu"), cpuLabel],
    ["mem", i18nT("stats.sysinfo.mem"), info.memTotal],
    ["uptime", i18nT("stats.sysinfo.uptime"), info.uptime],
  ].filter(([, , value]) => value) as [string, string, string][];

  const copy = async (key: string, text: string) => {
    if (!text) return;
    try {
      await writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied(current => current === key ? null : current), 1400);
    } catch { /**/ }
  };

  return (
    <div className="sbp sbp--sysinfo">
      <div className="sbp-title-row sbp-sysinfo-title-row">
        <div className="sbp-title">{i18nT("stats.sysinfo.title")}</div>
        <button className="sbp-copy-btn" type="button"
          onClick={() => void copy("all", [i18nT("stats.sysinfo.title"), ...rows.map(([, label, value]) => `${label}: ${value}`)].join("\n"))}
          data-tooltip={copied === "all" ? i18nT("stats.copied") : i18nT("stats.copySystemInfo")}
          aria-label={copied === "all" ? i18nT("stats.copied") : i18nT("stats.copySystemInfo")}>
          {copied === "all" ? <IcOk /> : <IcCopy />}
        </button>
      </div>
      {rows.map(([key, label, value]) => (
        <div key={key} className="sbp-si-row">
          <span className="sbp-si-key">{label}</span>
          <span className="sbp-si-val">{value}</span>
          {key === "ip" && (
            <button className="sbp-field-copy" type="button" onClick={() => void copy("ip", value)}
              data-tooltip={i18nT("stats.copyIp")} aria-label={i18nT("stats.copyIp")}>
              {copied === "ip" ? <IcOk /> : <IcCopy />}
            </button>
          )}
        </div>
      ))}
      <div className="sbp-password-divider"/>
      <div className="sbp-si-row sbp-si-row--password">
        <span className="sbp-si-key">{i18nT("stats.sysinfo.password")}</span>
        <span className="sbp-si-val sbp-password-value">{password ? "••••••••" : i18nT("stats.passwordUnset")}</span>
        {password && (
          <button className="sbp-field-copy" type="button" onClick={() => void copy("password", password)}
            data-tooltip={i18nT("stats.copyPassword")} aria-label={i18nT("stats.copyPassword")}>
            {copied === "password" ? <IcOk /> : <IcCopy />}
          </button>
        )}
      </div>
    </div>
  );
}

interface Props {
  sessionId?: string;
  host?: Host;
  onSystem?: () => void;
  systemOpen?: boolean;
  onAi?: () => void;
  aiOpen?: boolean;
  searchOpen?: boolean;
  searchQuery?: string;
  onSearchToggle?: () => void;
  onSearchQueryChange?: (query: string) => void;
  onFindNext?: (query: string) => void;
  onFindPrev?: (query: string) => void;
  onSearchClose?: () => void;
}

export default function ServerStatsBar({
  sessionId, host, onSystem, systemOpen, onAi, aiOpen,
  searchOpen, searchQuery, onSearchToggle, onSearchQueryChange, onFindNext, onFindPrev, onSearchClose,
}: Props) {
  useT();
  const [sysInfo, setSysInfo] = useState<SysInfoData | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [popPos, setPopPos] = useState({ right: 8, top: 34 });
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setSysInfo(null);
    setInfoOpen(false);
    if (!sessionId) return;
    let cancelled = false;
    invoke<SysInfoData>("ssh_sysinfo", { sessionId })
      .then(info => { if (!cancelled) setSysInfo(info); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [sessionId]);

  useEffect(() => {
    if (!infoOpen) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Element;
      if (!target.closest(".sb-info-pop") && !target.closest(".sb-info-trigger")) setInfoOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [infoOpen]);

  if (!host) return null;

  const toggleInfo = () => {
    if (!sysInfo || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    setPopPos({ right: Math.max(8, window.innerWidth - rect.right), top: rect.bottom + 6 });
    setInfoOpen(open => !open);
  };

  return (
    <>
      <div className="sb-bar sb-bar--collapsed">
        <div className="sb-tools">
          {searchOpen && (
            <div className="sb-search" onMouseDown={event => event.stopPropagation()}>
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, opacity: 0.5 }}>
                <circle cx="6.5" cy="6.5" r="4"/><path d="M9.5 9.5l3.5 3.5"/>
              </svg>
              <input className="sb-search-input" value={searchQuery ?? ""} placeholder={i18nT("stats.searchPlaceholder")} autoFocus
                onChange={event => {
                  const query = event.target.value;
                  onSearchQueryChange?.(query);
                  if (query) onFindNext?.(query);
                }}
                onKeyDown={event => {
                  if (event.key === "Enter") { event.preventDefault(); event.shiftKey ? onFindPrev?.(searchQuery ?? "") : onFindNext?.(searchQuery ?? ""); }
                  if (event.key === "Escape") onSearchClose?.();
                }}/>
              <button className="sb-action" onClick={() => onFindPrev?.(searchQuery ?? "")} data-tooltip={i18nT("stats.prevResult")}>
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 10l4-4 4 4"/></svg>
              </button>
              <button className="sb-action" onClick={() => onFindNext?.(searchQuery ?? "")} data-tooltip={i18nT("stats.nextResult")}>
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 6l4 4 4-4"/></svg>
              </button>
              <button type="button" className="sb-action" onClick={onSearchClose} aria-label={i18nT("term.findClose")} data-tooltip={i18nT("term.findClose")}>✕</button>
            </div>
          )}
          <div className="sb-right">
            {onSearchToggle && (
              <button className={`sb-action${searchOpen ? " sb-action--active" : ""}`} onClick={onSearchToggle}
                aria-label={i18nT("stats.search")} data-tooltip={i18nT("stats.search")}><IcSearch/></button>
            )}
            {onSystem && (
              <button className={`sb-action${systemOpen ? " sb-action--active" : ""}`} onClick={onSystem}
                aria-label={i18nT("stats.system")} data-tooltip={i18nT("stats.system")}><IcSystem/></button>
            )}
            {onAi && (
              <button type="button" className={`sb-action${aiOpen ? " sb-action--active" : ""}`} onClick={onAi}
                aria-label={aiLabel("AI 助手", "AI assistant")} data-tooltip={aiLabel("AI 助手", "AI assistant")}><AiIcon/></button>
            )}
            <button ref={triggerRef} type="button" className={`sb-action sb-info-trigger${infoOpen ? " sb-action--active" : ""}`}
              disabled={!sysInfo} onClick={toggleInfo} aria-label={i18nT("stats.sysinfo.title")} data-tooltip={i18nT("stats.sysinfo.title")}><IcInfo/></button>
          </div>
        </div>
      </div>
      {infoOpen && sysInfo && createPortal(
        <div className="sbp-fixed sb-info-pop" style={{ right: popPos.right, top: popPos.top }}>
          <SysInfoPop info={sysInfo} password={host.authentication.password || ""}/>
        </div>,
        document.body,
      )}
    </>
  );
}
