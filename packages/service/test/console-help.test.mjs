import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { newEntry } from "vault-core";
import { connect } from "../../client/src/index.ts";
import { main } from "../../cli/src/main.ts";
import { versionLabel, installedVersion } from "../../cli/src/update.ts";
import { startService } from "../src/server.ts";

// The console's help, its version, what it says about words it cannot read, and `vault copy`. The clipboard is always a fake one.
const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-console-help-")), empty = join(scratch, "empty"), home = join(scratch, "home");
const previous = { VAULT_HOME: process.env.VAULT_HOME, LC_ALL: process.env.LC_ALL };
const master = `Synthetic ${randomBytes(12).toString("hex")} master`, secret = `synthetic-${randomBytes(12).toString("hex")}`;
let checks = 0, service, ui;
const check = (value, expected) => { assert.deepEqual(value, expected); checks++; };
const ok = (value, what) => { assert.ok(value, what); checks++; };
const clip = { held: "", copies: 0, closed: 0, fail: false };
const board = () => ({ async copy(value) { if (clip.fail) throw new Error("no clipboard"); clip.held = value; clip.copies++; }, async close() { clip.held = ""; clip.closed++; } });
async function run(args, { answers = [], tty = true, columns = 80 } = {}) {
  const queue = [...answers], out = [], err = [], asked = [];
  const io = { isTTY: () => tty, columns, clipboard: board, clipboardMs: 20, openApp: async () => { throw new Error("no app may be opened here"); }, ask: async label => { asked.push(label); if (!queue.length) throw new Error("unexpected prompt"); return queue.shift(); }, write: text => out.push(text), error: text => err.push(text), out: text => out.push(text), err: text => err.push(text) };
  const code = await main(args, io); return { code, out: out.join("\n"), err: err.join("\n"), asked };
}
const widest = text => Math.max(...text.split("\n").map(line => line.length));
try {
  process.env.VAULT_HOME = empty; process.env.LC_ALL = "es";

  // ---- help: nothing is started, connected or asked ----
  const short = await run(["help"]);
  check([short.code, short.err, short.asked.length], [0, "", 0]);
  ok(short.out.startsWith("Lo de todos los días\n  vault list [text]"));
  for (const id of ["vault", "entries", "requests", "phones", "ssh", "backup", "sync", "settings", "local"]) ok(short.out.includes(`vault help ${id}`), id);
  ok(short.out.split("\n").length < 30 && widest(short.out) <= 80, `${widest(short.out)}`);
  for (const args of [["--help"], ["-h"]]) check((await run(args)).out, short.out);
  const all = await run(["help", "--all"]); ok(all.code === 0 && all.out.includes("vault sync leave:") && all.out.includes("vault local join"));
  const ssh = await run(["help", "ssh"]); ok(ssh.out.includes("vault ssh import") && !ssh.out.includes("vault phones") && widest(ssh.out) <= 80);
  check((await run(["ssh", "--help"])).out, ssh.out);
  const get = await run(["get", "--help"]); ok(get.out.includes("vault get <entry> [field-id] [--reveal]") && get.out.includes("Opciones\n  --reveal") && get.out.includes("Ejemplo\n  vault get"));
  for (const args of [["help", "get"], ["get", "-h"]]) check((await run(args)).out, get.out);
  // Every command of the full help has its own, within the width, with an example.
  const commands = new Set(all.out.split("\n").flatMap(line => { const form = /^ {2}vault ([^:]+)/.exec(line)?.[1].split(" "); if (!form) return []; const end = form.findIndex(word => /^[<[(-]/.test(word)); const name = (end < 0 ? form : form.slice(0, end)).join(" "); return name ? [name] : []; }));
  ok(commands.size > 40, `${commands.size}`);
  for (const name of commands) {
    if (["ssh", "phones", "sync", "settings"].includes(name)) continue; // the name of a group shows the group
    const one = await run([...name.split(" "), "--help"]); ok(one.code === 0 && /\nEjemplo\n {2}vault /.test(one.out) && widest(one.out) <= 80, `${name}: ${one.code} ${widest(one.out)}`);
  }
  ok(widest((await run(["help"], { columns: 46 })).out) <= 46);
  // After "--" the flag belongs to the command being run.
  const after = await run(["run", "--project", "x", "--", "tool", "--help"], { tty: false }); ok(!after.out.includes("Ejemplo"));
  check(await readdir(scratch).then(list => list.includes("empty")), false);

  // ---- version ----
  const version = `Vault ${versionLabel(await installedVersion())}`;
  for (const args of [["--version"], ["-v"], ["version"]]) check((await run(args)).out, version);
  ok(/^Vault \d+\.\d+\.\d+/.test(version));

  // ---- errors ----
  const says = async (args, expected, options) => { const result = await run(args, options); check([result.code, result.err], [2, expected]); };
  await says(["lst"], "No existe el comando lst. El más parecido es list. La ayuda está en vault help.");
  await says(["help", "lst"], "No existe el comando lst. El más parecido es list. La ayuda está en vault help.");
  await says(["ssh", "uze"], "No existe el comando ssh uze. El más parecido es ssh use. La ayuda está en vault help.");
  await says(["list", "--kid", "key"], "La opción --kid no existe.\nForma: vault list [text] [--kind key|card|note|env|ssh]");
  await says(["list", "--kind"], "A --kind le falta su valor.\nForma: vault list [text] [--kind key|card|note|env|ssh]");
  await says(["list", "--kind", secret], "--kind no admite ese valor. Admite: key, card, note, env, ssh, signing.\nForma: vault list [text] [--kind key|card|note|env|ssh]");
  await says(["rm"], "Falta un valor.\nForma: vault rm <entry>");
  await says(["lock", secret], "Sobra un valor.\nForma: vault lock");
  // What could be a secret is never said back: not a word that starts with a digit or a sign, nor the value of an option.
  for (const args of [[`1${secret}`], ["lock", `--x=${secret}`], ["rm", "a", secret]]) { const result = await run(args); ok(result.code === 2 && !result.err.includes(secret), result.err); }
  const long = await run([`a\u001b[31m${"b".repeat(200)}`]); ok(!long.err.includes("\u001b") && !long.err.includes("b".repeat(41)));
  const program = await run(["lst"], { tty: false }); check([program.code, program.err], [2, "Ese comando o alguno de sus valores no es válido. La ayuda está en vault help."]);
  for (const args of [["sign"], ["signing", "nope"], ["ask"]]) check([(await run(args)).code, (await run(args)).err], [2, "invalid"]);
  check((await run(["run", "--nope"])).err, "Ese comando o alguno de sus valores no es válido. La ayuda está en vault help.");

  // ---- copy ----
  process.env.VAULT_HOME = home; process.env.LC_ALL = "es";
  service = await startService({ home, idleMs: 1e12, presenceMs: 1e12 });
  let token; ui = await connect({ home, app: { id: "vault-app", name: "Synthetic app", kind: "cosmic" }, tokens: { async get() { return token; }, async set(value) { token = value; } } });
  await ui.create(master);
  const { waits } = await import("../../cli/src/run.ts");
  check(waits(new Date(90 * 60000).toISOString(), 0), ["90 minutes", "90 minutos"]);
  check((await run(["approvals"])).out, "No hay aprobaciones por adelantado.");
  await ui.approvals.allowAll(null, { password: master });
  check((await run(["approvals"])).out, "Todo hasta reiniciar.");
  await ui.approvals.stop();
  const nova = await connect({ home, app: { id: "nova", name: "Synthetic", kind: "cosmic" }, tokens: { async get() {}, async set() {} } });
  const grant = service.advance.grant;
  try {
    await nova.permissions.request(); service.advance.grant = async () => false;
    const answer = await run(["approve", "--terminal"], { answers: ["p", "1", master] });
    check(answer.code, 0); ok(answer.out.includes("No se pudo guardar la regla"));
  } finally { service.advance.grant = grant; await nova.close(); }
  const login = newEntry("login"); login.title = "Synthetic mail"; login.fields.find(field => field.id === "password").value = secret; login.fields.find(field => field.id === "username").value = "ana";
  const twin = newEntry("login"); twin.title = "Synthetic twin"; const other = newEntry("login"); other.title = "Synthetic twin";
  for (const entry of [login, twin, other]) await ui.entries.save(entry, 0);
  const copied = await run(["copy", "Synthetic mail"], { answers: ["s", master] });
  check([copied.code, copied.out], [0, "Copiada. Se borra en 30 s, o antes con Ctrl C."]);
  check([clip.copies, clip.closed, clip.held], [1, 1, ""]); ok(!copied.out.includes(secret) && !copied.err.includes(secret) && copied.asked.length === 2);
  const user = await run(["copy", login.id, "username"], { answers: ["s"] }); check([user.code, clip.copies, user.asked.length], [0, 2, 1]);
  const refused = await run(["copy", "Synthetic mail"], { answers: ["n"] }); check([refused.code, clip.copies], [1, 2]);
  const quiet = await run(["copy", "Synthetic mail"], { tty: false }); check([quiet.code, clip.copies, quiet.asked.length], [1, 2, 0]);
  const two = await run(["copy", "Synthetic twin"], { answers: ["s"] }); ok(two.code === 1 && two.err.includes(`${twin.id} | Synthetic twin`) && two.err.includes(`${other.id} | Synthetic twin`), two.err);
  clip.fail = true; const none = await run(["copy", "Synthetic mail"], { answers: ["s", master] }); ok(none.code === 1 && none.err.includes('vault get "Synthetic mail" --reveal') && !none.err.includes(secret), none.err); clip.fail = false;
  // get takes a title too; without --reveal it answers as before.
  const read = await run(["get", "Synthetic mail", "password", "--reveal"], { answers: ["s", master] }); check([read.code, read.out], [0, secret]);
  check((await run(["get", "Synthetic mail"])).out, "Con --reveal se muestra el valor de un campo después de confirmar en la terminal.");
  console.log(`Vault console help, version, errors and copy: ${checks} checks passed.`);
} finally {
  await ui?.close().catch(() => undefined); await service?.shutdown().catch(() => undefined);
  for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
