/**
 * `--prompts` is how the service starts the app when a prompt waits and nobody is there. `--agent` is how Windows starts Vault at sign-in: it makes sure
 * the service (and with it the SSH agent) runs and keeps Vault's icon in the notification area, without a window. Any other argument is ignored.
 * `--quit` is how the icon in the notification area closes an open Vault. `--entry=<uuid>`, which the browser extension's host passes, opens the window on that
 * entry; it is one argument, as Electron reorders separate ones in `second-instance`, and it says nothing beside the other three.
 */
const ENTRY = /^--entry=([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
export function parseArgs(argv: readonly string[]) {
  const prompts = argv.includes("--prompts"), agent = argv.includes("--agent"), quit = argv.includes("--quit");
  const entry = prompts || agent || quit ? undefined : argv.map(word => ENTRY.exec(word)?.[1]).find(Boolean);
  return { prompts, agent, quit, ...entry ? { entry: entry.toLowerCase() } : {} };
}
