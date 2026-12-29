import { useState, useEffect, useCallback, useRef, lazy, Suspense, Fragment } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { windowReady } from "./windowInit";
import { loadTreeExpanded } from "./store/treeStore";
import { loadRecentHosts, recordRecentHost } from "./store/recentHosts";

import Sidebar from "./components/Sidebar";
import { SidebarPanelIcon, TerminalWindowIcon } from "./components/icons";
import TerminalView from "./components/TerminalView";
import SshTerminalView from "./components/SshTerminalView";
import ServerStatsBar from "./components/ServerStatsBar";
import SystemSidebar from "./components/SystemSidebar";
import SshConnectingOverlay from "./components/SshConnectingOverlay";
import SftpView from "./components/SftpView";
import MonitorWorkspace from "./components/MonitorWorkspace";
import WelcomeTab from "./components/WelcomeTab";
import HostDialog from "./components/HostDialog";
import NameDialog from "./components/NameDialog";
import TabContextMenu, { type TabAction } from "./components/TabContextMenu";
import TerminalProperties from "./components/TerminalProperties";
const AiPanel = lazy(() => import("./components/AiPanel"));
import { AiIcon, aiLabel } from "./components/AiCommon";
import type { TerminalApi } from "./ai";
import { updateRightDrawer, type RightDrawer, type RightDrawers } from "./rightDrawer";
import NewGroupDialog from "./components/NewGroupDialog";
import NewTerminalDialog from "./components/NewTerminalDialog";
import PaneSendBar from "./components/PaneSendBar";
import DrawerControls, { type DrawerSide } from "./components/DrawerControls";
import KeyboardInteractiveDialog from "./components/KeyboardInteractiveDialog";
import SshHostKeyDialog from "./components/SshHostKeyDialog";
import { loadShortcuts, matchesShortcut, type Shortcut } from "./appShortcuts";
import SettingsDialog, { type SettingsSection } from "./components/SettingsDialog";
import NoteDialog from "./components/NoteDialog";
import GlobalTooltip from "./components/Tooltip";
import GlobalToast, { toast } from "./components/Toast";
import ConfirmDialog, { useConfirm } from "./components/ConfirmDialog";
import { DEFAULT_SERIAL_SETTINGS, type Host, type TerminalSettings, type SftpSettings, type KeywordHighlight } from "./types";
import { getProtocol, setInstalledPluginProtocols, useAvailableProtocols, type TerminalTransport } from "./protocols";
import { resolveHostProtocol } from "./hostProtocolFilter";
import { setLang, t as i18nT, useT } from "./i18n";
import { startBackgroundAppUpdates } from "./appUpdater";

// ---------------------------------------------------------------------------
// Tab model
// ---------------------------------------------------------------------------

type TabKind = "welcome" | "local" | "ssh" | "sftp" | "monitor";
type SplitDirection = "H" | "V"; // H = two columns, V = two rows
const MAX_TERMINAL_PANES = 9;

interface Tab {
  id: string;
  kind: TabKind;
  title: string;
  titleKey?: string;
  pinned?: boolean;      // cannot be closed; rendered in fixed right slot
  sessionId?: string;
  protocol?: string;
  host?: Host;           // for reconnect
  sshError?: string;     // non-empty = connection failed
  sshCompleting?: boolean; // connection succeeded, animating to 100% before switching
  disconnected?: boolean;  // session dropped after a successful connect
  transport?: TerminalTransport; // for "ssh"-kind tabs: which backend transport
  terminalGeneration?: number;
  restored?: boolean;
  split?: { parentId: string; direction: SplitDirection };
}

const canSplitTab = (tab: Tab | undefined) => !!tab && !tab.split && (
  tab.kind === "local" || (tab.kind === "ssh" && !!tab.host && tab.transport !== "serial")
);

const canSplitHost = (host: Host) => {
  const plan = getProtocol(host.protocol)?.tab;
  return plan?.kind === "local" || (plan?.kind === "ssh" && plan.transport !== "serial");
};

const uid = () => `tab-${crypto.randomUUID()}`;
const WELCOME_ID  = "welcome";
const SFTP_PIN_ID = "sftp-pinned";
const MONITOR_TAB_ID = "monitor-pinned";

const translatedTabTitle = (tab: Tab, translate: typeof import("./i18n").t) =>
  tab.titleKey ? translate(tab.titleKey) : tab.title;

const dispatchInputEvent = (el: HTMLInputElement | HTMLTextAreaElement) => {
  el.dispatchEvent(new Event("input", { bubbles: true }));
};

const handleEditableShortcut = async (e: KeyboardEvent, target: HTMLElement) => {
  const key = e.key.toLowerCase();
  const isInput =
    target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;

  if ((e.metaKey || e.ctrlKey) && key === "a") {
    e.preventDefault();
    if (isInput) target.select();
    else document.execCommand("selectAll");
    return;
  }

  if ((e.metaKey || e.ctrlKey) && key === "c") {
    e.preventDefault();
    if (isInput) {
      const start = target.selectionStart ?? 0;
      const end = target.selectionEnd ?? start;
      await writeText(target.value.slice(start, end));
    } else {
      document.execCommand("copy");
    }
    return;
  }

  if ((e.metaKey || e.ctrlKey) && key === "x") {
    e.preventDefault();
    if (isInput) {
      const start = target.selectionStart ?? 0;
      const end = target.selectionEnd ?? start;
      await writeText(target.value.slice(start, end));
      target.setRangeText("", start, end, "start");
      dispatchInputEvent(target);
    } else {
      document.execCommand("cut");
    }
    return;
  }

  if ((e.metaKey || e.ctrlKey) && key === "v") {
    e.preventDefault();
    if (isInput) {
      const text = await readText();
      const start = target.selectionStart ?? 0;
      const end = target.selectionEnd ?? start;
      target.setRangeText(text, start, end, "end");
      dispatchInputEvent(target);
    } else {
      document.execCommand("paste");
    }
    return;
  }

  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && key === "z") {
    e.preventDefault();
    document.execCommand("undo");
    return;
  }

  if ((e.metaKey || e.ctrlKey) && e.shiftKey && key === "z") {
    e.preventDefault();
    document.execCommand("redo");
  }
};


// ── Toolbar SVG icons (stroke-based, transparent background) ─────────────

const TbNote = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 6V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-6"/>
    <path d="M7 7h5M7 11h3"/>
    <path d="m12 16 .8-4.4 5.3-5.3a2.5 2.5 0 0 1 3.6 3.5l-5.3 5.3L12 16Zm4.6-8.2 3.6 3.5" strokeWidth="2.3" fill="var(--panel)"/>
  </svg>
);
const TbSftp = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 10.5V3M2.5 5.5L5 3L7.5 5.5"/><path d="M11 5.5V13M8.5 10.5L11 13L13.5 10.5"/>
  </svg>
);
const TbMonitor = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <rect x="1.5" y="2" width="13" height="9" rx="1.5"/><path d="M5 14h6M8 11v3"/>
    <path d="M4 8.2l2.2-2.2 1.7 1.5 2.8-2.8"/>
  </svg>
);
const TbSettings = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
    <path fillRule="evenodd" clipRule="evenodd" d="M3.22655 4.36961C2.92233 4.76924 2.66735 5.20781 2.47037 5.67626L3.30992 7.0943C3.6406 7.65283 3.6406 8.34718 3.30992 8.9057L2.47037 10.3237C2.66736 10.7922 2.92233 11.2308 3.22656 11.6304L4.87261 11.6124C5.52165 11.6053 6.12297 11.9524 6.44133 12.5181L7.24899 13.953C7.49593 13.984 7.74792 14 8.00408 14C8.2602 14 8.51214 13.984 8.75904 13.9531L9.56671 12.5181C9.88507 11.9524 10.4864 11.6053 11.1354 11.6124L12.7816 11.6304C13.0858 11.2308 13.3408 10.7923 13.5377 10.3239L12.6981 8.9057C12.3674 8.34718 12.3674 7.65283 12.6981 7.0943L13.5377 5.67613C13.3408 5.20773 13.0858 4.76921 12.7816 4.36961L11.1354 4.38764C10.4864 4.39475 9.88507 4.04758 9.56671 3.48194L8.75904 2.04693C8.51214 2.01599 8.2602 2 8.00408 2C7.74792 2 7.49594 2.016 7.24899 2.04695L6.44133 3.48194C6.12297 4.04758 5.52165 4.39475 4.87261 4.38764L3.22655 4.36961ZM10.655 8.00001C10.655 9.46412 9.46811 10.651 8.004 10.651C6.5399 10.651 5.353 9.46412 5.353 8.00001C5.353 6.53591 6.5399 5.34902 8.004 5.34902C9.46811 5.34902 10.655 6.53591 10.655 8.00001ZM4.88356 3.3877C5.16752 3.39081 5.4306 3.23892 5.56988 2.99146L6.43817 1.44875C6.54914 1.25159 6.7401 1.1101 6.96387 1.07676C7.30327 1.0262 7.65062 1 8.00408 1C8.3575 1 8.7048 1.02619 9.04414 1.07674C9.26792 1.11007 9.45889 1.25157 9.56986 1.44873L10.4382 2.99146C10.5774 3.23892 10.8405 3.39081 11.1245 3.3877L12.8938 3.36832C13.1196 3.36585 13.3372 3.46012 13.4781 3.63661C13.9099 4.17766 14.2632 4.78416 14.5207 5.43884C14.6034 5.6491 14.5763 5.88489 14.4612 6.07931L13.5586 7.60376C13.4139 7.84811 13.4139 8.15189 13.5586 8.39625L14.4612 9.92069C14.5763 10.1151 14.6034 10.3509 14.5207 10.5612C14.2632 11.2158 13.9099 11.8223 13.4781 12.3634C13.3372 12.5399 13.1196 12.6342 12.8938 12.6317L11.1245 12.6123C10.8405 12.6092 10.5774 12.7611 10.4382 13.0085L9.56986 14.5513C9.45889 14.7484 9.26792 14.8899 9.04414 14.9233C8.7048 14.9738 8.3575 15 8.00408 15C7.65062 15 7.30327 14.9738 6.96387 14.9232C6.7401 14.8899 6.54914 14.7484 6.43817 14.5512L5.56988 13.0085C5.4306 12.7611 5.16752 12.6092 4.88356 12.6123L3.1144 12.6317C2.8886 12.6342 2.67096 12.5399 2.5301 12.3634C2.09822 11.8223 1.74489 11.2158 1.48738 10.561C1.40469 10.3508 1.43184 10.115 1.54695 9.92057L2.44942 8.39625C2.5941 8.15189 2.5941 7.84811 2.44942 7.60376L1.54695 6.07944C1.43184 5.88502 1.40469 5.64924 1.48738 5.43898C1.74489 4.78425 2.09822 4.1777 2.53009 3.63661C2.67096 3.46012 2.8886 3.36585 3.1144 3.36832L4.88356 3.3877ZM9.655 8.00001C9.655 8.91183 8.91582 9.65101 8.004 9.65101C7.09218 9.65101 6.353 8.91183 6.353 8.00001C6.353 7.08819 7.09218 6.34902 8.004 6.34902C8.91582 6.34902 9.655 7.08819 9.655 8.00001Z"/>
  </svg>
);

// Window control SVG icons — stroke-based, same style as toolbar icons
const WcMin = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
    <line x1="3.5" y1="8" x2="12.5" y2="8"/>
  </svg>
);
const WcMax = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="3" width="10" height="10" rx="1.5"/>
  </svg>
);
const WcRestore = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    {/* Back rect: only top + right edges visible above the front rect */}
    <path d="M5.5 4a1.5 1.5 0 0 1 1.5-1.5h4.5a1.5 1.5 0 0 1 1.5 1.5v5.5"/>
    {/* Front rect */}
    <rect x="2.5" y="5.5" width="7.5" height="7.5" rx="1.5"/>
  </svg>
);
const WcClose = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
    <line x1="4" y1="4" x2="12" y2="12"/>
    <line x1="12" y1="4" x2="4" y2="12"/>
  </svg>
);

// Tab SFTP icon: transfer arrows
const TabSftpIcon = () => (
  <svg width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 8.5V2M2 4L4 2L6 4"/><path d="M9 4.5V11M7 9L9 11L11 9"/>
  </svg>
);

interface ToolAction {
  id: string;
  icon: React.ReactNode;
  title: string;
  disabled?: boolean;
  toggle?: boolean;
}

type TerminalAPI = TerminalApi;

const DEFAULT_TERM_SETTINGS: TerminalSettings = {
  font: "",
  fallbackFont: "",
  fontSize: 14,
  maxRows: 5000,
  startupLogs: false,
  cursorBlink: true,
  cursorStyle: "block",
  selectCopy: false,
  rightClick: "Menu",
  hyperlink: true,
  localShell: "",
  autoReconnect: false,
};

const DEFAULT_SFTP_SETTINGS: SftpSettings = {
  doubleClick:   "Transfer",
  editCommand:   "",
  preserveMtime: true,
  pinTab:        false,
  defaultDir:    "",
  clearDone:     false,
};

// ---------------------------------------------------------------------------
// Sysbar drag-resize handle
// ---------------------------------------------------------------------------

