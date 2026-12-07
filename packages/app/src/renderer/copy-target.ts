/**
 * Makes a whole field row the copy target: a click anywhere on it copies at once, as Enter or Space does when it has focus. The repeated clicks of a double-click do not
 * copy again, and a click that ends a drag over text copies nothing, so part of a value can still be selected. A click on a button inside the row (reveal, open
 * website) is that button's own.
 */
export function copyTarget(row: HTMLElement, name: string, run: () => Promise<void> | void): HTMLElement {
  row.classList.add("copyable"); row.tabIndex = 0; row.setAttribute("role", "button"); row.setAttribute("aria-label", name); row.title = name;
  let last: EventTarget | null | undefined;
  const selected = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return false;
    for (let i = 0; i < selection.rangeCount; i++) if (selection.getRangeAt(i).intersectsNode(row)) return true;
    return false;
  };
  row.addEventListener("click", event => {
    // Reveal and Hide can replace the clicked icon before the event reaches this row.
    if (event.composedPath().some(node => node instanceof HTMLButtonElement)) { last = undefined; return; }
    const repeated = event.detail > 1 && last === event.target;
    last = event.target;
    if (!repeated && !selected()) void run();
  });
  row.addEventListener("keydown", event => {
    if (event.target !== row || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault(); void run();
  });
  return row;
}
