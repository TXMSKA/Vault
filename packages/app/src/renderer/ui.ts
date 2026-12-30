import type { AppState, VaultBridge } from "../shared/api.js";
import type { EraseResult } from "vault-client";
import type { Dictionary } from "./i18n.ts";
declare global { interface Window { vault: VaultBridge } }
export const bridge: VaultBridge = window.vault;
/** What the screens share: the state the main process last sent, and the words of its language. */
export type Context = { state: AppState; t: Dictionary };
/** Where the person is inside the flows that the service state alone does not say: first run, the recovery key on screen, unlocking another way. */
export const flow = {
  first: "welcome" as "welcome" | "create" | "restore" | "existing" | "cosmic",
  /** The signed-in account used to create a vault, or to return to Cosmic from Create. */
  createAccount: undefined as string | undefined,
  /** The recovery key on screen after a vault is made or recovered; it stays until the person opens Vault. */
  setup: undefined as { recovery: string; restored: boolean; opening?: boolean } | undefined,
  unlock: "locked" as "locked" | "recovery" | "hello",
  /** A note on the locked screen after Windows Hello did not work. */
  note: undefined as "hello_failed" | "hello_unavailable" | undefined,
  /** The refusal of a pick answer, kept for the card of that pick that is drawn again with the key's new state; another pick never takes it. */
  pickFailed: undefined as { id: string; code: string } | undefined,
  /** The card of the pick now on screen, so a refusal that arrives after the card was drawn again reaches that card. */
  pickCard: undefined as { id: string; show(code: string): void } | undefined,
  /** The encrypted copy asked for from the locked screen: the way back, and what to do once it is saved. The vault stays locked all along. */
  exportLocked: undefined as { back(): void; saved(): void } | undefined,
  erase: undefined as "locked" | "settings" | undefined,
  eraseNote: undefined as "saved" | "intact" | "changed" | undefined,
  eraseResult: undefined as EraseResult | undefined,
  /** Windows Hello is not offered again once this session learned it is not set up. */
  helloOff: false,
  /** Counts the Windows Hello waits, so that the answer of one the person cancelled is ignored. */
  hello: 0,
};
/**
 * Hooks the page sets once it exists: draw again, read the state from the main process, put the printed sheet beside the app, show a dialog over the whole window
 * (none when called without one), run something when the screen is replaced, and answer the state the main process sent last.
 */
export const view = {
  redraw: () => {}, sync: async () => {}, sheet: (_page?: HTMLElement) => {},
  modal: (_dialog?: HTMLElement) => {},
  leave: (_cleanup: () => void) => {},
  /** Calls the listener with each state the main process sends, until the screen is replaced. */
  watch: (_listener: (state: AppState) => void): (() => void) | void => {},
  state: undefined as unknown as () => AppState,
  /** The back arrow of the title bar, while one column shows only an open entry, form or category; none takes it away. */
  back: (_go?: () => void) => {},
  /** What the keyboard shortcuts reach on the screen in view; the screen sets it and it is dropped with the screen. */
  commands: {} as { search?(): void; add?(): void },
  /** Runs `next` once a form with unsaved changes has been asked about; the screen that holds the form replaces it. */
  guard: (next: () => void) => next(),
};
/**
 * Fades the top of a scrolling list while rows are hidden above and its bottom while rows follow below, by the classes fade-top and fade-bottom;
 * nothing fades when everything fits. Returns the function that reads the scroll position again, to call after the list is drawn.
 */
export function fadeEdges(list: HTMLElement): () => void {
  const update = () => {
    const room = list.scrollHeight - list.clientHeight;
    list.classList.toggle("fade-top", room > 1 && list.scrollTop > 1);
    list.classList.toggle("fade-bottom", room > 1 && list.scrollTop < room - 1);
  };
  list.addEventListener("scroll", update, { passive: true });
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(update).observe(list);
  return update;
}
/** Moves to another screen of a flow. */
export function go(change: () => void) { change(); view.redraw(); }
