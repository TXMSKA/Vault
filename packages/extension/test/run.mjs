// The units of the extension: field finding over saved forms, the worker against a stand-in browser and host, the press guard of its pages and the built
// package. The browser suite (browser.mjs) and the captures (walk.mjs) need a browser and run apart.
import "../../../test/guard.mjs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

for (const name of ["fields", "content", "worker", "page", "surfaces", "package"]) {
  const run = spawnSync(process.execPath, ["--max-old-space-size=2048", "--disable-warning=ExperimentalWarning", fileURLToPath(new URL(`./${name}.test.mjs`, import.meta.url))], { stdio: "inherit", timeout: 4 * 60000, windowsHide: true });
  if (run.status !== 0) { console.error(`Vault extension tests failed in ${name}.`); process.exit(1); }
}
console.log("Vault extension: all unit suites passed.");
