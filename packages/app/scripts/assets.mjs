// Copies renderer files that tsc does not compile.
// Usage: node scripts/assets.mjs. Run after the renderer is compiled; `npm run build` does both.
import { cpSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../src/renderer/", import.meta.url)), out = fileURLToPath(new URL("../dist/renderer/", import.meta.url));
mkdirSync(out, { recursive: true });
for (const name of ["index.html", "app.css", "account.css", "requests.css", "fonts", "brand"]) cpSync(source + name, out + name, { recursive: true, force: true });
// The logo for the icon in the notification area, beside the main process that draws it.
cpSync(fileURLToPath(new URL("../../../assets/icon/vault-icon-512.png", import.meta.url)), fileURLToPath(new URL("../dist/main/vault-icon.png", import.meta.url)), { force: true });