function SysbarResizer({
  sysbarWidth,
  onWidthChange,
  side,
}: {
  sysbarWidth: number;
  onWidthChange: (w: number) => void;
  side: DrawerSide;
}) {
  const [dragging, setDragging] = useState(false);

  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sysbarWidth;
    setDragging(true);

    const onMove = (ev: MouseEvent) => {
      const delta = side === "left" ? ev.clientX - startX : startX - ev.clientX;
      onWidthChange(Math.max(360, Math.min(960, startW + delta)));
    };
    const onUp = () => {
      setDragging(false);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  return (
    <div
      className={`sysbar-resizer${dragging ? " sysbar-resizer--active" : ""}`}
      onMouseDown={onMouseDown}
    />
  );
}

// ---------------------------------------------------------------------------
// Note drawer drag-resize handle
// ---------------------------------------------------------------------------

function NoteDrawerResizer({
  width,
  onWidthChange,
  side,
}: {
  width: number;
  onWidthChange: (w: number) => void;
  side: DrawerSide;
}) {
  const [dragging, setDragging] = useState(false);

  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    setDragging(true);

    const onMove = (ev: MouseEvent) => {
      const delta = side === "left" ? ev.clientX - startX : startX - ev.clientX;
      onWidthChange(Math.max(320, Math.min(900, startW + delta)));
    };
    const onUp = () => {
      setDragging(false);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  return (
    <div
      className={`note-drawer-resizer${dragging ? " note-drawer-resizer--active" : ""}`}
      onMouseDown={onMouseDown}
    />
  );
}

function HostDrawerResizer({
  width,
  onWidthChange,
  side,
}: {
  width: number;
  onWidthChange: (w: number) => void;
  side: DrawerSide;
}) {
  const [dragging, setDragging] = useState(false);

  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    setDragging(true);

    const onMove = (ev: MouseEvent) => {
      const delta = side === "left" ? ev.clientX - startX : startX - ev.clientX;
      onWidthChange(Math.max(360, Math.min(960, startW + delta)));
    };
    const onUp = () => {
      setDragging(false);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  return (
    <div
      className={`host-drawer-resizer${dragging ? " host-drawer-resizer--active" : ""}`}
      onMouseDown={onMouseDown}
    />
  );
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

export default function App() {
  const t = useT();
  const appWindow = getCurrentWindow();
  const isMac = /mac/i.test(navigator.platform || navigator.userAgent || "");
  const macRestoreInFlightRef = useRef(false);
  const macExpandedRef = useRef(false);
  const macExpandedTimerRef = useRef<number | null>(null);
  const macSuppressExpandedUntilRef = useRef(0);

  // Tab bar — refs & state (effects registered after activeId below)
  const tabsScrollRef   = useRef<HTMLDivElement>(null);
  const dropdownBtnRef  = useRef<HTMLButtonElement>(null);
  const dropdownPanelRef = useRef<HTMLDivElement>(null);
  const dragTabId       = useRef<string | null>(null);

  const [hasOverflow,   setHasOverflow]   = useState(false);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight,setCanScrollRight]= useState(false);
  const [hiddenTabIds,  setHiddenTabIds]  = useState<Set<string>>(new Set());
  const [dropdownOpen,  setDropdownOpen]  = useState(false);
  const [dropdownPos,   setDropdownPos]   = useState({ top: 0, right: 0 });
  const [dragOverId,    setDragOverId]    = useState<string | null>(null);
  const [dragSrcId,     setDragSrcId]     = useState<string | null>(null);

  const { confirmState, confirm, handleOk, handleCancel } = useConfirm();

  const updateTabScroll = useCallback(() => {
    const el = tabsScrollRef.current;
    if (!el) return;
    const { scrollLeft, clientWidth, scrollWidth } = el;

    setCanScrollLeft(scrollLeft > 0);
    setCanScrollRight(scrollLeft + clientWidth < scrollWidth - 1);

    // Measure only .tab elements (not .tab-add) to avoid circular dependency.
    let totalTabW = 0;
    el.querySelectorAll<HTMLElement>(".tab").forEach(t => { totalTabW += t.offsetWidth; });
    setHasOverflow(totalTabW > clientWidth);

    const hidden = new Set<string>();
    el.querySelectorAll<HTMLElement>("[data-tabid]").forEach(tabEl => {
      const l = tabEl.offsetLeft;
      const r = l + tabEl.offsetWidth;
      if (r <= scrollLeft + 4 || l >= scrollLeft + clientWidth - 4)
        hidden.add(tabEl.dataset.tabid!);
    });
    setHiddenTabIds(hidden);
  }, []);

  const onTabsWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    tabsScrollRef.current?.scrollBy({ left: e.deltaY || e.deltaX, behavior: "auto" });
  };

  const openTabDropdown = () => {
    const rect = dropdownBtnRef.current?.getBoundingClientRect();
    if (rect) setDropdownPos({ top: rect.bottom + 2, right: window.innerWidth - rect.right });
    setDropdownOpen(o => !o);
  };

  // Pointer-based tab drag with ghost element for visual feedback
  const startTabDrag = useCallback((e: React.PointerEvent, tabId: string) => {
    if (e.button !== 0) return;
    if (tabId === WELCOME_ID) return;
    // Ignore clicks on buttons inside the tab (e.g. close ×) — they handle their own events.
    // Also: calling preventDefault() on pointerdown suppresses mousedown per spec,
    // so we must not call it for button targets.
    if ((e.target as Element).closest("button")) return;
    dragTabId.current = tabId;
    setDragSrcId(tabId);

    e.preventDefault(); // prevent text-selection / native drag on tab body only

    const srcEl  = e.currentTarget as HTMLElement;
    const rect   = srcEl.getBoundingClientRect();
    const offsetX = e.clientX - rect.left;
    const offsetY = e.clientY - rect.top;

    // Clone the tab node as a drag ghost
    const ghost = srcEl.cloneNode(true) as HTMLElement;
    ghost.removeAttribute("data-tooltip");
    Object.assign(ghost.style, {
      position:        "fixed",
      pointerEvents:   "none",
      zIndex:          "99999",
      width:           `${rect.width}px`,
      height:          `${rect.height}px`,
      top:             `${rect.top}px`,
      left:            `${rect.left}px`,
      opacity:         "0.88",
      borderRadius:    "6px 6px 0 0",
      boxShadow:       "0 6px 24px rgba(0,0,0,0.55)",
      transform:       "scale(1.05)",
      transformOrigin: "center bottom",
      transition:      "none",
      cursor:          "grabbing",
      background:      "var(--panel)",
    });
    document.body.appendChild(ghost);
    document.body.style.cursor = "grabbing";

    const onMove = (ev: PointerEvent) => {
      ghost.style.left = `${ev.clientX - offsetX}px`;
      ghost.style.top  = `${ev.clientY - offsetY}px`;
      // ghost has pointer-events:none so elementFromPoint sees through it
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      const overEl = under?.closest<HTMLElement>("[data-tabid]");
      const overId = overEl?.dataset.tabid ?? null;
      setDragOverId(prev => prev === overId ? prev : overId);
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      ghost.remove();
      document.body.style.cursor = "";

      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      const overEl = under?.closest<HTMLElement>("[data-tabid]");
      const toId   = overEl?.dataset.tabid ?? null;
      const fromId = dragTabId.current;

      if (fromId && toId && fromId !== toId) {
        setTabs(prev => {
          const arr = [...prev];
          const fi = arr.findIndex(t => t.id === fromId);
          const ti = arr.findIndex(t => t.id === toId);
          if (fi === -1 || ti === -1) return prev;
          const [item] = arr.splice(fi, 1);
          arr.splice(ti, 0, item);
          return arr;
        });
      }
      dragTabId.current = null;
      setDragSrcId(null);
      setDragOverId(null);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, []);

  // Explicit horizontal scroll — scrollIntoView(inline:nearest) is unreliable here.
  const scrollTabIntoView = useCallback((tabId: string) => {
    const c = tabsScrollRef.current;
    if (!c) return;
    const el = c.querySelector<HTMLElement>(`[data-tabid="${tabId}"]`);
    if (!el) return;
    const { offsetLeft: l, offsetWidth: w } = el;
    if (l < c.scrollLeft) {
      c.scrollLeft = l - 4;
    } else if (l + w > c.scrollLeft + c.clientWidth) {
      c.scrollLeft = l + w - c.clientWidth + 4;
    }
  }, []);

  // System sidebar (process / docker) per SSH tab
  const [rightDrawers, setRightDrawers] = useState<RightDrawers>({});
  const [aiTabs, setAiTabs] = useState<Set<string>>(new Set());
  const [aiWidth, setAiWidth] = useState(460);
  const [drawerSide, setDrawerSide] = useState<DrawerSide>("right");
  const [drawerMaximized, setDrawerMaximized] = useState(false);
  const toggleDrawerSide = useCallback(() => {
    setDrawerSide(side => side === "right" ? "left" : "right");
  }, []);
  const toggleDrawerMaximized = useCallback(() => {
    setDrawerMaximized(maximized => !maximized);
  }, []);
  const toggleAi = (tabId: string) => {
    setDrawerMaximized(false);
    setAiTabs(previous => new Set(previous).add(tabId));
    setRightDrawers(previous => updateRightDrawer(previous, tabId, "ai", true));
  };
  const openRightDrawer = useCallback((tabId: string, drawer: RightDrawer, toggle = false) => {
    setDrawerMaximized(false);
    setRightDrawers(previous => updateRightDrawer(previous, tabId, drawer, toggle));
  }, []);
  const closeRightDrawer = useCallback((tabId: string) => {
    setDrawerMaximized(false);
    setRightDrawers(previous => updateRightDrawer(previous, tabId, null));
  }, []);
  const renderDrawerControls = () => (
    <DrawerControls
      side={drawerSide}
      maximized={drawerMaximized}
      onToggleSide={toggleDrawerSide}
      onToggleMaximize={toggleDrawerMaximized}
    />
  );
  const [sysbarWidth,   setSysbarWidth]  = useState(460);

  // Per-tab search state
  type FindApi = { findNext: (q: string) => void; findPrev: (q: string) => void; clearHighlight: () => void };
  const findApisRef                        = useRef(new Map<string, FindApi>());
  const [tabSearchOpen,  setTabSearchOpen]  = useState<Record<string, boolean>>({});
  const [tabSearchQuery, setTabSearchQuery] = useState<Record<string, string>>({});

  // Sidebar
  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [sidebarWidth, setSidebarWidth]     = useState(220);
  const [layoutMode, setLayoutMode] = useState<"Fence" | "Screen" | "Grid">("Fence");

  // Appearance behaviour
  const [backgroundRunning, setBackgroundRunning] = useState(true);
  const [confirmClose,       setConfirmClose]      = useState(true);
  const backgroundRunningRef = useRef(true);

  // Tabs
  const [tabs, setTabs] = useState<Tab[]>([
    { id: WELCOME_ID, kind: "welcome", title: "Home", titleKey: "app.tab.home" },
  ]);
  const [activeId, setActiveId] = useState(WELCOME_ID);
  useEffect(() => { setDrawerMaximized(false); }, [activeId]);

  // Recently-active tab stack (MRU) so closing the active tab jumps back to the
  // previously-viewed one, like browsers/IDEs do. Maintained by the effect below.
  const [recentActive, setRecentActive] = useState<string[]>([WELCOME_ID]);

  // Tab bar effects (after activeId)
  useEffect(() => {
    const el = tabsScrollRef.current;
    if (!el) return;
    el.addEventListener("scroll", updateTabScroll, { passive: true });
    const ro = new ResizeObserver(updateTabScroll);
    ro.observe(el);
    updateTabScroll();
    return () => { el.removeEventListener("scroll", updateTabScroll); ro.disconnect(); };
  }, [updateTabScroll]);

  useEffect(() => {
    scrollTabIntoView(activeId);
    updateTabScroll();
  }, [activeId, scrollTabIntoView, updateTabScroll]);

  // Track recently-active tabs (MRU stack) whenever the active tab changes.
  useEffect(() => {
    setRecentActive((prev) => {
      const filtered = prev.filter((id) => id !== activeId);
      return [activeId, ...filtered].slice(0, 16);
    });
  }, [activeId]);

  useEffect(() => {
    if (!dropdownOpen) return;
    const handler = (e: MouseEvent) => {
      if (
        dropdownBtnRef.current?.contains(e.target as Node) ||
        dropdownPanelRef.current?.contains(e.target as Node)
      ) return;
      setDropdownOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [dropdownOpen]);

  // Re-check overflow after tabs list changes (DOM not yet updated → wait a frame).
  useEffect(() => {
    const id = requestAnimationFrame(updateTabScroll);
    return () => cancelAnimationFrame(id);
  }, [tabs, updateTabScroll]);

  // Hosts
  const [hosts, setHosts] = useState<Host[]>([]);
  const workspaceLoaded = useRef(false);
  const connectTerminalRef = useRef<(tabId: string, host: Host, transport?: TerminalTransport) => Promise<boolean>>(
    () => Promise.resolve(false),
  );
  const [hostsVersion, setHostsVersion] = useState(0);

  // Terminal settings (loaded from store)
  const [termSettings, setTermSettings] = useState<TerminalSettings>(DEFAULT_TERM_SETTINGS);

  // SFTP / transfer settings (loaded from store)
  const [sftpSettings, setSftpSettings] = useState<SftpSettings>(DEFAULT_SFTP_SETTINGS);

  // Keyword highlights (loaded from store)
  const [highlights, setHighlights] = useState<KeywordHighlight[]>([]);


  // Fullscreen
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Maximized state (tracked for icon/tooltip switching on the max/restore button)
  const [isWindowMaximized, setIsWindowMaximized] = useState(false);
  const [isMacWindowExpanded, setIsMacWindowExpanded] = useState(false);

  const splitPanes = new Map<string, Tab[]>();
  for (const pane of tabs) {
    if (!pane.split) continue;
    const siblings = splitPanes.get(pane.split.parentId);
    if (siblings) siblings.push(pane);
    else splitPanes.set(pane.split.parentId, [pane]);
  }
  const [splitSizes, setSplitSizes] = useState<Record<string, number>>({});
  const [splitPickerId, setSplitPickerId] = useState<string | null>(null);

  // Terminal write API map (tab id → API)
  const termApis = useRef<Map<string, TerminalAPI>>(new Map());
  const termCwds = useRef<Map<string, string>>(new Map());

  // Media query listener for "follow system" theme
  const sysMQ = useRef<MediaQueryList | null>(null);
  const sysMQFn = useRef<((e: MediaQueryListEvent) => void) | null>(null);

  const applyOpacity = useCallback((opacity: number) => {
    invoke("window_set_opacity", { opacity }).catch(() => {});
  }, []);

  const applyTheme = useCallback((theme: string) => {
    if (sysMQ.current && sysMQFn.current) {
      sysMQ.current.removeEventListener("change", sysMQFn.current);
      sysMQ.current = null; sysMQFn.current = null;
    }
    const set = (t: "dark" | "light") => {
      document.documentElement.dataset.theme = t;
      setUiTheme(t);
    };
    if (theme === "System") {
      const mq = window.matchMedia("(prefers-color-scheme: light)");
      const fn = (e: MediaQueryListEvent) => set(e.matches ? "light" : "dark");
      sysMQ.current = mq; sysMQFn.current = fn;
      mq.addEventListener("change", fn);
      set(mq.matches ? "light" : "dark");
    } else {
      set(theme === "Light" ? "light" : "dark");
    }
  }, []);

  // Dialogs
  const [hostDialogSeed, setHostDialogSeed] = useState<Host | undefined>();
  const [showHostDialog, setShowHostDialog] = useState(false);
  const [hostDialogMode, setHostDialogMode] = useState<"dialog" | "drawer">("dialog");
  const [hostDrawerTabId, setHostDrawerTabId] = useState<string | null>(null);
  const [hostDrawerWidth, setHostDrawerWidth] = useState(460);
  const [tabContext, setTabContext] = useState<{ id: string; x: number; y: number } | null>(null);
  const [renameTabId, setRenameTabId] = useState<string | null>(null);
  const connectionAttempts = useRef(new Map<string, number>());
  const reconnectingTabs = useRef(new Set<string>());
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const [showNewGroupDialog, setShowNewGroupDialog] = useState(false);
  const [newTermOpen, setNewTermOpen] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [shortcutOverrides, setShortcutOverrides] = useState(loadShortcuts);
  const [settingsInitialSection, setSettingsInitialSection] = useState<SettingsSection>("appearance");
  const [uiTheme, setUiTheme] = useState<"dark" | "light">("dark");
  const noteDrawerTabIds = new Set(Object.keys(rightDrawers).filter(id => rightDrawers[id] === "notes"));
  const [noteModalTabId, setNoteModalTabId] = useState<string | null>(null);
  const [noteDrawerWidth, setNoteDrawerWidth] = useState(460);
  const [noteSidebarWidth, setNoteSidebarWidth] = useState(160);
  const [noteSidebarCollapsed, setNoteSidebarCollapsed] = useState(true);

  useEffect(() => {
    const tabIds = new Set(tabs.map(tab => tab.id));
    setRightDrawers(previous => {
      const next = Object.fromEntries(Object.entries(previous).filter(([id]) => tabIds.has(id)));
      return Object.keys(next).length === Object.keys(previous).length ? previous : next;
    });
    setNoteModalTabId(previous => previous && !tabIds.has(previous) ? null : previous);
    setAiTabs(previous => {
      const next = new Set([...previous].filter(id => tabIds.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [tabs]);

  const toggleNotes = useCallback((tabId: string) => {
    const tab = tabs.find(item => item.id === tabId);
    if (tab && ["ssh", "local"].includes(tab.kind)) {
      openRightDrawer(tabId, "notes", true);
      setNoteModalTabId(null);
    } else {
      setNoteModalTabId(previous => previous === tabId ? null : tabId);
    }
  }, [tabs, openRightDrawer]);

  useEffect(() => {
    if (hostDrawerTabId && (hostDrawerTabId !== activeId || rightDrawers[hostDrawerTabId] !== "host")) {
      setRightDrawers(previous => previous[hostDrawerTabId] === "host"
        ? updateRightDrawer(previous, hostDrawerTabId, null) : previous);
      setShowHostDialog(false);
      setHostDialogMode("dialog");
      setHostDrawerTabId(null);
    }
  }, [activeId, hostDrawerTabId, rightDrawers]);

  // Connection error toast (for unsupported protocols, etc.)
  const [connectError, setConnectError] = useState<string | null>(null);
  const [hostProtocol, setHostProtocol] = useState("SSH");
  const availableProtocols = useAvailableProtocols();

  useEffect(() => {
    const resolved = resolveHostProtocol(hostProtocol, availableProtocols);
    if (resolved !== hostProtocol) setHostProtocol(resolved);
  }, [availableProtocols, hostProtocol]);

  // SFTP auto-connect (triggered when switching to transfer tab from a terminal)
  const [sftpAutoConnect, setSftpAutoConnect] = useState<{
    host: Host; sessionId: string; startDir: string; nonce: number;
  } | null>(null);
  // FTP (and other transfer-protocol) host to connect into the pinned transfer tab.
  const [transferConnectHost, setTransferConnectHost] = useState<{ host: Host; nonce: number } | null>(null);
  // Stable callback so React.memo(SftpView) is not broken by a new function on every render.
  const onAutoConnectDoneCb = useCallback(() => setSftpAutoConnect(null), []);

  // ---------------------------------------------------------------------------
  // Load hosts
  // ---------------------------------------------------------------------------

  const reloadHosts = useCallback(async () => {
    try {
      const list = await invoke<Host[]>("host_list");
      setHosts(list);
      if (!workspaceLoaded.current) {
        workspaceLoaded.current = true;
        try {
          const saved = JSON.parse(localStorage.getItem("netape.workspace.v1") ?? "null");
          if (!saved || !Array.isArray(saved.tabs) || tabsRef.current.some(tab => tab.kind === "ssh" || tab.kind === "local")) return;
          const byId = new Map(list.map(host => [host.id, host]));
          const restored: Tab[] = [];
          for (const entry of saved.tabs.slice(0, 100)) {
            if (!entry || typeof entry.id !== "string" || restored.some(tab => tab.id === entry.id) ||
                !entry.id.startsWith("tab-") || typeof entry.title !== "string") continue;
            const host = typeof entry.hostId === "string" ? byId.get(entry.hostId) : undefined;
            const plan = host ? getProtocol(host.protocol)?.tab : { kind: "local" } as const;
            if ((entry.hostId && !host) || (plan?.kind !== "local" && plan?.kind !== "ssh")) continue;
            const parent = entry.split && restored.find(tab => tab.id === entry.split.parentId);
            if (entry.split && (!canSplitTab(parent) || !["H", "V"].includes(entry.split.direction) ||
                restored.filter(tab => tab.split?.parentId === entry.split.parentId).length >= MAX_TERMINAL_PANES - 1)) continue;
            restored.push({
              id: entry.id, title: entry.title, host, protocol: host?.protocol ?? "Local",
              kind: plan.kind, transport: plan.kind === "ssh" ? plan.transport : undefined,
              titleKey: entry.titleKey === "app.tab.localTerminal" ? entry.titleKey : undefined,
              split: parent ? { parentId: parent.id, direction: entry.split.direction } : undefined,
              restored: plan.kind === "local",
            });
          }
          const sizes = Object.fromEntries(restored.flatMap(tab => {
            const size = saved.sizes?.[tab.id];
            return typeof size === "number" && Number.isFinite(size) && size > 0 ? [[tab.id, size]] : [];
          }));
          setSplitSizes(sizes);
          setTabs(previous => [...previous, ...restored]);
          if (restored.some(tab => tab.id === saved.activeId && !tab.split)) setActiveId(saved.activeId);
          const reconnectable = restored.filter(tab => tab.kind === "ssh" && tab.host);
          if (reconnectable.length) {
            window.setTimeout(() => {
              for (const tab of reconnectable) {
                if (!tabsRef.current.some(current => current.id === tab.id)) continue;
                void connectTerminalRef.current(tab.id, tab.host!, tab.transport);
              }
            }, 0);
          }
        } catch { /* A missing or invalid snapshot does not prevent startup. */ }
      }
    } catch { /**/ }
  }, []);

  useEffect(() => { reloadHosts(); }, [reloadHosts, hostsVersion]);
  useEffect(() => {
    if (!workspaceLoaded.current) return;
    try {
      const terminalTabs = tabs.filter(tab => tab.kind === "local" || (tab.kind === "ssh" && tab.host));
      localStorage.setItem("netape.workspace.v1", JSON.stringify({
        activeId,
        sizes: splitSizes,
        tabs: terminalTabs.map(({ id, title, titleKey, host, split }) => ({ id, title, titleKey, hostId: host?.id, split })),
      }));
    } catch { /* Storage may be unavailable. */ }
  }, [tabs, splitSizes, activeId]);

  // ---------------------------------------------------------------------------
  // Load appearance settings on startup
  // ---------------------------------------------------------------------------

  // Persist the maximized state so windowInit can restore it on the next launch.
  // Keep `ready` false until windowReady finishes so startup maximize/resize
  // does not overwrite the saved value with a stale `false`.
  useEffect(() => {
    const win = getCurrentWindow();
    let ready = false;
    let disposed = false;
    const unlistenFns: Array<() => void> = [];

    const setMacExpandedStable = (expanded: boolean, delay = expanded ? 110 : 0) => {
      if (!isMac || disposed) return;
      if (macExpandedTimerRef.current !== null) {
        window.clearTimeout(macExpandedTimerRef.current);
        macExpandedTimerRef.current = null;
      }
      if (!expanded || delay <= 0) {
        macExpandedRef.current = expanded;
        setIsMacWindowExpanded(expanded);
        return;
      }
      macExpandedTimerRef.current = window.setTimeout(() => {
        macExpandedTimerRef.current = null;
        if (disposed) return;
        macExpandedRef.current = true;
        setIsMacWindowExpanded(true);
      }, delay);
    };

    const syncWindowChromeState = async () => {
      try {
        const maximized = await win.isMaximized();
        if (disposed) return;

        setIsWindowMaximized(maximized);
        if (!isMac) {
          return;
        }

        const [monitor, outerPos, outerSize] = await Promise.all([
          currentMonitor(),
          win.outerPosition(),
          win.outerSize(),
        ]);
        if (disposed) return;

        const workArea = monitor?.workArea;
        const tolerance = 14;
        const rawExpanded = !!workArea &&
          Math.abs(outerPos.x - workArea.position.x) <= tolerance &&
          Math.abs(outerPos.y - workArea.position.y) <= tolerance &&
          Math.abs(outerSize.width - workArea.size.width) <= tolerance &&
          Math.abs(outerSize.height - workArea.size.height) <= tolerance;
        const expanded =
          Date.now() < macSuppressExpandedUntilRef.current ? false : rawExpanded;

        invoke("settings_set", {
          key: "app.wasMaximized",
          value: String(maximized || expanded),
        }).catch(() => {});

        const wasExpanded = macExpandedRef.current;
        setMacExpandedStable(expanded);

        if (
          wasExpanded &&
          !expanded &&
          !maximized &&
          !macRestoreInFlightRef.current
        ) {
          macRestoreInFlightRef.current = true;
          macSuppressExpandedUntilRef.current = Date.now() + 700;
          setMacExpandedStable(false);
          try {
            await win.setSize(new LogicalSize(1024, 720));
            await win.center();
          } catch {
            // Ignore restore failures and keep the current bounds.
          } finally {
            window.setTimeout(() => {
              macRestoreInFlightRef.current = false;
              void syncWindowChromeState();
            }, 180);
          }
        }
      } catch {
        // Ignore window state sync errors.
      }
    };

    windowReady.finally(async () => {
      ready = true;
      await syncWindowChromeState();
      // Restore host tree expanded state from DB
      void loadTreeExpanded();
      void loadRecentHosts();
      unlistenFns.push(await win.onResized(() => {
        if (!ready || disposed) return;
        void syncWindowChromeState();
      }));
      unlistenFns.push(await win.onMoved(() => {
        if (!ready || disposed) return;
        void syncWindowChromeState();
      }));
      unlistenFns.push(await win.onScaleChanged(() => {
        if (!ready || disposed) return;
        void syncWindowChromeState();
      }));
    }).catch(() => {});

    const onResize = () => {
      if (!ready) return;
      void syncWindowChromeState();
    };
    window.addEventListener("resize", onResize);
    return () => {
      disposed = true;
      if (macExpandedTimerRef.current !== null) {
        window.clearTimeout(macExpandedTimerRef.current);
        macExpandedTimerRef.current = null;
      }
      window.removeEventListener("resize", onResize);
      for (const unlisten of unlistenFns) unlisten();
    };
  }, [isMac]);

  // Fade out the loading screen once React has mounted and window state is restored.
  useEffect(() => {
    const ls = document.getElementById("loading-screen");
    if (!ls) return;
    windowReady.finally(() => {
      ls.classList.add("fade-out");
      setTimeout(() => ls.remove(), 280);
    });
  }, []);

  useEffect(startBackgroundAppUpdates, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen("tray://open-settings", () => {
      setSettingsInitialSection("appearance");
      setShowSettings(true);
    }).then((stop) => { unlisten = stop; });
    return () => unlisten?.();
  }, []);

  useEffect(() => {
    // Layout
    invoke<string | null>("settings_get", { key: "Setting.Appearance.layout" })
      .then((val) => {
        const mode = val === "Screen" || val === "Grid" ? val : "Fence";
        setLayoutMode(mode);
        setSidebarVisible(mode === "Fence");
      })
      .catch(() => {});

    // Theme
    invoke<string>("settings_get", { key: "Setting.Appearance.theme" })
      .then((t) => applyTheme(t || "Dark"))
      .catch(() => applyTheme("Dark"));

    // Opacity
    invoke<string | null>("settings_get", { key: "Setting.Appearance.opacity" })
      .then(val => { const n = parseFloat(val ?? ""); if (!isNaN(n)) applyOpacity(n); })
      .catch(() => {});

    // Background running / confirm close
    invoke<string | null>("settings_get", { key: "Setting.Appearance.backgroundRunning" })
      .then(val => { if (val !== null) { const v = val !== "false"; backgroundRunningRef.current = v; setBackgroundRunning(v); } })
      .catch(() => {});
    invoke<string | null>("settings_get", { key: "Setting.Appearance.confirmClose" })
      .then(val => { if (val !== null) setConfirmClose(val !== "false"); })
      .catch(() => {});

    // Initial fullscreen state
    appWindow.isFullscreen().then(setIsFullscreen).catch(() => {});
  }, [applyTheme, applyOpacity]);

  // ---------------------------------------------------------------------------
  // Background running — intercept window close
  // ---------------------------------------------------------------------------

  // Keep ref in sync so onCloseRequested always reads the latest value.
  backgroundRunningRef.current = backgroundRunning;

  // Single permanent handler — reads from ref, never stale.
  useEffect(() => {
    const win = getCurrentWindow();
    let unlisten: (() => void) | undefined;
    win.onCloseRequested(async (event) => {
      if (backgroundRunningRef.current) {
        event.preventDefault();
        await win.hide();
      }
    }).then(fn => { unlisten = fn; });
    return () => { unlisten?.(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // register once; state is read via ref

  // Use the normal close-request flow so Tauri can close the webview and
  // notify window lifecycle listeners before destroying the native window.
  const handleWindowClose = useCallback(async () => {
    if (backgroundRunningRef.current) {
      await invoke("window_save_state").catch(() => {});
      await appWindow.hide();
      toast(t("app.window.backgroundRunning"), "info");
      return;
    }
    await appWindow.close();
  }, []);

  // ---------------------------------------------------------------------------
  // Load terminal settings & highlights on start
  // ---------------------------------------------------------------------------

  useEffect(() => {
    const KEYS: Array<[keyof TerminalSettings, string]> = [
      ["font",        "Setting.Terminal.font"],
      ["fontSize",    "Setting.Terminal.fontSize"],
      ["maxRows",     "Setting.Terminal.maxRows"],
      ["startupLogs", "Setting.Terminal.startupLogs"],
      ["cursorBlink",    "Setting.Terminal.cursorBlink"],
      ["cursorStyle",    "Setting.Terminal.cursorStyle"],
      ["hyperlink",      "Setting.Terminal.hyperlink"],
      ["localShell",     "Setting.Terminal.localShell"],
      ["autoReconnect",  "Setting.Terminal.autoReconnect"],
    ];
    Promise.all(KEYS.map(([, k]) => invoke<string>("settings_get", { key: k }).catch(() => "")))
      .then((vals) => {
        setTermSettings((prev) => {
          const next = { ...prev };
          KEYS.forEach(([field], i) => {
            const v = vals[i];
            if (!v) return;
            if (field === "fontSize") (next as Record<string, unknown>)[field] = parseInt(v, 10) || 14;
            else if (field === "maxRows") (next as Record<string, unknown>)[field] = parseInt(v, 10) || 5000;
            else if (field === "startupLogs" || field === "cursorBlink" || field === "autoReconnect") (next as Record<string, unknown>)[field] = v === "true";
            else (next as Record<string, unknown>)[field] = v;
          });
          return next;
        });
      });
  }, []);

  useEffect(() => {
    const SFTP_KEYS: Array<[keyof SftpSettings, string]> = [
      ["doubleClick",   "Setting.SFTP.doubleClick"],
      ["editCommand",   "Setting.SFTP.editCommand"],
      ["preserveMtime", "Setting.SFTP.preserveMtime"],
      ["pinTab",        "Setting.SFTP.pinTab"],
      ["defaultDir",    "Setting.SFTP.defaultDir"],
      ["clearDone",     "Setting.SFTP.clearDone"],
    ];
    Promise.all(SFTP_KEYS.map(([, k]) => invoke<string>("settings_get", { key: k }).catch(() => "")))
      .then((vals) => {
        setSftpSettings((prev) => {
          const next = { ...prev };
          SFTP_KEYS.forEach(([field], i) => {
            const v = vals[i];
            if (!v) return;
            if (field === "preserveMtime" || field === "pinTab" || field === "clearDone")
              (next as Record<string, unknown>)[field] = v === "true";
            else
              (next as Record<string, unknown>)[field] = v;
          });
          return next;
        });
      });
  }, []);

  // Keep the transfer tab pinned on the right when the setting is enabled.
  useEffect(() => {
    if (sftpSettings.pinTab) {
      setTabs(prev => {
        if (prev.find(t => t.id === SFTP_PIN_ID)) return prev;
        return [...prev, { id: SFTP_PIN_ID, kind: "sftp", title: "Transfer", titleKey: "app.tab.transfer", pinned: true }];
      });
    } else {
      // Unpin the tab when the setting is disabled, but keep the tab open.
      setTabs(prev => prev.map(t => t.id === SFTP_PIN_ID ? { ...t, pinned: false } : t));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sftpSettings.pinTab]);

  const reloadHighlights = useCallback(async () => {
    try {
      const list = await invoke<KeywordHighlight[]>("highlight_list");
      setHighlights(list.filter((h) => h.enabled));
    } catch { /**/ }
  }, []);

  useEffect(() => { reloadHighlights(); }, [reloadHighlights]);

  // Load installed plugins so plugin-provided protocols (e.g. FTP) only appear
  // in the pickers once their plugin is installed.
  useEffect(() => {
    invoke<{ protocol?: string }[]>("plugins_list")
      .then(setInstalledPluginProtocols)
      .catch(() => { /* none */ });
  }, []);

  // ---------------------------------------------------------------------------
  // React to settings changes in real-time (callback from SettingsDialog)
  // ---------------------------------------------------------------------------

  const handleSettingApply = useCallback((key: string, value: string) => {
    if (key === "Setting.Appearance.language") {
      setLang(value);
    }
    if (key === "Setting.Appearance.theme") {
      applyTheme(value);
    }
    // Layout: Fence keeps the sidebar visible; Screen hides it.
    if (key === "Setting.Appearance.opacity") {
      const n = parseFloat(value);
      if (!isNaN(n)) applyOpacity(n);
    }
    if (key === "Setting.Appearance.backgroundRunning") {
      const v = value !== "false";
      backgroundRunningRef.current = v;
      setBackgroundRunning(v);
    }
    if (key === "Setting.Appearance.confirmClose") {
      setConfirmClose(value !== "false");
    }
    if (key === "Setting.Appearance.layout") {
      const mode = value === "Screen" || value === "Grid" ? value : "Fence";
      setLayoutMode(mode);
      setSidebarVisible(mode === "Fence");
      if (showHostDialog && hostDialogMode === "drawer") {
        setShowHostDialog(false);
        setHostDialogMode("dialog");
        setHostDrawerTabId(null);
      }
    }
    // Terminal font/size/cursor → update live
    if (key === "Setting.Terminal.font") {
      setTermSettings((p) => ({ ...p, font: value }));
    }
    if (key === "Setting.Terminal.fontSize") {
      const n = parseInt(value, 10);
      if (n > 0) setTermSettings((p) => ({ ...p, fontSize: n }));
    }
    if (key === "Setting.Terminal.maxRows") {
      const n = parseInt(value, 10);
      if (n > 0) setTermSettings((p) => ({ ...p, maxRows: n }));
    }
    if (key === "Setting.Terminal.startupLogs") {
      setTermSettings((p) => ({ ...p, startupLogs: value === "true" }));
    }
    if (key === "Setting.Terminal.cursorBlink") {
      setTermSettings((p) => ({ ...p, cursorBlink: value === "true" }));
    }
    if (key === "Setting.Terminal.cursorStyle") {
      setTermSettings((p) => ({ ...p, cursorStyle: value }));
    }
    if (key === "Setting.Terminal.localShell") {
      setTermSettings((p) => ({ ...p, localShell: value }));
    }
    if (key === "Setting.Terminal.autoReconnect") {
      setTermSettings((p) => ({ ...p, autoReconnect: value === "true" }));
    }
    if (key === "Setting.SFTP.doubleClick") {
      setSftpSettings((p) => ({ ...p, doubleClick: value }));
    }
    if (key === "Setting.SFTP.editCommand") {
      setSftpSettings((p) => ({ ...p, editCommand: value }));
    }
    if (key === "Setting.SFTP.preserveMtime") {
      setSftpSettings((p) => ({ ...p, preserveMtime: value === "true" }));
    }
    if (key === "Setting.SFTP.pinTab") {
      setSftpSettings((p) => ({ ...p, pinTab: value === "true" }));
    }
    if (key === "Setting.SFTP.defaultDir") {
      setSftpSettings((p) => ({ ...p, defaultDir: value }));
    }
    if (key === "Setting.SFTP.clearDone") {
      setSftpSettings((p) => ({ ...p, clearDone: value === "true" }));
    }
  }, [applyTheme, applyOpacity, showHostDialog, hostDialogMode]);

  // ---------------------------------------------------------------------------
  // Sidebar resize
  // ---------------------------------------------------------------------------

  const onSidebarResizerMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarWidth;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(140, Math.min(480, startW + ev.clientX - startX));
      setSidebarWidth(next);
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup",   onUp);
      document.body.style.cursor = "";
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup",   onUp);
    document.body.style.cursor = "col-resize";
  }, [sidebarWidth]);

  const toggleSidebar = useCallback(async () => {
    const next = !sidebarVisible;
    setSidebarVisible(next);
    if (next && isFullscreen) {
      // Exit fullscreen when the sidebar becomes visible.
      try {
        await appWindow.setFullscreen(false);
        setIsFullscreen(false);
      } catch { /**/ }
    }
  }, [sidebarVisible, isFullscreen]);

  // ---------------------------------------------------------------------------
  // Fullscreen
  // ---------------------------------------------------------------------------

  // Remembers whether sidebar was visible before entering fullscreen
  const sidebarBeforeFullscreen = useRef(true);

  const toggleFullscreen = useCallback(async () => {
    try {
      const full = await appWindow.isFullscreen();
      const entering = !full;
      await appWindow.setFullscreen(entering);
      setIsFullscreen(entering);
      if (entering) {
        // Save sidebar state and hide it.
        sidebarBeforeFullscreen.current = sidebarVisible;
        setSidebarVisible(false);
      } else {
        // Restore sidebar
        setSidebarVisible(sidebarBeforeFullscreen.current);
      }
    } catch { /**/ }
  }, [sidebarVisible]);

  // ---------------------------------------------------------------------------
  // Split terminal
  // ---------------------------------------------------------------------------

  const resizeSplit = (beforeId: string, afterId: string, dir: SplitDirection, event: React.PointerEvent<HTMLDivElement>) => {
    const divider = event.currentTarget;
    if (!divider.hasPointerCapture(event.pointerId)) return;
    const before = divider.previousElementSibling?.getBoundingClientRect();
    const after = divider.nextElementSibling?.getBoundingClientRect();
    if (!before || !after) return;
    const size = dir === "H" ? before.width + after.width : before.height + after.height;
    if (!size) return;
    const offset = dir === "H" ? event.clientX - before.left : event.clientY - before.top;
    const ratio = Math.max(0.2, Math.min(0.8, offset / size));
    setSplitSizes(current => {
      const total = (current[beforeId] ?? 1) + (current[afterId] ?? 1);
      return { ...current, [beforeId]: total * ratio, [afterId]: total * (1 - ratio) };
    });
  };

  // ---------------------------------------------------------------------------
  // Window drag via startDragging()
  // ---------------------------------------------------------------------------

  const handleTabbarMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest(".tab, button, .winctrls, .wctrl, .tabbar-actions, .tbaction, .tabbar-new")) return;
    appWindow.startDragging().catch(() => {});
  };

  // ---------------------------------------------------------------------------
  // Keyboard shortcuts
  // ---------------------------------------------------------------------------

  // Refs so the keydown handler can call functions defined later in the file
  const removeTabRef = useRef<(id: string) => void>(() => {});
  const splitCurrentRef = useRef<(direction: SplitDirection) => void>(() => {});
  const activateSftpTabRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const reconnectCurrentRef = useRef<() => void>(() => {});

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = (document.activeElement as HTMLElement | null) ?? (e.target as HTMLElement | null);
      if (target?.closest(".dialog-overlay") || e.defaultPrevented) return;
      const isEditable = !!target && (
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable
      );
      if (isEditable && !(e.altKey && e.shiftKey && target.classList.contains("xterm-helper-textarea"))) {
        if (e.metaKey || e.ctrlKey) {
          void handleEditableShortcut(e, target);
          return;
        }
        if (e.key === "F11") {
          e.preventDefault();
          toggleFullscreen();
        }
        return;
      }

      const hit = (id: Shortcut) => matchesShortcut(e, id, shortcutOverrides);
      // Ctrl+N: create a new host
      if (hit("newHost")) {
        e.preventDefault();
        const proto = "SSH";
        const defaultPort = getProtocol(proto)?.defaultPort ?? 22;
        setNewHostProtocol(proto);
        setHostDialogSeed({ id: crypto.randomUUID(), name: "", protocol: proto, host: "", port: defaultPort, username: "", remark: "",
          authentication: { type: "Password", password: "" },
          proxy: { type: "NO", host: "", port: 7890, authenticationType: "No", username: "", password: "" },
          options: { encoding: "UTF-8", heartbeatInterval: 30, tags: [], extras: {}, startupCommand: "", env: "", jumpHosts: [], sftpDefaultDirectory: "" },
          tunnelings: [], sort: 0, parentId: "0", ownerId: "0", creatorId: "0", ownerType: "", deleted: false, createDate: 0, updateDate: 0 });
        setHostDialogMode("dialog");
        setHostDrawerTabId(null);
        setShowHostDialog(true);
      }
      // Ctrl+W: close the current tab
      if (hit("closeTab")) {
        e.preventDefault();
        if (activeId === WELCOME_ID) return;
        const tab = tabs.find((t) => t.id === activeId);
        if (!tab || tab.pinned) return;
        (async () => {
          if (confirmClose) {
            const ok = await confirm(t("app.confirm.closeTab"));
            if (!ok) return;
          }
          removeTabRef.current(activeId);
        })();
      }
      // Ctrl+Tab / Ctrl+Shift+Tab: switch tabs
      if (hit("nextTab") || hit("prevTab")) {
        e.preventDefault();
        const visibleTabs = tabs.filter(tab => !tab.split);
        const idx = visibleTabs.findIndex((t) => t.id === activeId);
        if (hit("prevTab")) {
          const prev = visibleTabs[(idx - 1 + visibleTabs.length) % visibleTabs.length];
          if (prev) setActiveId(prev.id);
        } else {
          const next = visibleTabs[(idx + 1) % visibleTabs.length];
          if (next) setActiveId(next.id);
        }
      }
      if (hit("toggleSidebar")) { e.preventDefault(); toggleSidebar(); }
      if (hit("sftp")) { e.preventDefault(); activateSftpTabRef.current(); }
      if (hit("settings")) { e.preventDefault(); setShowSettings(true); }
      if (hit("notes")) { e.preventDefault(); toggleNotes(activeId); }
      if (hit("newLocalTerminal")) { e.preventDefault(); openLocalTerminal(); }
      // Ctrl+R: reconnect the current SSH / Telnet tab
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "r") {
        e.preventDefault();
        reconnectCurrentRef.current();
      }
      // F11: toggle fullscreen
      if (e.key === "F11") { e.preventDefault(); toggleFullscreen(); }
    };
    const splitShortcut = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== "\\" && e.key !== "-")) return;
      if (!canSplitTab(tabs.find(tab => tab.id === activeId))) return;
      const target = e.target;
      if (target instanceof HTMLElement && !target.classList.contains("xterm-helper-textarea") && (
        target.closest("input, textarea, select, [role='dialog'], .dialog-overlay") || target.isContentEditable
      )) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) splitCurrentRef.current(e.key === "\\" ? "H" : "V");
    };
    const customTerminalShortcut = (event: KeyboardEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.classList.contains("xterm-helper-textarea") ||
          !Object.keys(shortcutOverrides).some(id => matchesShortcut(event, id as Shortcut, shortcutOverrides))) return;
      handler(event);
      if (event.defaultPrevented) event.stopPropagation();
    };
    window.addEventListener("keydown", customTerminalShortcut, true);
    window.addEventListener("keydown", handler);
    window.addEventListener("keydown", splitShortcut, true);
    return () => {
      window.removeEventListener("keydown", customTerminalShortcut, true);
      window.removeEventListener("keydown", handler);
      window.removeEventListener("keydown", splitShortcut, true);
    };
  }, [toggleSidebar, toggleFullscreen, tabs, activeId, confirmClose, confirm, toggleNotes, shortcutOverrides]);

  // ---------------------------------------------------------------------------
  // Terminal API registration
  // ---------------------------------------------------------------------------

  // ---------------------------------------------------------------------------
  // SSH connection helper (shared by openHost & reconnect)
  // ---------------------------------------------------------------------------

  const buildSshParams = (host: Host) => ({
    host: host.host,
    port: host.port,
    username: host.username,
    authType: host.authentication.type,
    password: host.authentication.password || undefined,
    rows: 24,
    cols: 80,
    heartbeat: host.options.heartbeatInterval || undefined,
    env: host.options.env || undefined,
    startupCmd: host.options.startupCommand || undefined,
    encoding: host.options.encoding || undefined,
    proxyType: host.proxy.type !== "NO" ? host.proxy.type : undefined,
    proxyHost: host.proxy.host || undefined,
    proxyPort: host.proxy.port || undefined,
    proxyUser: host.proxy.username || undefined,
    proxyPass: host.proxy.password || undefined,
    jumpHostIds: host.options.jumpHosts.length > 0 ? host.options.jumpHosts : undefined,
    tunnelings: host.tunnelings.length > 0 ? host.tunnelings : undefined,
  });

  const buildTelnetParams = (host: Host) => ({
    host: host.host,
    port: host.port,
    rows: 24,
    cols: 80,
    encoding: host.options.encoding || undefined,
    proxyType: host.proxy.type !== "NO" ? host.proxy.type : undefined,
    proxyHost: host.proxy.host || undefined,
    proxyPort: host.proxy.port || undefined,
    proxyUser: host.proxy.username || undefined,
    proxyPass: host.proxy.password || undefined,
  });

  // Shared connect flow for ssh/telnet: invoke backend, animate overlay, then
  // switch the tab to its terminal once the session id is ready.
  const connectTransport = useCallback(async (
    tabId: string,
    command: string,
    params: Record<string, unknown>,
    closeCmd: string,
  ) => {
    const attempt = (connectionAttempts.current.get(tabId) ?? 0) + 1;
    connectionAttempts.current.set(tabId, attempt);
    const stillCurrent = () => connectionAttempts.current.get(tabId) === attempt;
    try {
      const result = await invoke<string | { sessionId: string; tunnelFailures: string[] }>(command, { params });
      const sessionId = typeof result === "string" ? result : result.sessionId;
      if (!stillCurrent()) { void invoke(closeCmd, { sessionId }).catch(() => {}); return false; }
      setTabs((prev) => {
        if (!prev.some((t) => t.id === tabId)) {
          invoke(closeCmd, { sessionId }).catch(() => {});
          return prev;
        }
        return prev.map((t) => t.id === tabId ? { ...t, sshCompleting: true } : t);
      });
      await new Promise<void>((r) => setTimeout(r, 450));
      if (!stillCurrent()) { void invoke(closeCmd, { sessionId }).catch(() => {}); return false; }
      setTabs((prev) => {
        if (!prev.some((t) => t.id === tabId)) return prev;
        return prev.map((t) => t.id === tabId
          ? { ...t, sessionId, sshError: undefined, sshCompleting: false, disconnected: false }
          : t
        );
      });
      if (typeof result !== "string") {
        for (const failure of result.tunnelFailures) {
          toast(failure, "warning", i18nT("ssh.tunnelStartFailed"));
        }
      }
      return true;
    } catch (e) {
      if (!stillCurrent()) return false;
      setTabs((prev) => prev.map((t) =>
        t.id === tabId ? { ...t, sshError: String(e), sessionId: undefined, sshCompleting: false } : t
      ));
      return false;
    }
  }, []);

  const connectTelnet = useCallback((tabId: string, host: Host) =>
    connectTransport(tabId, "telnet_connect", buildTelnetParams(host), "telnet_close"),
    [connectTransport]);

  const connectSsh = useCallback((tabId: string, host: Host) =>
    connectTransport(tabId, "ssh_connect", buildSshParams(host), "ssh_close"),
    [connectTransport]);

  const connectTerminal = useCallback((tabId: string, host: Host, transport: TerminalTransport = "ssh") => {
    if (transport === "serial") {
      return connectTransport(tabId, "serial_connect", {
        port: host.host,
        settings: host.options.serialComm ?? DEFAULT_SERIAL_SETTINGS,
        encoding: host.options.encoding,
      }, "serial_close");
    }
    return transport === "telnet" ? connectTelnet(tabId, host) : connectSsh(tabId, host);
  }, [connectTransport, connectSsh, connectTelnet]);
  connectTerminalRef.current = connectTerminal;

  // Auto-reconnect on session drop: up to 3 attempts with 1 s / 2 s / 3 s
  // delays.  Shows the connecting overlay while retrying; after 3 failures the
  // overlay stays on the error state with the manual reconnect button.
  const autoReconnect = useCallback(async (
    tabId: string, host: Host, transport: TerminalTransport,
  ) => {
    let attempt = connectionAttempts.current.get(tabId);
    for (let i = 1; i <= 3; i++) {
      await new Promise<void>(r => setTimeout(r, 1000 * i));
      if (connectionAttempts.current.get(tabId) !== attempt || !tabsRef.current.some(tab => tab.id === tabId)) return;
      // Reset to connecting overlay before each attempt
      setTabs(prev => prev.map(t => t.id === tabId
        ? { ...t, sessionId: undefined, sshError: undefined, sshCompleting: false, disconnected: false }
        : t
      ));
      const ok = await connectTerminal(tabId, host, transport);
      if (connectionAttempts.current.get(tabId) !== (attempt ?? 0) + 1) return;
      attempt = connectionAttempts.current.get(tabId);
      if (ok) return;
      // Brief pause to let the user read the error before the next attempt
      if (i < 3) await new Promise<void>(r => setTimeout(r, 800));
    }
    // All 3 attempts failed — the overlay already shows sshError + manual reconnect button
  }, [connectTerminal]);

  // ---------------------------------------------------------------------------
  // Open host
  // ---------------------------------------------------------------------------

  const openHost = useCallback(async (host: Host) => {
    if (host.protocol.toUpperCase() === "FOLDER") return;

    const def = getProtocol(host.protocol);
    if (!def || def.tab.kind === "unsupported") {
      setConnectError(t("app.protocol.unsupported", { protocol: host.protocol }));
      return;
    }

    recordRecentHost(host.id);
    const id = uid();
    if (def.tab.kind === "local") {
      setTabs((prev) => [...prev, { id, kind: "local", title: host.name, protocol: host.protocol, host }]);
      setActiveId(id);
      return;
    }

    // Transfer protocol (FTP plugin) -> connect into the shared transfer tab's
    // right (remote) pane instead of opening a new tab.
    if (def.tab.kind === "transfer") {
      setTabs((prev) =>
        prev.find((t) => t.id === SFTP_PIN_ID)
          ? prev
          : [...prev, { id: SFTP_PIN_ID, kind: "sftp", title: "Transfer", titleKey: "app.tab.transfer", pinned: sftpSettings.pinTab }]);
      setActiveId(SFTP_PIN_ID);
      setTransferConnectHost({ host, nonce: Date.now() });
      return;
    }

    // Network terminal (ssh / telnet)
    const transport = def.tab.transport;
    setTabs((prev) => [...prev, {
      id, kind: "ssh", title: host.name, protocol: host.protocol, host, transport,
    }]);
    setActiveId(id);
    void connectTerminal(id, host, transport);
  }, [connectTerminal, sftpSettings.pinTab]);

  // ---------------------------------------------------------------------------
  // Local terminal
  // ---------------------------------------------------------------------------

  const openLocalTerminal = () => {
    const id = uid();
    setTabs((prev) => [...prev, { id, kind: "local", title: "Local Terminal", titleKey: "app.tab.localTerminal", protocol: "Local" }]);
    setActiveId(id);
  };

  // ---------------------------------------------------------------------------
  // Close tab
  // ---------------------------------------------------------------------------

  const removeTab = useCallback((id: string) => {
    if (id === WELCOME_ID) return;
    const closing = tabsRef.current.find(tab => tab.id === id);
    if (!closing || closing.pinned) return;
    const closingTabs = tabsRef.current.filter(tab => tab.id === id || tab.split?.parentId === id);
    const closingIds = new Set(closingTabs.map(tab => tab.id));
    tabsRef.current = tabsRef.current.filter(tab => !closingIds.has(tab.id));
    setSplitSizes(current => Object.fromEntries(Object.entries(current).filter(([paneId]) => !closingIds.has(paneId))));
    setSplitPickerId(current => current === id ? null : current);
    for (const tab of closingTabs) {
      connectionAttempts.current.delete(tab.id);
      termCwds.current.delete(tab.id);
      termApis.current.delete(tab.id);
      findApisRef.current.delete(tab.id);
      if (tab.kind === "ssh" && tab.sessionId) {
        invoke(`${tab.transport ?? "ssh"}_close`, { sessionId: tab.sessionId }).catch(() => {});
      }
    }
    setTabs(prev => prev.filter(tab => !closingIds.has(tab.id)));
    if (!closing.split) {
      closeRightDrawer(id);
      setRenameTabId(previous => previous === id ? null : previous);
      setRecentActive(prev => prev.filter(recentId => recentId !== id));
      if (activeId === id) {
        const survivors = tabsRef.current.filter(tab => !tab.split);
        const mru = recentActive.find(recentId => survivors.some(tab => tab.id === recentId));
        const index = tabs.filter(tab => !tab.split).findIndex(tab => tab.id === id);
        setActiveId(mru ?? survivors[Math.max(0, index - 1)]?.id ?? WELCOME_ID);
      }
    }
  }, [tabs, activeId, recentActive, closeRightDrawer]);
  removeTabRef.current = removeTab;

  const closeTab = useCallback(async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (confirmClose) {
      const ok = await confirm(t("app.confirm.closeTab"));
      if (!ok) return;
    }
    removeTab(id);
  }, [confirmClose, confirm, removeTab]);

  const reconnectTab = async (id: string) => {
    const tab = tabsRef.current.find(item => item.id === id);
    if (!tab || !["ssh", "local"].includes(tab.kind)) return;
    if (tab.kind === "local") {
      setTabs(previous => previous.map(item => item.id === id
        ? { ...item, terminalGeneration: (item.terminalGeneration ?? 0) + 1 } : item));
      return;
    }
    if (!tab.host) return;
    if (reconnectingTabs.current.has(id)) return;
    reconnectingTabs.current.add(id);
    connectionAttempts.current.set(id, (connectionAttempts.current.get(id) ?? 0) + 1);
    // Invalidate old terminal callbacks before awaiting the remote close.
    tabsRef.current = tabsRef.current.map(item => item.id === id ? { ...item, sessionId: undefined } : item);
    setTabs(previous => previous.map(item => item.id === id
      ? { ...item, restored: false, sessionId: undefined, disconnected: false, sshError: undefined, sshCompleting: false } : item));
    try {
      if (tab.sessionId) await invoke(`${tab.transport ?? "ssh"}_close`, { sessionId: tab.sessionId }).catch(() => {});
      if (!tabsRef.current.some(item => item.id === id)) return;
      await connectTerminal(id, tab.host, tab.transport);
    } finally { reconnectingTabs.current.delete(id); }
  };
  reconnectCurrentRef.current = () => { void reconnectTab(activeId); };

  const openSplitHost = (parentId: string, host?: Host) => {
    setSplitPickerId(null);
    const parent = tabsRef.current.find(tab => tab.id === parentId);
    if (!canSplitTab(parent) || (host && !canSplitHost(host))) return;
    const group = tabsRef.current.filter(tab => tab.id === parentId || tab.split?.parentId === parentId);
    if (group.length >= MAX_TERMINAL_PANES) return;
    const direction = group.find(tab => tab.split)?.split?.direction ?? "H";
    const plan = host && getProtocol(host.protocol)?.tab;
    const pane: Tab = {
      id: uid(),
      kind: plan?.kind === "ssh" ? "ssh" : "local",
      transport: plan?.kind === "ssh" ? plan.transport : undefined,
      protocol: host?.protocol ?? "Local",
      host,
      title: host?.name ?? "Local Terminal",
      titleKey: host ? undefined : "app.tab.localTerminal",
      split: { parentId, direction },
    };
    if (host) {
      recordRecentHost(host.id);
      if (group.some(tab => tab.host?.id === host.id)) {
        pane.host = { ...host, tunnelings: [] };
      }
    }
    setTabs(previous => [...previous, pane]);
    setActiveId(parentId);
    if (pane.kind === "ssh" && pane.host) void connectTerminal(pane.id, pane.host, pane.transport);
  };

  const sendToPane = async (parentId: string, paneId: string, command: string) => {
    const pane = tabsRef.current.find(tab => tab.id === paneId && (tab.id === parentId || tab.split?.parentId === parentId));
    const terminal = termApis.current.get(paneId);
    if (!pane || !terminal || pane.disconnected || (pane.kind === "ssh" && !pane.sessionId)) {
      throw Error(i18nT("app.split.unavailable"));
    }
    await terminal.execute(command, { focus: false });
  };

  const handleTabAction = async (id: string, action: TabAction) => {
    const tab = tabsRef.current.find(item => item.id === id);
    if (!tab || tab.split || !["ssh", "local"].includes(tab.kind)) return;
    if (action === "properties") { setActiveId(id); openRightDrawer(id, "properties"); return; }
    if (action === "rename") { setRenameTabId(id); return; }
    if (action === "splitHost") {
      if (canSplitTab(tab) && (splitPanes.get(id)?.length ?? 0) < MAX_TERMINAL_PANES - 1) setSplitPickerId(id);
      return;
    }
    if (action === "splitRight" || action === "splitDown" || action === "duplicate") {
      const direction = action === "splitRight" ? "H" : action === "splitDown" ? "V" : null;
      if (direction) {
        if (!canSplitTab(tab)) return;
        if (tabsRef.current.some(item => item.split?.parentId === id)) {
          // Changing orientation preserves the terminal and its scrollback.
          setTabs(previous => previous.map(item => item.split?.parentId === id
            ? { ...item, split: { parentId: id, direction } } : item));
          setActiveId(id);
          return;
        }
      }
      const copyId = uid();
      const copy: Tab = { id: copyId, kind: tab.kind, title: tab.title, titleKey: tab.titleKey,
        host: tab.host ? structuredClone(tab.host) : undefined, protocol: tab.protocol, transport: tab.transport };
      if (direction) {
        copy.split = { parentId: id, direction };
        // The primary connection already owns any configured local forwards.
        if (copy.host) copy.host.tunnelings = [];
      }
      setTabs(previous => [...previous, copy]);
      setActiveId(direction ? id : copyId);
      if (copy.kind === "ssh" && copy.host) {
        void connectTerminal(copyId, copy.host, copy.transport);
      }
      return;
    }
    if (action === "reconnect") { await reconnectTab(id); return; }
    const ids = tabsRef.current.filter(item => !item.split && !item.pinned && ["ssh", "local"].includes(item.kind)
      && (action === "close" ? item.id === id : action === "closeOthers" ? item.id !== id : true)).map(item => item.id);
    if (!ids.length) return;
    if (confirmClose && !await confirm(t(ids.length === 1 ? "app.confirm.closeTab" : "tabMenu.confirmCloseMany", { count: ids.length }))) return;
    for (const targetId of ids) removeTab(targetId);
    if (action === "closeOthers") setActiveId(id);
    if (action === "closeAll") setActiveId(WELCOME_ID);
  };
  splitCurrentRef.current = direction => { void handleTabAction(activeId, direction === "H" ? "splitRight" : "splitDown"); };

  // ---------------------------------------------------------------------------
  // Host dialog
  // ---------------------------------------------------------------------------

  useEffect(() => {
    setTabContext(null);
  }, [activeId, tabs]);

  const [newHostProtocol, setNewHostProtocol] = useState("SSH");
  const openNewHost = (parentId = "0", protocol?: string, mode: "dialog" | "drawer" = "dialog") => {
    const proto = protocol || "SSH";
    const defaultPort = getProtocol(proto)?.defaultPort ?? 22;
    setNewHostProtocol(proto);
    setHostDialogSeed({ id: crypto.randomUUID(), name: "", protocol: proto, host: "", port: defaultPort, username: "", remark: "",
      authentication: { type: "Password", password: "" },
      proxy: { type: "NO", host: "", port: 7890, authenticationType: "No", username: "", password: "" },
      options: { encoding: "UTF-8", heartbeatInterval: 30, tags: [], extras: {}, startupCommand: "", env: "", jumpHosts: [], sftpDefaultDirectory: "" },
      tunnelings: [], sort: 0, parentId, ownerId: "0", creatorId: "0", ownerType: "", deleted: false,
      createDate: 0, updateDate: 0 });
    setHostDialogMode(mode);
    setHostDrawerTabId(mode === "drawer" ? activeId : null);
    if (mode === "drawer") openRightDrawer(activeId, "host");
    setShowHostDialog(true);
  };
  const openNewFolder = async (parentId: string, name: string, protocol = "SSH") => {
    if (!name.trim()) return;
    try {
      await invoke("host_save", { host: { id: crypto.randomUUID(), name: name.trim(), protocol: "Folder", host: "", port: 0, username: "", remark: "",
        authentication: { type: "No", password: "" },
        proxy: { type: "NO", host: "", port: 0, authenticationType: "No", username: "", password: "" },
        options: { encoding: "UTF-8", heartbeatInterval: 0, tags: [], extras: {}, startupCommand: "", env: "", jumpHosts: [], sftpDefaultDirectory: "" },
        tunnelings: [], sort: 0, parentId, ownerId: "0", creatorId: "0", ownerType: protocol, deleted: false,
        createDate: Date.now(), updateDate: Date.now() } });
      setHostsVersion((n) => n + 1);
    } catch (e) { toast(String(e)); }
  };
  const openEditHost = (host: Host) => {
    setHostDialogSeed(host);
    setHostDialogMode("dialog");
    setHostDrawerTabId(null);
    setShowHostDialog(true);
  };
  const openEditHostDrawer = (host: Host) => {
    setHostDialogSeed(host);
    setHostDialogMode("drawer");
    setHostDrawerTabId(activeId);
    openRightDrawer(activeId, "host");
    setShowHostDialog(true);
  };
  const handleHostSaved = () => {
    if (hostDrawerTabId) closeRightDrawer(hostDrawerTabId);
    setShowHostDialog(false);
    setHostDialogMode("dialog");
    setHostDrawerTabId(null);
    setHostsVersion((n) => n + 1);
  };
  const handleHostDeleted = () => setHostsVersion((n) => n + 1);

  // ---------------------------------------------------------------------------
  // Toolbar action dispatch
  // ---------------------------------------------------------------------------

  // ---------------------------------------------------------------------------
  // Activate the single transfer tab (create if absent), auto-connect when
  // the currently active tab is an SSH terminal.
  // ---------------------------------------------------------------------------

  const activateSftpTab = useCallback(async () => {
    // Capture the current terminal tab BEFORE switching
    const current = tabs.find(t => t.id === activeId);

    // Ensure the pinned SFTP tab exists and switch to it
    setTabs(prev => {
      if (prev.find(t => t.id === SFTP_PIN_ID)) return prev;
      return [...prev, { id: SFTP_PIN_ID, kind: "sftp", title: "Transfer", titleKey: "app.tab.transfer", pinned: sftpSettings.pinTab }];
    });
    setActiveId(SFTP_PIN_ID);

    // Auto-connect only when coming from a connected SSH terminal (not telnet)
    if (current?.kind === "ssh" && (current.transport ?? "ssh") === "ssh" && current.host && current.sessionId) {
      // OSC-7 / submitted-command tracking usually already has the shell CWD.
      // The transfer view falls back to ssh_get_cwd without delaying its
      // connecting animation.
      const startDir = termCwds.current.get(current.id) ?? "";
      setSftpAutoConnect({ host: current.host, sessionId: current.sessionId, startDir, nonce: Date.now() });
    }
  }, [activeId, tabs, sftpSettings.pinTab]);
  activateSftpTabRef.current = activateSftpTab;

  const handleToolbarAction = (id: string) => {
    if (id === "note")       { toggleNotes(activeId); return; }
    if (id === "settings")   { setShowSettings(true); return; }
    if (id === "fullscreen") { toggleFullscreen(); return; }
    if (id === "sftp") {
      activateSftpTab();
      return;
    }
    if (id === "monitor") {
      setTabs(previous => previous.find(tab => tab.id === MONITOR_TAB_ID)
        ? previous
        : [...previous, { id: MONITOR_TAB_ID, kind: "monitor", title: "Monitoring", titleKey: "app.tab.monitor" }]);
      setActiveId(MONITOR_TAB_ID);
      return;
    }
  };

  const TOOLBAR_ACTIONS: ToolAction[] = [
    { id: "sftp",     icon: <TbSftp />,     title: t("app.toolbar.sftp") },
    { id: "note",     icon: <TbNote />,     title: t("app.toolbar.notes") },
    { id: "monitor",  icon: <TbMonitor />,  title: t("app.toolbar.monitor") },
    { id: "settings", icon: <TbSettings />, title: t("app.toolbar.settings") },
  ];

  // ---------------------------------------------------------------------------
  // Terminal slot content helper
  // ---------------------------------------------------------------------------

  function renderTerminal(tab: Tab) {
    if (tab.kind === "monitor") {
      const connectedSessions = Object.fromEntries(
        tabs.filter(item => item.kind === "ssh" && item.host && item.sessionId && !item.disconnected)
          .map(item => [item.host!.id, item.sessionId!]),
      );
      return <MonitorWorkspace hosts={hosts} connectedSessions={connectedSessions}/>;
    }
    if (tab.kind === "welcome") {
      // Fence layout: blank logo page instead of full WelcomeTab
      if (layoutMode === "Fence") {
        return (
          <div className="blank-logo-page">
            <img src="/icons/128x128.png" alt="Netape" className="blank-logo-img" draggable={false} />
            <div className="blank-logo-name">Netape</div>
          </div>
        );
      }
      return (
              <WelcomeTab
                hosts={hosts}
                protocol={hostProtocol}
                onProtocolChange={setHostProtocol}
                layoutMode={layoutMode}
                onOpenHost={openHost}
                onNewHost={openNewHost}
                onNewHostDrawer={(pid, proto) => openNewHost(pid, proto, "drawer")}
                onEditHost={openEditHost}
                onEditHostDrawer={openEditHostDrawer}
                onDeleteHost={handleHostDeleted}
                onNewFolder={openNewFolder}
          onRename={async (id, name) => {
            const host = hosts.find((h) => h.id === id);
            if (!host) return;
            try {
              await invoke("host_save", { host: { ...host, name, updateDate: Date.now() } });
              reloadHosts();
            } catch (e) { toast(String(e)); }
          }}
          onOpenSettings={() => setShowSettings(true)}
        />
      );
    }
    if (tab.kind === "local") {
      return (
        <div className="ai-local-terminal"><TerminalView
          key={`${tab.id}:${tab.terminalGeneration ?? 0}`}
          sessionId={`${tab.id}:${tab.terminalGeneration ?? 0}`}
          settings={termSettings}
          highlights={highlights}
          onRegister={(api) => termApis.current.set(tab.id, api)}
          uiTheme={uiTheme}
          env={tab.host?.options?.env}
          startupCmd={tab.restored ? undefined : tab.host?.options?.startupCommand}
          encoding={tab.host?.options?.encoding}
          protocol={tab.protocol}
          wslDistro={tab.host?.host}
          localShell={tab.protocol === "Local" ? termSettings.localShell : undefined}
        />{!tab.split && <div className="ai-local-actions"><button className={rightDrawers[tab.id] === "properties" ? "sb-action sb-action--active" : "sb-action"} onClick={() => void handleTabAction(tab.id, "properties")} aria-label={t("tabMenu.properties")} data-tooltip={t("tabMenu.properties")}>ⓘ</button><button className={rightDrawers[tab.id] === "ai" ? "sb-action sb-action--active" : "sb-action"} onClick={() => toggleAi(tab.id)} aria-label={aiLabel("AI 助手", "AI assistant")} data-tooltip={aiLabel("AI 助手", "AI assistant")}><AiIcon/></button></div>}</div>
      );
    }
    if (tab.kind === "sftp") {
      return <SftpView
        sessionId={tab.sessionId}
        hostname={tab.host?.name || tab.host?.host}
        hosts={hosts}
        hostProtocol={hostProtocol}
        onHostProtocolChange={setHostProtocol}
        sftpSettings={sftpSettings}
        autoConnect={tab.id === SFTP_PIN_ID ? sftpAutoConnect : null}
        onAutoConnectDone={onAutoConnectDoneCb}
        connectHost={tab.id === SFTP_PIN_ID
          ? transferConnectHost
          : (tab.host ? { host: tab.host, nonce: 1 } : null)}
      />;
    }
    if (tab.kind === "ssh") {
      const onDisconnect = () => {
        if (tabsRef.current.find(item => item.id === tab.id)?.sessionId !== tab.sessionId) return;
        if (!tab.host || !termSettings.autoReconnect) {
          setTabs(prev => prev.map(t =>
            t.id === tab.id ? { ...t, disconnected: true } : t));
          return;
        }
        setTabs(prev => prev.map(t => t.id === tab.id
          ? { ...t, sessionId: undefined, sshError: undefined, sshCompleting: false, disconnected: false }
          : t
        ));
        autoReconnect(tab.id, tab.host, tab.transport ?? "ssh");
      };
      const sysOpen = rightDrawers[tab.id] === "monitor" && (tab.transport ?? "ssh") === "ssh";
      return (
        <div className={"ssh-terminal-frame drawer-side-" + drawerSide + (sysOpen && drawerMaximized ? " drawer-fullscreen" : "")}>
          {/* Main column: terminal fills full height, stats bar floats on top */}
          <div className="terminal-main">
            <SshTerminalView
              sessionId={tab.sessionId}
              settings={termSettings}
              highlights={highlights}
              onRegister={(api) => termApis.current.set(tab.id, api)}
              onCwdChange={(cwd) => termCwds.current.set(tab.id, cwd)}
              uiTheme={uiTheme}
              transport={tab.transport ?? "ssh"}
              onDisconnect={onDisconnect}
              onToggleSearch={() => setTabSearchOpen(p => ({ ...p, [tab.id]: !p[tab.id] }))}
              onRegisterFind={(api) => findApisRef.current.set(tab.id, api)}
              onReconnect={tab.host && !termSettings.autoReconnect ? () => {
                setTabs(prev => prev.map(t =>
                  t.id === tab.id ? { ...t, disconnected: false } : t
                ));
                void connectTerminal(tab.id, tab.host!, tab.transport);
              } : undefined}
            />
            {/* Status bar floats over terminal (position:absolute in CSS) */}
            <ServerStatsBar
              sessionId={tab.sessionId}
              host={tab.host}
              onSystem={!tab.split && (tab.transport ?? "ssh") === "ssh" ? () => openRightDrawer(tab.id, "monitor", true) : undefined}
              systemOpen={sysOpen}
              onAi={tab.split ? undefined : () => toggleAi(tab.id)}
              aiOpen={rightDrawers[tab.id] === "ai"}
              searchOpen={tabSearchOpen[tab.id] ?? false}
              searchQuery={tabSearchQuery[tab.id] ?? ""}
              onSearchToggle={tab.transport !== "telnet" ? () => {
                const wasOpen = tabSearchOpen[tab.id];
                if (wasOpen) { findApisRef.current.get(tab.id)?.clearHighlight(); setTabSearchQuery(p => ({ ...p, [tab.id]: "" })); }
                setTabSearchOpen(p => ({ ...p, [tab.id]: !p[tab.id] }));
              } : undefined}
              onSearchQueryChange={(q) => setTabSearchQuery(p => ({ ...p, [tab.id]: q }))}
              onFindNext={(q) => findApisRef.current.get(tab.id)?.findNext(q)}
              onFindPrev={(q) => findApisRef.current.get(tab.id)?.findPrev(q)}
              onSearchClose={() => {
                findApisRef.current.get(tab.id)?.clearHighlight();
                setTabSearchOpen(p => ({ ...p, [tab.id]: false }));
                setTabSearchQuery(p => ({ ...p, [tab.id]: "" }));
              }}
            />
            {!tab.sessionId && (
              <div style={{ position: "absolute", inset: 0 }}>
                <SshConnectingOverlay
                  host={tab.host!}
                  error={tab.sshError ?? (tab.restored ? t("ssh.connecting.restored") : undefined)}
                  completed={tab.sshCompleting}
                  defaultShowLogs={termSettings.startupLogs}
                  onReconnect={() => {
                    setTabs((prev) => prev.map((t) =>
                      t.id === tab.id ? { ...t, restored: false, sshError: undefined, sessionId: undefined, sshCompleting: false } : t
                    ));
                    void connectTerminal(tab.id, tab.host!, tab.transport);
                  }}
                  onClose={() => removeTab(tab.id)}
                />
              </div>
            )}
          </div>
          {/* System sidebar + drag handle */}
          {sysOpen && (
            <>
              <SysbarResizer sysbarWidth={sysbarWidth} onWidthChange={setSysbarWidth} side={drawerSide} />
              <SystemSidebar
                sessionId={tab.sessionId}
                onClose={() => closeRightDrawer(tab.id)}
                width={sysbarWidth}
                headerActions={renderDrawerControls()}
              />
            </>
          )}
        </div>
      );
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  const activeDrawerKind = rightDrawers[activeId] ?? null;
  const externalDrawerMaximized = drawerMaximized && activeDrawerKind !== null && activeDrawerKind !== "monitor";

  return (
    <div className={`netape-app${isFullscreen ? " app-fullscreen" : ""}${isMac ? " app-macos" : ""}`}>
      <GlobalTooltip />
      <GlobalToast />

      {/* ── Sidebar (Fence layout) ─────────────────────── */}
      {sidebarVisible && (
        <>
          <Sidebar
            hosts={hosts}
            protocol={hostProtocol}
            onProtocolChange={setHostProtocol}
            onToggle={toggleSidebar}
            onOpenHost={openHost}
            onEditHost={openEditHost}
            onDeleteHost={handleHostDeleted}
            onNewHost={openNewHost}
            onNewFolder={openNewFolder}
            onRefresh={reloadHosts}
            width={sidebarWidth}
          />
          <div className="split-handle" onMouseDown={onSidebarResizerMouseDown} />
        </>
      )}

      {/* ── Right ─────────────────────────────────────────────── */}
      <div className="fence-main">

        {/* ── Tab bar with integrated window controls ── */}
        <div
          className={[
            "tabbar",
            isMac ? "tabbar--macos" : "",
            layoutMode === "Fence" ? "tabbar--fence" : "",
            isWindowMaximized || isMacWindowExpanded ? "tabbar--maximized" : "",
            layoutMode === "Fence" && !sidebarVisible ? "tabbar--sidebar-collapsed" : "",
          ].filter(Boolean).join(" ")}
          onMouseDown={handleTabbarMouseDown}
        >

          {/* Show the sidebar expand button only in Fence layout. */}
          {layoutMode === "Fence" && !sidebarVisible && !isFullscreen && (
            <button
              className="sidebar-toggle-inline"
              onClick={toggleSidebar}
              data-tooltip={t("app.sidebar.show")}
              aria-label={t("app.sidebar.show")}
            >
              <SidebarPanelIcon />
            </button>
          )}

          {/* Fixed home tab — always visible, never scrolls away */}
          {layoutMode !== "Fence" && (
            <div
              className={`tab tab--pinned tab-home tab-home--fixed${activeId === WELCOME_ID ? " active" : ""}`}
              onClick={() => setActiveId(WELCOME_ID)}
              data-tooltip={t("app.tab.home")}
            >
              <span className="tab-icon">⌂</span>
              <span className="tab-title">{t("app.tab.home")}</span>
            </div>
          )}

          {/* In fullscreen mode, keep the pinned transfer tab next to Home. */}
          {layoutMode !== "Fence" && tabs.filter(t => t.pinned && t.kind === "sftp").map(tab => (
            <div
              key={tab.id}
              className={`tab tab--pinned tab-sftp-pinned${activeId === tab.id ? " active" : ""}`}
              onClick={() => setActiveId(SFTP_PIN_ID)}
              data-tooltip={translatedTabTitle(tab, t)}
            >
              <span className="tab-icon"><TabSftpIcon /></span>
              <span className="tab-title">{translatedTabTitle(tab, t)}</span>
            </div>
          ))}

          {/* Left scroll arrow */}
          {canScrollLeft && (
            <button className="tab-scroll-btn tab-scroll-btn--l"
              onClick={() => tabsScrollRef.current?.scrollBy({ left: -160, behavior: "smooth" })}>‹</button>
          )}

          {/* Scrollable tabs (home tab and pinned tabs excluded from fixed rendering) */}
          <div className="tabbar-tabs" ref={tabsScrollRef} onWheel={onTabsWheel}>
            {/* In Fence layout, render the pinned transfer tab first in the scroll area. */}
            {layoutMode === "Fence" && tabs.filter(t => t.pinned && t.kind === "sftp").map(tab => (
              <div
                key={tab.id}
                data-tabid={tab.id}
                className={`tab tab--pinned${activeId === tab.id ? " active" : ""}`}
                onClick={() => setActiveId(SFTP_PIN_ID)}
                data-tooltip={translatedTabTitle(tab, t)}
              >
                <span className="tab-icon"><TabSftpIcon /></span>
                <span className="tab-title">{translatedTabTitle(tab, t)}</span>
              </div>
            ))}
            {tabs.filter(tab => tab.id !== WELCOME_ID && !tab.pinned && !tab.split).map((tab) => (
              <div
                key={tab.id}
                data-tabid={tab.id}
                className={[
                  "tab",
                  tab.id === activeId   ? "active"         : "",
                  tab.id === WELCOME_ID ? "tab-home"        : "",
                  splitPanes.has(tab.id) ? "tab-split"      : "",
                  dragOverId === tab.id ? "tab--drag-over"  : "",
                  dragSrcId  === tab.id ? "tab--dragging"   : "",
                ].filter(Boolean).join(" ")}
                onClick={() => setActiveId(tab.id)}
                onDoubleClick={event => {
                  if ((event.target as Element).closest("button")) return;
                  event.stopPropagation();
                  void handleTabAction(tab.id, "duplicate");
                }}
                onPointerDown={e => startTabDrag(e, tab.id)}
                onContextMenu={event => {
                  if (!["ssh", "local"].includes(tab.kind)) return;
                  event.preventDefault();
                  event.stopPropagation();
                  setTabContext({ id: tab.id, x: event.clientX, y: event.clientY });
                }}
                data-tooltip={translatedTabTitle(tab, t)}
              >
                <span className="tab-icon">
                  {tab.id === WELCOME_ID ? "⌂" : tab.kind === "monitor" ? <TbMonitor /> : tab.kind === "sftp" ? <TabSftpIcon /> : <TerminalWindowIcon />}
                </span>
                <span className="tab-title">{translatedTabTitle(tab, t)}</span>
                {(splitPanes.get(tab.id)?.length ?? 0) > 1 ? (
                  <span className="tab-split-indicator" data-tooltip={t("app.split.paneCount", { count: (splitPanes.get(tab.id)?.length ?? 0) + 1 })}>▦</span>
                ) : splitPanes.has(tab.id) && (
                  <span className="tab-split-indicator" data-tooltip={t(splitPanes.get(tab.id)?.[0].split?.direction === "H" ? "tabMenu.splitRight" : "tabMenu.splitDown")}>
                    {splitPanes.get(tab.id)?.[0].split?.direction === "H" ? "◫" : "⬓"}
                  </span>
                )}
                {(tab.kind === "ssh" || tab.kind === "local") && (
                  <span className={`tab-status-dot tab-status-dot--${
                    tab.kind === "local"               ? "green"
                    : tab.sshError || tab.disconnected ? "red"
                    : tab.sessionId                    ? "green"
                    : "yellow"
                  }`}/>
                )}
                {tab.id !== WELCOME_ID && (
                  <button className="tab-close" onClick={(e) => closeTab(tab.id, e)} data-tooltip={t("app.tabClose")}>×</button>
                )}
              </div>
            ))}
            {/* + inside scroll area when no overflow */}
            {!hasOverflow && (
              <button className="tab-add" onClick={() => setNewTermOpen(true)} data-tooltip={t("terminal.new")}>+</button>
            )}
          </div>

          {/* Right scroll arrow */}
          {canScrollRight && (
            <button className="tab-scroll-btn tab-scroll-btn--r"
              onClick={() => tabsScrollRef.current?.scrollBy({ left: 160, behavior: "smooth" })}>›</button>
          )}

          {/* Overflow controls: dropdown ▾ and + appear only when tabs overflow */}
          {hasOverflow && (<>
            <button
              ref={dropdownBtnRef}
              className={`tab-dropdown-btn${dropdownOpen ? " open" : ""}`}
              onClick={openTabDropdown}
              data-tooltip={t("app.tabList")}
            >▾</button>
            <button className="tab-add tab-add--fixed" onClick={() => setNewTermOpen(true)} data-tooltip={t("terminal.new")}>+</button>
          </>)}

          {dropdownOpen && createPortal(
            <div
              ref={dropdownPanelRef}
              className="tab-dropdown-panel"
              style={{ top: dropdownPos.top, right: dropdownPos.right }}
              onMouseDown={e => e.stopPropagation()}
            >
              {tabs.filter(t => !(t.id === WELCOME_ID && layoutMode === "Fence") && !t.pinned && !t.split).map(tab => (
                <div
                  key={tab.id}
                  className={[
                    "tab-dropdown-item",
                    tab.id === activeId      ? "active"    : "",
                    hiddenTabIds.has(tab.id) ? "is-hidden" : "",
                  ].filter(Boolean).join(" ")}
                  onClick={() => {
                    setActiveId(tab.id);
                    setDropdownOpen(false);
                    // Wait one frame for React to apply the new activeId before scrolling
                    requestAnimationFrame(() => scrollTabIntoView(tab.id));
                  }}
                >
                  <span className="tab-icon">
                    {tab.id === WELCOME_ID ? "⌂" : tab.kind === "monitor" ? <TbMonitor /> : tab.kind === "sftp" ? <TabSftpIcon /> : <TerminalWindowIcon />}
                  </span>
                  <span className="tab-dropdown-title">{translatedTabTitle(tab, t)}</span>
                  {hiddenTabIds.has(tab.id) && <span className="tab-hidden-dot" />}
                </div>
              ))}
            </div>,
            document.body
          )}

          {/* Trailing: feature actions */}
          <div className="tabbar-actions">
            {TOOLBAR_ACTIONS.map((a) => (
              <button
                key={a.id}
                className={[
                  "tbaction",
                  a.disabled ? "tbaction-disabled" : "",
                  a.toggle && isFullscreen && a.id === "fullscreen" ? "tbaction-active" : "",
                  a.id === "note" && (noteDrawerTabIds.has(activeId) || noteModalTabId === activeId) ? "tbaction-active" : "",
                ].filter(Boolean).join(" ")}
                data-tooltip={a.disabled ? `${a.title}` : a.title}
                onClick={() => !a.disabled && handleToolbarAction(a.id)}
                tabIndex={a.disabled ? -1 : 0}
              >
                {a.icon}
              </button>
            ))}
          </div>

          {/* Window controls (Windows/Linux custom titlebar only) */}
          {!isMac && (
            <div className="winctrls">
              <>
                <button className="wctrl wctrl-min" onMouseDown={(e) => e.stopPropagation()} onClick={() => appWindow.minimize()} data-tooltip={t("app.window.minimize")}>
                  <WcMin />
                </button>
                <button className="wctrl wctrl-max" onMouseDown={(e) => e.stopPropagation()} onClick={async () => {
                  if (isWindowMaximized) {
                    await appWindow.unmaximize();
                    await appWindow.setSize(new LogicalSize(1024, 720));
                    await appWindow.center();
                  } else {
                    await appWindow.maximize();
                  }
                }} data-tooltip={isWindowMaximized ? t("app.window.restore") : t("app.window.maximize")}>
                  {isWindowMaximized ? <WcRestore /> : <WcMax />}
                </button>
                <button className="wctrl wctrl-close" onMouseDown={(e) => e.stopPropagation()} onClick={handleWindowClose} data-tooltip={t("app.window.close")}>
                  <WcClose />
                </button>
              </>
            </div>
          )}
        </div>

        {/* ── Content ─────────────────────────────────────────── */}
        <div className={"content-with-note drawer-side-" + drawerSide + (externalDrawerMaximized ? " drawer-fullscreen" : "")}>
        <main className="content">
          {tabs.filter(tab => !tab.split).map((tab) => {
            const secondary = splitPanes.get(tab.id) ?? [];
            const dir = secondary[0]?.split?.direction;
            const panes = [tab, ...secondary];
            const columns = panes.length > 4 ? 3 : 2;
            const grid = panes.length > 2;
            return (
              <div
                key={tab.id}
                className="terminal-slot"
                style={{ display: tab.id === activeId ? "flex" : "none" }}
              >
                <div className={`terminal-split-layout${dir ? ` split-active split-${dir}` : ""}${grid ? ` split-grid split-grid--${columns}` : ""}`}>
                  {panes.map((pane, index) => (
                    <Fragment key={pane.id}>
                      {dir && !grid && index > 0 && <div
                        className={`split-divider split-divider--${dir}`}
                        onPointerDown={event => {
                          if (event.button !== 0) return;
                          event.preventDefault();
                          event.currentTarget.setPointerCapture(event.pointerId);
                        }}
                        onPointerMove={event => resizeSplit(panes[index - 1].id, pane.id, dir, event)}
                      />}
                      <div className={`terminal-pane terminal-pane--${index === 0 ? "primary" : "split"}`}
                        style={{ flexGrow: dir && !grid ? splitSizes[pane.id] ?? 1 : 1 }}>
                        {dir && <div className="split-pane-header">
                          <span className="split-pane-title" title={translatedTabTitle(pane, t)}>{index + 1}. {translatedTabTitle(pane, t)}</span>
                          {pane.split && <button type="button" className="split-pane-close"
                            onClick={() => removeTab(pane.id)}
                            aria-label={t("app.split.closeTip")} data-tooltip={t("app.split.closeTip")}>✕</button>}
                        </div>}
                        <div className="split-pane-content">{renderTerminal(pane)}</div>
                      </div>
                    </Fragment>
                  ))}
                </div>
                {dir && <PaneSendBar
                  panes={panes.map(pane => ({
                    id: pane.id,
                    title: translatedTabTitle(pane, t),
                    detail: pane.host?.host || pane.protocol,
                    ready: pane.kind === "local" || (!!pane.sessionId && !pane.disconnected),
                  }))}
                  maxPanes={MAX_TERMINAL_PANES}
                  onAddPane={() => setSplitPickerId(tab.id)}
                  onSend={(paneId, command) => sendToPane(tab.id, paneId, command)}
                />}
              </div>
            );
          })}
        </main>
        {tabs.filter(tab => aiTabs.has(tab.id)).map(tab => {
          const visible = tab.id === activeId && rightDrawers[tab.id] === "ai";
          return <div key={`ai:${tab.id}`} style={{display:visible?"contents":"none"}}>
            <HostDrawerResizer width={aiWidth} onWidthChange={setAiWidth} side={drawerSide}/>
            <Suspense fallback={<aside className="ai-panel" style={{width:aiWidth}}/>}><AiPanel tabId={tab.id} scope={tab.host ? `host:${tab.host.id}` : `local:${tab.protocol ?? "Local"}`}
              title={translatedTabTitle(tab,t)} protocol={tab.transport === "telnet" ? "Telnet" : tab.protocol ?? (tab.kind === "local" ? "Local" : "SSH")}
              sessionId={tab.kind === "local" ? `${tab.id}:${tab.terminalGeneration ?? 0}` : tab.sessionId} connected={tab.kind === "local" || (!!tab.sessionId && !tab.disconnected)} visible={visible} width={aiWidth}
              getTerminal={() => termApis.current.get(tab.id)} getCwd={() => termCwds.current.get(tab.id) ?? ""}
              onClose={() => closeRightDrawer(tab.id)} onSettings={() => {setSettingsInitialSection("ai");setShowSettings(true);}}
              headerActions={renderDrawerControls()}/></Suspense>
          </div>;
        })}
        {rightDrawers[activeId] === "properties" && (() => {
          const tab = tabs.find(item => item.id === activeId);
          return tab ? <>
            <HostDrawerResizer width={hostDrawerWidth} onWidthChange={setHostDrawerWidth} side={drawerSide}/>
            <TerminalProperties key={tab.id} title={translatedTabTitle(tab, t)} protocol={tab.protocol ?? (tab.kind === "local" ? "Local" : "SSH")}
              hosts={hosts} localShell={tab.kind === "local" ? termSettings.localShell : undefined}
              host={tab.host} sessionId={tab.sessionId} width={hostDrawerWidth} onClose={() => closeRightDrawer(activeId)}
              headerActions={renderDrawerControls()}/>
          </> : null;
        })()}
        {showHostDialog && hostDialogMode === "drawer" && hostDrawerTabId === activeId && rightDrawers[activeId] === "host" && (
          <>
            <HostDrawerResizer width={hostDrawerWidth} onWidthChange={setHostDrawerWidth} side={drawerSide} />
            <HostDialog
              key={hostDialogSeed?.id}
              host={hostDialogSeed}
              hosts={hosts}
              mode="drawer"
              drawerWidth={hostDrawerWidth}
              initialProtocol={!hostDialogSeed?.createDate ? newHostProtocol : undefined}
              headerActions={renderDrawerControls()}
              onSave={handleHostSaved}
              onClose={() => {
                closeRightDrawer(activeId);
                setShowHostDialog(false);
                setHostDialogMode("dialog");
                setHostDrawerTabId(null);
              }}
            />
          </>
        )}
        {noteDrawerTabIds.has(activeId) && (
          <div className="note-drawer-group">
            <NoteDrawerResizer width={noteDrawerWidth} onWidthChange={setNoteDrawerWidth} side={drawerSide} />
            <div className="note-drawer-slot">
              <NoteDialog width={noteDrawerWidth} onClose={() => closeRightDrawer(activeId)}
                sidebarWidth={noteSidebarWidth} onSidebarWidthChange={setNoteSidebarWidth}
                sidebarCollapsed={noteSidebarCollapsed} onSidebarCollapsedChange={setNoteSidebarCollapsed}
                headerActions={renderDrawerControls()} />
            </div>
          </div>
        )}
        </div>
      </div>

      {/* ── Dialogs ─────────────────────────────────────────── */}
      {tabContext && <TabContextMenu x={tabContext.x} y={tabContext.y}
        canSplit={canSplitTab(tabs.find(tab => tab.id === tabContext.id))}
        splitCount={splitPanes.get(tabContext.id)?.length ?? 0}
        canAddPane={(splitPanes.get(tabContext.id)?.length ?? 0) < MAX_TERMINAL_PANES - 1}
        onClose={() => setTabContext(null)} onAction={action => void handleTabAction(tabContext.id, action)}/>}
      {renameTabId && <NameDialog title={t("tabMenu.rename")}
        initialValue={translatedTabTitle(tabs.find(tab => tab.id === renameTabId) ?? { title: "" } as Tab, t)}
        onClose={() => setRenameTabId(null)} onConfirm={title => {
          setTabs(previous => previous.map(tab => tab.id === renameTabId ? { ...tab, title, titleKey: undefined } : tab));
          setRenameTabId(null);
        }}/>}
      {showHostDialog && hostDialogMode !== "drawer" && (
        <HostDialog
          key={hostDialogSeed?.id}
          host={hostDialogSeed}
          hosts={hosts}
          mode={hostDialogMode}
          initialProtocol={!hostDialogSeed?.createDate ? newHostProtocol : undefined}
          onSave={handleHostSaved}
          onClose={() => {
            setShowHostDialog(false);
            setHostDialogMode("dialog");
            setHostDrawerTabId(null);
          }}
        />
      )}
      {showNewGroupDialog && (
        <NewGroupDialog
          onClose={() => setShowNewGroupDialog(false)}
          onConfirm={(name) => {
            void openNewFolder("0", name);
            setShowNewGroupDialog(false);
          }}
        />
      )}
      {newTermOpen && (
        <NewTerminalDialog
          hosts={hosts}
          protocol={hostProtocol}
          onProtocolChange={setHostProtocol}
          onPickHost={(h) => { setNewTermOpen(false); openHost(h); }}
          onNewHost={() => { setNewTermOpen(false); openNewHost(undefined, "SSH"); }}
          onLocalTerminal={() => { setNewTermOpen(false); openLocalTerminal(); }}
          onClose={() => setNewTermOpen(false)}
        />
      )}
      {splitPickerId && <NewTerminalDialog
        hosts={hosts}
        protocol={hostProtocol}
        onProtocolChange={setHostProtocol}
        treeCanPick={canSplitHost}
        title={t("tabMenu.splitHost")}
        onPickHost={host => openSplitHost(splitPickerId, host)}
        onLocalTerminal={() => openSplitHost(splitPickerId)}
        onClose={() => setSplitPickerId(null)}
      />}
      {noteModalTabId === activeId && (
        <NoteDialog mode="dialog" onClose={() => setNoteModalTabId(null)} />
      )}
      {showSettings && (
        <SettingsDialog
          initialSection={settingsInitialSection}
          onClose={() => { setShowSettings(false); setSettingsInitialSection("appearance"); }}
          onApply={handleSettingApply}
          onHighlightsChange={reloadHighlights}
          onShortcutsChange={setShortcutOverrides}
        />
      )}
      {/* Global SSH keyboard-interactive prompt (self-listening) */}
      <KeyboardInteractiveDialog />
      <SshHostKeyDialog />
      {/* ── Connection error toast ───────────────────────────── */}
      {connectError && (
        <div
          style={{
            position: "fixed", bottom: 24, left: "50%", transform: "translateX(-50%)",
            background: "#c0392b", color: "#fff", padding: "10px 20px", borderRadius: 6,
            zIndex: 9999, maxWidth: 480, boxShadow: "0 4px 12px rgba(0,0,0,0.4)",
            display: "flex", alignItems: "center", gap: 12,
          }}
          onClick={() => setConnectError(null)}
        >
          <span style={{ flex: 1 }}>{connectError}</span>
          <span style={{ cursor: "pointer", opacity: 0.8 }}>✕</span>
        </div>
      )}

      {confirmState && (
        <ConfirmDialog
          message={confirmState.message}
          onOk={handleOk}
          onCancel={handleCancel}
          okText={t("app.window.close")}
          okDanger={false}
        />
      )}
    </div>
  );
}
