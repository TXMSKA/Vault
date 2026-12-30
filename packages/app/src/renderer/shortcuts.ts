/** What the keyboard of the window reaches: Ctrl F searches, Ctrl N adds, Ctrl L locks and Ctrl , opens the settings; Escape goes back. */
export type Keys = {
  /** A dialog, a request or a menu is over the screen: nothing answers under it. */
  covered(): boolean;
  back(): (() => void) | undefined;
  /** The vault is open and on one of its own screens. */
  open(): boolean;
  page(): string;
  lock(): void;
  settings(): void;
  /** Runs the list's search or add, going to the list first from the generator or the settings. */
  list(what: "search" | "add"): void;
};
export function shortcut(event: KeyboardEvent, keys: Keys) {
  if (event.defaultPrevented || keys.covered()) return;
  if (event.key === "Escape") { const back = keys.back(); if (back) { event.preventDefault(); back(); } return; }
  if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  const key = event.key.toLowerCase();
  if (!keys.open() || !["f", "n", "l", ","].includes(key)) return;
  event.preventDefault();
  if (key === "l") { keys.lock(); return; }
  if (!["list", "generator", "settings"].includes(keys.page())) return;
  if (key === ",") { if (keys.page() !== "settings") keys.settings(); return; }
  keys.list(key === "f" ? "search" : "add");
}
