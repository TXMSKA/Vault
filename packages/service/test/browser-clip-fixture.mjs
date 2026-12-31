// `vault browser-clip` with a fake clipboard that writes what it is told into a file of the test's own scratch folder. Never the real clipboard.
import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import { appendFileSync } from "node:fs";
import { browserClip } from "../../cli/src/browser-clip.ts";

const [log, ms, broken] = process.argv.slice(2), note = line => appendFileSync(log, `${line}\n`);
const clipboard = () => ({ async copy(value) { if (broken) throw new Error("no clipboard"); note(`copy ${value}`); }, async close() { note("clear"); } });
process.exitCode = await browserClip(process.env.VAULT_HOME, process.stdin, copied => process.stdout.write(copied ? "1" : "0"), { clipboard, clipboardMs: Number(ms) });
