import "../../../test/guard.mjs";
const started = performance.now();
try {
  const { counts } = await import("./units.test.mjs"); await import("./entries.test.mjs"); await import("./copy-target.test.mjs"); await import("./selection-copy.test.mjs"); await import("./link.test.mjs"); await import("./update.test.mjs"); await import("./acceptance.test.mjs"); const { counts: imported } = await import("./imports.test.mjs"); counts.checks += imported.checks;
  console.log(`Vault app: ${counts.checks} checks passed in ${((performance.now() - started) / 1000).toFixed(1)} s.`);
} catch (error) {
  // Assertions and crypto errors can include input. Only static test locations reach output.
  console.error(`Vault app tests failed: ${error?.name === "AssertionError" ? "assertion" : "operation"}.`);
  if (error?.generatedMessage === false) console.error(error.message);
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /^\s+at .*(?:units|link|update|acceptance)\.test\.mjs:\d+:\d+/.test(line)).join("\n"));
  process.exitCode = 1;
}
