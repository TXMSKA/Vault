import type { BrowserWindow } from "electron";
/** Puts the window in the request window's shape: fixed, without maximise, above the others, as wide as the card needs, and shown only once the card has its height. */
export function enterRequestShape(window: BrowserWindow, size: { width: number; height: number }) {
  window.setAlwaysOnTop(true);
  window.setResizable(false); window.setMaximizable(false); window.setMinimumSize(size.width, size.height); window.setMaximumSize(size.width, size.height);
  window.setContentSize(size.width, size.height); window.center();
}
/** Back to the full window at the size the person last gave it, free to resize down to a single pane. */
export function leaveRequestShape(window: BrowserWindow, size: { width: number; height: number }) {
  window.setAlwaysOnTop(false);
  window.setMaximumSize(0, 0); window.setMinimumSize(360, 336); window.setResizable(true); window.setMaximizable(true);
  window.setContentSize(size.width, size.height); window.center();
}
/** Shows the full window above the others without keeping it there: Windows lets a program a background service started take no front by focus alone. */
export function bringToFront(window: BrowserWindow) {
  window.setAlwaysOnTop(true); window.show(); window.focus(); window.setAlwaysOnTop(false);
}
/** The request window: the one card of a start for requests, 440 wide, as tall as the card and the title bar. Pure, so it is tested without a window. */
export const REQUEST_WIDTH = 440;
const TITLE_BAR = 36, MIN_HEIGHT = 136;
/** Whether a request opens the request window: Vault was started only for requests, nobody opened it, it is still hidden, and a request can be drawn. */
export function entersRequestMode(state: { promptsOnly: boolean; openedByHand: boolean; visible: boolean; hasPrompt: boolean }): boolean {
  return state.promptsOnly && !state.openedByHand && !state.visible && state.hasPrompt;
}
/** The content size for a card of `height` pixels: the title bar added, and never taller or wider than the work area. */
export function requestSize(height: number, workArea: { width: number; height: number }): { width: number; height: number } {
  const wanted = Math.round(height) + TITLE_BAR;
  return { width: Math.min(REQUEST_WIDTH, workArea.width), height: Math.min(Math.max(wanted, MIN_HEIGHT), workArea.height) };
}
