import { useState, type CSSProperties } from "react";
import { compareHostOrder } from "../hostTreeOrder";
import { useT } from "../i18n";
import { getTreeExpanded } from "../store/treeStore";
import type { Host } from "../types";
import { TerminalWindowIcon } from "./icons";

type HostBranch = { host: Host; children: HostBranch[]; count: number };

function countHosts(branches: HostBranch[]) {
  return branches.reduce((count, branch) => count + branch.count, 0);
}

function hostAddress(host: Host): string {
  const address = host.host || host.protocol;
  const port = host.port > 0 ? `:${host.port}` : "";
  const username = host.username ? `${host.username}@` : "";
  return `${username}${address}${port}`;
}

export default function HostSelectionTree({ hosts, canPick, filter, emptyLabel, onPick }: {
  hosts: Host[];
  canPick: (host: Host) => boolean;
  filter: string;
  emptyLabel: string;
  onPick: (host: Host) => void;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(() => new Set(getTreeExpanded()));
  const [rootExpanded, setRootExpanded] = useState(true);
  const query = filter.trim().toLowerCase();
  const childrenByParent = new Map<string, Host[]>();
  for (const host of hosts) {
    if (host.deleted) continue;
    const parentId = host.parentId || "0";
    const siblings = childrenByParent.get(parentId);
    if (siblings) siblings.push(host);
    else childrenByParent.set(parentId, [host]);
  }

  function collect(parentId: string, parentMatches = false): HostBranch[] {
    const branches: HostBranch[] = [];
    const siblings = childrenByParent.get(parentId) ?? [];
    for (const host of siblings.sort(compareHostOrder)) {
      if (host.protocol === "Folder") {
        const matches = parentMatches || host.name.toLowerCase().includes(query);
        const children = collect(host.id, matches);
        if (children.length) branches.push({ host, children, count: countHosts(children) });
      } else if (canPick(host) && (parentMatches || `${host.name} ${hostAddress(host)}`.toLowerCase().includes(query))) {
        branches.push({ host, children: [], count: 1 });
      }
    }
    return branches;
  }

  function groupLabel(name: string, count: number) {
    return <span className="tree-label-group">
      <span className="new-term-row-name">{name}</span>
      <span className="tree-count-tag" aria-label={t("host.groupHostCount", { count })}>{count}</span>
    </span>;
  }

  function renderNodes(branches: HostBranch[], depth: number) {
    return <ul className="host-selection-tree-list">
      {branches.map(({ host, children, count }) => {
        const folder = children.length > 0;
        const open = folder && (!!query || expanded.has(host.id));
        return <li key={host.id}>
          <button type="button" className="new-term-row host-selection-row"
            style={{ "--host-selection-depth": depth } as CSSProperties}
            aria-expanded={folder ? open : undefined}
            data-tooltip={folder ? host.name : `${host.name} · ${hostAddress(host)}`}
            onClick={() => {
              if (!folder) { onPick(host); return; }
              if (query) return;
              setExpanded(current => {
                const next = new Set(current);
                if (next.has(host.id)) next.delete(host.id);
                else next.add(host.id);
                return next;
              });
            }}>
            <span className="host-selection-chevron" aria-hidden="true">{folder ? (open ? "▾" : "▸") : ""}</span>
            <span className="new-term-row-icon" aria-hidden="true">
              {folder ? <span className="host-selection-folder-icon" /> : <TerminalWindowIcon />}
            </span>
            {folder ? groupLabel(host.name, count) : <span className="new-term-row-info">
              <span className="new-term-row-name">{host.name}</span>
              <span className="new-term-row-sub">{hostAddress(host)}</span>
            </span>}
          </button>
          {open && renderNodes(children, depth + 1)}
        </li>;
      })}
    </ul>;
  }

  const branches = collect("0");
  const rootOpen = !!query || rootExpanded;
  return <>
    <button type="button" className="new-term-row host-selection-row"
      aria-expanded={rootOpen} data-tooltip={t("host.root")}
      onClick={() => { if (!query) setRootExpanded(current => !current); }}>
      <span className="host-selection-chevron" aria-hidden="true">{rootOpen ? "▾" : "▸"}</span>
      <span className="new-term-row-icon" aria-hidden="true">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
          strokeLinecap="round" strokeLinejoin="round">
          <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
          <circle cx="12" cy="7" r="4" />
        </svg>
      </span>
      {groupLabel(t("host.root"), countHosts(branches))}
    </button>
    {rootOpen && (branches.length ? renderNodes(branches, 1) : <div className="new-term-empty">{emptyLabel}</div>)}
  </>;
}
