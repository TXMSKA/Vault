import "../../../test/guard.mjs";
try { await import("./ssh-key.test.mjs"); await import("./ssh-pipe.test.mjs"); await import("./ssh-agent.test.mjs"); await import("./ssh-own.test.mjs"); await import("./ssh-sync.test.mjs"); } catch { console.error("Vault SSH tests failed."); process.exitCode = 1; }
try { await import("./console.test.mjs"); } catch { process.exitCode = 1; }
try { await import("./local.test.mjs"); } catch { process.exitCode = 1; }
try { await import("./export-file.test.mjs"); } catch { process.exitCode = 1; }
try { await import("./erase.test.mjs"); } catch { process.exitCode = 1; }
try { await import("./erase-copy.test.mjs"); } catch { process.exitCode = 1; }
try { await import("./erase-crash.test.mjs"); } catch { process.exitCode = 1; }
try { await import("./starter-retry.test.mjs"); } catch { process.exitCode = 1; }
try { await import("./request-flow.test.mjs"); } catch { process.exitCode = 1; }
try { await import("./app-access.test.mjs"); } catch { process.exitCode = 1; }
try { await import("./browser-host.test.mjs"); } catch { process.exitCode = 1; }
try { await import("./idle.test.mjs"); } catch { process.exitCode = 1; }
try { await import("./password.test.mjs"); } catch { process.exitCode = 1; }
try { await import("./lock.test.mjs"); await import("./keys.test.mjs"); await import("./keys-cli.test.mjs"); await import("./signing.test.mjs"); await import("./passkey.test.mjs"); await import("./entry-ask.test.mjs"); await import("./ask-uploads.test.mjs"); await import("./waits.test.mjs"); await import("./families.test.mjs"); await import("./pick.test.mjs"); await import("./backup.test.mjs"); await import("./backup-cli.test.mjs"); await import("./reveal-cli.test.mjs"); await import("./cli-commands.test.mjs"); await import("./browse-cli.test.mjs"); await import("./import.test.mjs"); await import("./service.test.mjs"); await import("./sync.test.mjs"); await import("./quantum.test.mjs"); await import("./quantum-contract.test.mjs"); await import("./dual.test.mjs"); await import("./dual-ways.test.mjs"); for (const part of ["off-ab", "off-cd", "on-ab", "on-cd", "default-ab", "default-cd", "choose-ab", "choose-cd"]) await import(`./dual-ways-${part}.test.mjs`); await import("./quantum-cli.test.mjs"); await import("./prompts.test.mjs"); await import("./cosmic-password-unit.test.mjs"); await import("./cosmic-password.test.mjs"); await import("./acceptance.test.mjs"); await import("./push.test.mjs"); await import("./remote.test.mjs"); await import("./remote-unlock.test.mjs"); await import("./batch.test.mjs"); await import("./locked.test.mjs"); await import("./hello-wait.test.mjs"); await import("./console-help.test.mjs"); await import("./qa-build3.test.mjs"); await import("./times.test.mjs"); await import("./settings-sync.test.mjs"); await import("./advance.test.mjs"); }
catch (error) {
  // Assertions and crypto errors can include input. Only static test locations reach output.
  console.error(`Vault service tests failed: ${error?.name === "AssertionError" ? "assertion" : "operation"}.`);
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /^\s+at .*(?:lock|service|cosmic-password(?:-unit)?|acceptance|quantum-contract|dual(?:-ways)?)\.test\.mjs(?:\?[\w-]+)?:\d+:\d+/.test(line)).join("\n"));
  // Error codes and Node's own system codes are fixed words, never input, so the chain of causes is printed by code alone.
  const codes = []; for (let cause = error, depth = 0; cause && depth < 6; cause = cause.cause, depth++) { const code = typeof cause.code === "string" && /^[A-Za-z_]{1,40}$/.test(cause.code) ? cause.code : cause?.name; if (code) codes.push(code); }
  if (codes.length) console.error(`Causes: ${codes.join(" < ")}.`);
  process.exitCode = 1;
}
