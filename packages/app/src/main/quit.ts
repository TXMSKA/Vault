export const PROMPTS_QUIT_MS = 30000;
type Timers = { set(run: () => void, ms: number): unknown; clear(timer: unknown): void };
/**
 * A start that was only for prompts closes itself after 30 seconds, unless a prompt waits or the person touched the window by then.
 * Once the person has interacted or a prompt has waited, the app stays open and nothing closes it but the person.
 */
export function quitWhenIdle(options: { pending(): number; quit(): void; ms?: number; timers?: Timers }) {
  const timers = options.timers ?? { set: (run, ms) => { const timer = setTimeout(run, ms); timer.unref(); return timer; }, clear: timer => clearTimeout(timer as NodeJS.Timeout) };
  let timer: unknown, interacted = false;
  return {
    arm() { if (timer === undefined && !interacted) timer = timers.set(() => { timer = undefined; if (!interacted && options.pending() === 0) options.quit(); }, options.ms ?? PROMPTS_QUIT_MS); },
    /** The person touched the window, or opened Vault again. */
    interact() { interacted = true; if (timer !== undefined) { timers.clear(timer); timer = undefined; } },
  };
}
/** How long a start for requests that cannot reach the service stays hidden before its window says so. */
export const UNREACHED_MS = 8000;
/** Whether a start for requests shows the full window because the service never answered: hidden, it would leave the person without knowing that something asked. */
export const showsUnreached = (state: { late: boolean; reached: boolean; phase: string; openedByHand: boolean; visible: boolean }): boolean => state.late && !state.reached && state.phase === "unavailable" && !state.openedByHand && !state.visible;
/**
 * A start by hand that finds Vault already leaving is told that Vault runs and ends, so it is remembered here: a fresh Vault starts, once, as this one ends.
 * `refused` is asked then: a Close from the icon, an uninstall and an update that is installing never bring Vault back.
 */
export function createReopen(options: { refused(): boolean; relaunch(): void }) {
  let wanted = false;
  return { press() { wanted = true; }, ended() { if (wanted && !options.refused()) options.relaunch(); wanted = false; } };
}
