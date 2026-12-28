/**
 * `--prompts` is how the service starts the app when a prompt waits and nobody is there. `--agent` is how Windows starts Vault at sign-in: it makes sure
 * the service (and with it the SSH agent) runs and keeps Vault's icon in the notification area, without a window. Any other argument is ignored.
 * `--quit` is how the icon in the notification area closes an open Vault.
 */
export const parseArgs = (argv: readonly string[]) => ({ prompts: argv.includes("--prompts"), agent: argv.includes("--agent"), quit: argv.includes("--quit") });
