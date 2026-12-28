import { app } from "electron";
import { start } from "./app.ts";
import { parseArgs } from "./args.ts";
import { runAgent } from "./tray.ts";
// The entry point. Electron waits for this file to finish loading before it is ready, and start() registers what Electron needs before that.
// Started by Windows at sign-in or by an opened Vault (--agent): the service is started if it is not running, and this process keeps Vault's icon in the
// notification area, without a window and without the window's single-instance lock, so an open Vault is not brought forward.
if (parseArgs(process.argv.slice(1)).agent) runAgent().catch(() => { app.exit(1); });
else start().catch(() => { app.exit(1); });
