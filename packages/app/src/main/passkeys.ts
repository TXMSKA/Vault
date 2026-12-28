import { execFile } from "node:child_process";
import { existsSync } from "node:fs";

/** Whether Windows uses Vault for passkeys: on or off in Windows Settings, or null where Vault cannot be a provider (outside the Store package). */
export type PasskeyProviderState = "enabled" | "disabled" | null;
export type PasskeyProvider = { state(): PasskeyProviderState; refresh(): Promise<PasskeyProviderState>; start(): Promise<void>; sync(): void };

/**
 * Vault's passkey provider (vault-passkey.exe) as the app sees it. Only the Microsoft Store package has the identity Windows asks of a provider,
 * so elsewhere nothing runs and the state is null. On start the provider is registered (again, harmlessly) and Windows' list of Vault's passkeys
 * is replaced; after a change to the passkeys the list is replaced again. Nothing secret goes through here: the list holds sites and accounts only.
 */
export function createPasskeyProvider(options: { exe: string; packaged: boolean; changed(): void; run?: (exe: string, args: string[]) => Promise<string> }): PasskeyProvider {
  const run = options.run ?? ((exe, args) => new Promise<string>(resolve => { execFile(exe, args, { windowsHide: true, timeout: 20000 }, (_error, stdout) => resolve(String(stdout ?? "").trim())); }));
  const usable = options.packaged && existsSync(options.exe);
  let state: PasskeyProviderState = null, syncing: Promise<void> | undefined, again = false;
  const read = async () => {
    const said = usable ? await run(options.exe, ["state"]) : "";
    const next: PasskeyProviderState = said === "enabled" || said === "disabled" ? said : null;
    if (next !== state) { state = next; options.changed(); }
    return state;
  };
  const sync = () => {
    if (!usable) return;
    if (syncing) { again = true; return; }
    syncing = run(options.exe, ["sync"]).then(() => undefined).finally(() => { syncing = undefined; if (again) { again = false; sync(); } });
  };
  return {
    state: () => state,
    refresh: read,
    async start() { if (!usable) return; await run(options.exe, ["register"]); await read(); sync(); },
    sync,
  };
}
