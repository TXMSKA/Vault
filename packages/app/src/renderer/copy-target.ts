/** The default double-click window when no native interval is supplied. */
export const DOUBLE_CLICK_MS = 500;
/**
 * Makes a whole field row the copy target: a single click anywhere on it copies, as Enter or Space does at once when it has focus. The click waits out the
 * double-click window and is dropped when a second click arrives or a selection appears inside the row, so a double-click that selects a word copies nothing.
 * A click on a button inside the row (reveal, open website) is that button's own.
 */
export function copyTarget(row: HTMLElement, name: string, run: () => Promise<void> | void, doubleClickMs = () => DOUBLE_CLICK_MS): HTMLElement {
  row.classList.add("copyable"); row.tabIndex = 0; row.setAttribute("role", "button"); row.setAttribute("aria-label", name); row.title = name;
  type Timer = ReturnType<typeof setTimeout>;
  const pending = new Set<Timer>();
  let last: { target: EventTarget | null; timer?: Timer } | undefined;
  const repeats = (event: MouseEvent) => event.detail > 1 && last?.target === event.target;
  const cancelLast = () => { if (last?.timer !== undefined && pending.delete(last.timer)) clearTimeout(last.timer); };
  const selected = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return false;
    for (let i = 0; i < selection.rangeCount; i++) if (selection.getRangeAt(i).intersectsNode(row)) return true;
    return false;
  };
  // The second press may be inside the double-click interval even when the person releases it later.
  row.addEventListener("mousedown", event => { if (event.button === 0 && repeats(event)) cancelLast(); });
  row.addEventListener("click", event => {
    // Reveal and Hide can replace the clicked icon before the event reaches this row.
    if (event.composedPath().some(node => node instanceof HTMLButtonElement)) { last = undefined; return; }
    if (repeats(event)) { cancelLast(); return; }
    last = { target: event.target };
    if (selected()) return;
    const timer = setTimeout(() => { pending.delete(timer); if (row.isConnected && !selected()) void run(); }, doubleClickMs() + 1);
    pending.add(timer); last.timer = timer;
  });
  row.addEventListener("keydown", event => {
    if (!row.isConnected || event.target !== row || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    for (const timer of pending) clearTimeout(timer);
    pending.clear(); last = undefined; void run();
  });
  return row;
}
