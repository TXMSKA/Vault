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
