import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { installedApp } from "../../client/src/app.ts";
import { serviceEnv } from "../../client/src/paths.ts";
import type { Lifecycle } from "./lifecycle.ts";
export const START_GUARD_MS = 30000;
/** After the app left, a start that collides with the quitting window is tried again sooner, once. */
export const RESTART_GUARD_MS = 3000;
/**
 * Starts the Vault app that install.json names, in its prompts view, when a prompt needs a person and no vault-app is present.
 * Detached, with an argument array and no shell. An attempt is throttled until the app connects or 30 seconds pass.
 * Without an app recorded, or with one that is not a file, nothing starts and the prompt waits for whoever opens Vault.
 * When the app leaves, the guard is cleared so a request that waits (or arrives next) starts it again without the wait.
 * A start that found an app present, or that the app never answered, is tried again by `retry` while a prompt still waits.
 */
export function appStarter(home: string, lifecycle: Lifecycle, now: () => number) {
  let last: number | undefined, wanted = false, quick = false;
  const start = () => {
    if (last !== undefined) { if (now() - last < (quick ? RESTART_GUARD_MS : START_GUARD_MS)) return; quick = false; }
    if (lifecycle.has("vault-app")) { wanted = true; return; }
    const app = installedApp(home); if (!app) return;
    last = now(); wanted = true;
    // The first launch of a program can take seconds (a virus scan), so the answer to the request that asked goes out before the start.
    setTimeout(() => {
      if (lifecycle.has("vault-app")) return;
      try {
        const child = spawn(app, ["--prompts"], { cwd: dirname(app), env: serviceEnv(home), shell: false, detached: true, windowsHide: false, stdio: "ignore" });
        child.once("error", () => undefined); child.unref();
      } catch {}
    }, 100);
  };
  // Called every second by the service: asks again for the app while a prompt waits and the last ask went unanswered.
  // The app left (its window closed after the last request): the guard that kept a second start away is over, and a prompt that already waits starts it again at once.
  return { start, retry(waiting: boolean) { if (wanted && waiting) start(); }, connected() { last = undefined; wanted = false; quick = false; }, left(waiting: boolean) { last = undefined; wanted = false; quick = true; if (waiting) start(); } };
}
