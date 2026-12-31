import "../../../test/guard.mjs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const started = performance.now();
try {
  const { counts } = await import("./units.test.mjs"); await import("./entries.test.mjs"); await import("./copy-target.test.mjs"); await import("./card-format.test.mjs"); await import("./selection-copy.test.mjs"); await import("./link.test.mjs"); await import("./update.test.mjs"); await import("./acceptance.test.mjs"); await import("./settings.test.mjs"); await import("./password.test.mjs"); const { counts: imported } = await import("./imports.test.mjs"); counts.checks += imported.checks; const { counts: exported } = await import("./export.test.mjs"); counts.checks += exported.checks;
  const { counts: erased } = await import("./erase.test.mjs"); counts.checks += erased.checks;
  await import("./restore.test.mjs"); await import("./families.test.mjs"); await import("./screens.test.mjs");
  const { counts: listed } = await import("./list.test.mjs"); counts.checks += listed.checks;
  const { counts: qr } = await import("./qr.test.mjs"); counts.checks += qr.checks; const { counts: phones } = await import("./phones.test.mjs"); counts.checks += phones.checks; const { counts: manage } = await import("./manage.test.mjs"); counts.checks += manage.checks;
  const { counts: ssh } = await import("./ssh.test.mjs"); counts.checks += ssh.checks; const { counts: hosts } = await import("./ssh-hosts.test.mjs"); counts.checks += hosts.checks; const { counts: dial } = await import("./dial.test.mjs"); counts.checks += dial.checks; const { counts: agent } = await import("./agent.test.mjs"); counts.checks += agent.checks; const { counts: waits } = await import("./unlock-wait.test.mjs"); counts.checks += waits.checks;
  const { counts: house } = await import("./house.test.mjs"); counts.checks += house.checks;
  const { counts: screensNew } = await import("./house-screens.test.mjs"); counts.checks += screensNew.checks;
  // Header ink, facts with a gap and nothing wider than the window, at the four sizes in both languages, in a headless browser.
  const layout = spawnSync(process.execPath, [fileURLToPath(new URL("./layout.mjs", import.meta.url)), "920x640/1280x800/504x640/360x336", "welcome,create,list,card,ssh,newkey,edit,generator,account,security,phones,dots,apps,data,general,allow,custom,qr,import,conflicts,appcard,appcard:r=agent,appcard:r=app&k,rename"], { encoding: "utf8", timeout: 6 * 60000, windowsHide: true });
  process.stdout.write(layout.stdout ?? "");
  if (layout.status !== 0) throw Object.assign(new Error("layout"), { code: "layout_failed" });
  console.log(`Vault app: ${counts.checks} checks passed in ${((performance.now() - started) / 1000).toFixed(1)} s.`);
} catch (error) {
  // Assertions and crypto errors can include input. Only static test locations reach output.
  console.error(`Vault app tests failed: ${error?.name === "AssertionError" ? "assertion" : "operation"}.`);
  if (error?.generatedMessage === false) console.error(error.message);
  // An error from outside the test files still says where: its code and the places in this repository, never its message.
  if (error?.name !== "AssertionError") console.error(`${/^[A-Za-z0-9_]{1,40}$/.test(error?.code ?? "") ? error.code : "no code"}\n${String(error?.stack ?? "").split("\n").filter(line => /^\s+at .*[\\/]packages[\\/].*:\d+:\d+\)?$/.test(line)).slice(0, 6).join("\n")}`);
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /^\s+at .*\.test\.mjs:\d+:\d+/.test(line)).join("\n"));
  process.exitCode = 1;
  // A failed test can leave timers running, which would keep the process open for ever.
  setTimeout(() => process.exit(1), 500);
}
