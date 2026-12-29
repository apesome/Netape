export interface ImeShiftGuard {
  noteTerminalData(data: string): void;
  dispose(): void;
}

/**
 * Windows IMEs can end an active composition without xterm receiving the final
 * ASCII text when Shift or Ctrl+Space switches the IME back to English.
 * Let xterm commit normally; only send directly if its delayed compositionend
 * handler has not emitted the pending text.
 */
export function installImeShiftCommit(
  textarea: HTMLTextAreaElement,
  send: (text: string) => void,
): ImeShiftGuard {
  let composing = false;
  let compositionText = "";
  let pending: { text: string; startedAt: number } | null = null;
  let lastTerminalData = "";
  let lastTerminalDataAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let handled = false;
  let handledTimer: ReturnType<typeof setTimeout> | undefined;

  const markHandled = () => {
    handled = true;
    if (handledTimer) clearTimeout(handledTimer);
    handledTimer = setTimeout(() => {
      handled = false;
      pending = null;
      compositionText = "";
    }, 160);
  };

  const scheduleCommit = (text: string) => {
    if (handled || !text || !/^[\x20-\x7e]+$/.test(text)) return;
    if (timer) clearTimeout(timer);
    pending = { text, startedAt: performance.now() };
    timer = setTimeout(finishPending, 60);
  };

  const onStart = () => {
    composing = true;
    compositionText = "";
    handled = false;
    if (handledTimer) clearTimeout(handledTimer);
  };
  const onUpdate = (event: CompositionEvent) => {
    if (handled) {
      handled = false;
      pending = null;
      if (handledTimer) clearTimeout(handledTimer);
      if (timer) clearTimeout(timer);
    }
    composing = true;
    compositionText = event.data ?? "";
  };
  const onEnd = (event: CompositionEvent) => {
    compositionText = event.data || compositionText;
    composing = false;
    scheduleCommit(event.data || compositionText || textarea.value);
  };
  const finishPending = () => {
    if (!pending) return;
    const current = pending;
    pending = null;
    const xtermAlreadySent = lastTerminalDataAt >= current.startedAt
      && lastTerminalData.includes(current.text);
    if (xtermAlreadySent) return;
    send(current.text);
    markHandled();
    if (textarea.value === current.text) textarea.value = "";
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const isSwitchKey = event.key === "Shift" || (event.ctrlKey && event.code === "Space");
    if (!isSwitchKey) return;
    if (!composing && !event.isComposing) return;
    scheduleCommit(compositionText || textarea.value);
  };
  const onKeyUp = (event: KeyboardEvent) => {
    const isSwitchKey = event.key === "Shift" || (event.ctrlKey && event.code === "Space");
    if (!isSwitchKey || handled) return;
    scheduleCommit(compositionText || textarea.value);
  };
  const onInput = (event: Event) => {
    if (handled) {
      handled = false;
      pending = null;
      if (handledTimer) clearTimeout(handledTimer);
      if (timer) clearTimeout(timer);
    }
    const input = event as InputEvent;
    if (!pending && !composing && !input.isComposing
      && !(input.inputType || "").toLowerCase().includes("composition")) return;
    const text = input.data || compositionText || textarea.value;
    if (!text) return;
    if (lastTerminalDataAt > performance.now() - 50 && lastTerminalData.includes(text)) {
      handled = true;
      return;
    }
    scheduleCommit(text);
  };

  textarea.addEventListener("compositionstart", onStart, true);
  textarea.addEventListener("compositionupdate", onUpdate, true);
  textarea.addEventListener("compositionend", onEnd, true);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("input", onInput, true);

  return {
    noteTerminalData(data: string) {
      lastTerminalData = data;
      lastTerminalDataAt = performance.now();
      if (pending && data.includes(pending.text)) {
        pending = null;
        markHandled();
        if (timer) clearTimeout(timer);
      }
    },
    dispose() {
      if (timer) clearTimeout(timer);
      if (handledTimer) clearTimeout(handledTimer);
      pending = null;
      textarea.removeEventListener("compositionstart", onStart, true);
      textarea.removeEventListener("compositionupdate", onUpdate, true);
      textarea.removeEventListener("compositionend", onEnd, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("input", onInput, true);
    },
  };
}
