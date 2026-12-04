import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";

type Pane = { id: string; title: string; detail?: string; ready: boolean };

export default function PaneSendBar({ panes, maxPanes, onAddPane, onSend }: {
  panes: Pane[];
  maxPanes: number;
  onAddPane: () => void;
  onSend: (paneId: string, command: string) => Promise<void>;
}) {
  const t = useT();
  const [command, setCommand] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState<Record<string, string | null>>({});
  const paneScrollerRef = useRef<HTMLDivElement>(null);
  const paneListRef = useRef<HTMLDivElement>(null);
  const paneItemsRef = useRef<HTMLDivElement>(null);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const inFlight = useRef(false);
  const targets = panes.filter(pane => pane.ready && selected.has(pane.id));
  const readyCount = panes.filter(pane => pane.ready).length;
  const selectedCount = panes.filter(pane => selected.has(pane.id)).length;
  const allReadySelected = readyCount > 0 && targets.length === readyCount;
  const invalidCommand = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(command);

  // A closed pane cannot stay selected when the group changes.
  const paneIds = panes.map(pane => pane.id).join(" ");
  useEffect(() => {
    const currentIds = new Set(paneIds.split(" "));
    setSelected(current => new Set([...current].filter(id => currentIds.has(id))));
    setResults(current => Object.fromEntries(Object.entries(current).filter(([id]) => currentIds.has(id))));
  }, [paneIds]);

  useEffect(() => {
    const scroller = paneScrollerRef.current;
    const list = paneListRef.current;
    const items = paneItemsRef.current;
    if (!scroller || !list || !items) return;

    const updatePaneScrollState = () => {
      setIsOverflowing(items.offsetWidth > scroller.clientWidth);
      setCanScrollLeft(list.scrollLeft > 0.5);
      setCanScrollRight(list.scrollLeft + list.clientWidth < list.scrollWidth - 0.5);
    };

    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey || list.scrollWidth <= list.clientWidth) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? list.clientWidth : 1;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      list.scrollLeft += delta * unit;
    };

    const resizeObserver = new ResizeObserver(updatePaneScrollState);
    resizeObserver.observe(list);
    resizeObserver.observe(items);
    list.addEventListener("scroll", updatePaneScrollState, { passive: true });
    list.addEventListener("wheel", handleWheel, { passive: false });
    updatePaneScrollState();
    return () => {
      resizeObserver.disconnect();
      list.removeEventListener("scroll", updatePaneScrollState);
      list.removeEventListener("wheel", handleWheel);
    };
  }, []);

  function scrollPanes(direction: -1 | 1) {
    const list = paneListRef.current;
    if (list) list.scrollBy({ left: direction * list.clientWidth * 0.8, behavior: "smooth" });
  }

  async function send() {
    if (inFlight.current || !command.trim() || invalidCommand || targets.length === 0) return;
    inFlight.current = true;
    setSending(true);
    const outcomes = await Promise.allSettled(targets.map(pane => onSend(pane.id, command)));
    const rows: Record<string, string | null> = {};
    outcomes.forEach((outcome, index) => {
      rows[targets[index].id] = outcome.status === "fulfilled" ? null : String(outcome.reason);
    });
    setResults(current => ({ ...current, ...rows }));
    setCommand("");
    inFlight.current = false;
    setSending(false);
  }

  return (
    <section className="pane-send-bar" aria-label={t("app.split.send")}>
      <div className="pane-send-summary">
        <button type="button" className="btn-sm" disabled={panes.length >= maxPanes}
          onClick={onAddPane}>{t("tabMenu.splitHost")}</button>
        <span className="pane-send-status" data-tooltip={t("app.split.paneCount", { count: panes.length })}>
          {panes.length}/{maxPanes}
        </span>
        <span aria-live="polite">{sending ? t("app.split.sending") : t("app.split.selected", { count: selectedCount })}</span>
        <div className="pane-send-command">
          <button type="button" className="btn-sm" disabled={sending || (readyCount === 0 && selectedCount === 0)}
            onClick={() => setSelected(current => {
              if (allReadySelected || readyCount === 0) return new Set();
              return new Set([...current, ...panes.filter(pane => pane.ready).map(pane => pane.id)]);
            })}>
            {allReadySelected || (readyCount === 0 && selectedCount > 0) ? t("app.split.clearSelection") : t("app.split.selectAll")}
          </button>
          <textarea rows={1} className="hf-ctrl" value={command} spellCheck={false} readOnly={sending}
            aria-label={t("app.split.command")} placeholder={t("app.split.command")}
            aria-invalid={invalidCommand} onChange={event => { setCommand(event.target.value); setResults({}); }} />
          <button type="button" className="btn-sm btn-primary" disabled={sending || invalidCommand || !command.trim() || targets.length === 0}
            onClick={() => void send()}>{t("app.split.execute")}</button>
        </div>
      </div>
      <div className="pane-send-scroller" ref={paneScrollerRef} data-overflowing={isOverflowing}>
        <button type="button" className="pane-send-scroll-button" aria-label={t("app.split.scrollLeft")}
          data-tooltip={t("app.split.scrollLeft")} disabled={!canScrollLeft} onClick={() => scrollPanes(-1)}>‹</button>
        <div className="pane-send-list" ref={paneListRef}>
          <div className="pane-send-list-items" ref={paneItemsRef}>
            {panes.map((pane, index) => {
              const result = results[pane.id];
              const status = result === null ? t("app.split.sent") : result ?? (!pane.ready ? t("app.split.unavailable") : "");
              return (
                <label key={pane.id} className="pane-send-target" data-tooltip={[pane.detail, status].filter(Boolean).join(" · ")}>
                  <input type="checkbox" checked={selected.has(pane.id)} disabled={sending || (!pane.ready && !selected.has(pane.id))}
                    onChange={event => {
                      const checked = event.target.checked;
                      setSelected(current => {
                        const next = new Set(current);
                        if (checked) next.add(pane.id);
                        else next.delete(pane.id);
                        return next;
                      });
                    }} />
                  <span>{index + 1}. {pane.title}</span>
                  {status && <span className={result ? "pane-send-error" : "pane-send-status"}>
                    {result ? t("app.split.sendFailed") : status}
                    {result && <span className="pane-send-result-detail">{result}</span>}
                  </span>}
                </label>
              );
            })}
          </div>
        </div>
        <button type="button" className="pane-send-scroll-button" aria-label={t("app.split.scrollRight")}
          data-tooltip={t("app.split.scrollRight")} disabled={!canScrollRight} onClick={() => scrollPanes(1)}>›</button>
      </div>
      {invalidCommand && <div role="alert" className="pane-send-error">{t("app.split.singleLine")}</div>}
    </section>
  );
}
