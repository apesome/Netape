import { t as i18nT } from "../i18n";

export type DrawerSide = "left" | "right";

export default function DrawerControls({
  side, maximized, onToggleSide, onToggleMaximize,
}: {
  side: DrawerSide;
  maximized: boolean;
  onToggleSide: () => void;
  onToggleMaximize: () => void;
}) {
  const moveLabel = i18nT(side === "right" ? "drawer.moveLeft" : "drawer.moveRight");
  const sizeLabel = i18nT(maximized ? "drawer.restore" : "drawer.fullscreen");
  return (
    <div className="drawer-controls">
      <button type="button" className="drawer-control-btn" onClick={onToggleSide}
        aria-label={moveLabel} data-tooltip={moveLabel}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" aria-hidden="true">
          <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.5"/>
          <path d={side === "right" ? "M10 3v10" : "M6 3v10"}/>
          <path d={side === "right" ? "M6.5 6.1 4.7 8l1.8 1.9" : "M9.5 6.1 11.3 8l-1.8 1.9"} strokeLinecap="round"/>
        </svg>
      </button>
      <button type="button" className="drawer-control-btn" onClick={onToggleMaximize}
        aria-label={sizeLabel} data-tooltip={sizeLabel} aria-pressed={maximized}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {maximized
            ? <><path d="M6 2.5v3.5H2.5"/><path d="M10 2.5V6h3.5"/><path d="M6 13.5V10H2.5"/><path d="M10 13.5V10h3.5"/></>
            : <><path d="M6 2.5H2.5V6"/><path d="M10 2.5h3.5V6"/><path d="M6 13.5H2.5V10"/><path d="M10 13.5h3.5V10"/></>}
        </svg>
      </button>
    </div>
  );
}
