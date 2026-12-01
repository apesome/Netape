import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";

interface Props {
  id: string;
  value: string;
  onChange: (value: string) => void;
  ports: string[];
  scanning: boolean;
  message: string;
  onScan: () => void;
  disabled: boolean;
  placeholder: string;
}

export default function SerialPortField({ id, value, onChange, ports, scanning, message, onScan, disabled, placeholder }: Props) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const show = open && !disabled && ports.length > 0;
  const listId = `${id}-options`;
  const optionId = (index: number) => `${listId}-${index}`;

  useEffect(() => {
    if (show && active >= 0 && active < ports.length) {
      document.getElementById(optionId(active))?.scrollIntoView({ block: "nearest" });
    }
  }, [show, active, ports.length, listId]);

  function pick(port: string) {
    onChange(port);
    setOpen(false);
    input.current?.focus();
  }

  return <div className="hf-serial-field">
    <div className="hf-inline">
      <div className="custom-select hf-ctrl hf-serial-combo" ref={root}
        onBlur={event => { if (!root.current?.contains(event.relatedTarget)) setOpen(false); }}>
        <input id={id} ref={input} className="hf-ctrl hf-serial-input" value={value} disabled={disabled}
          placeholder={placeholder} autoComplete="off" spellCheck={false} role="combobox"
          aria-expanded={show} aria-controls={show ? listId : undefined}
          aria-activedescendant={show && active >= 0 && active < ports.length ? optionId(active) : undefined}
          onChange={event => { onChange(event.target.value); setOpen(false); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (ports.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              const previous = show ? active : ports.indexOf(value);
              setActive(previous < 0 ? (step > 0 ? 0 : ports.length - 1)
                : (previous + step + ports.length) % ports.length);
              setOpen(true);
            } else if (show && event.key === "Enter") {
              event.preventDefault();
              if (ports[active]) pick(ports[active]);
              else setOpen(false);
            } else if (show && event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
            }
          }} />
        {!disabled && <button type="button" tabIndex={-1} className="hf-serial-arrow custom-select-arrow"
          disabled={!ports.length} aria-label={t("host.dialog.serial.portList")}
          onMouseDown={event => event.preventDefault()} onClick={() => {
            setActive(ports.indexOf(value));
            setOpen(!show);
            input.current?.focus();
          }}>{show ? "▸" : "▾"}</button>}
        {show && <div id={listId} className="custom-select-menu" role="listbox" aria-label={t("host.dialog.serial.portList")}>
          {ports.map((port, index) => <button type="button" key={port} id={optionId(index)} role="option"
            tabIndex={-1} aria-selected={port === value}
            className={`custom-select-option${port === value ? " is-selected" : ""}${index === active ? " is-keyboard-active" : ""}`}
            onMouseDown={event => event.preventDefault()} onClick={() => pick(port)}>{port}</button>)}
        </div>}
      </div>
      {!disabled && <button type="button" className="hf-key-import hf-serial-refresh"
        disabled={scanning} aria-label={t("host.dialog.serial.scan")} title={t("host.dialog.serial.scan")}
        onClick={onScan}><span aria-hidden="true">↻</span></button>}
    </div>
    {!disabled && (scanning || message) && <div className="field-hint" role="status">
      {scanning ? t("host.dialog.serial.scanning") : message}
    </div>}
  </div>;
}
