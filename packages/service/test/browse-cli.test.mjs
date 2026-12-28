import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { newEntry, totp } from "vault-core";
import { connect } from "../../client/src/index.ts";
import { ansi, createBrowser, decode, render } from "../../cli/src/browse.ts";
import { startService } from "../src/server.ts";

// The console's full-screen view, driven by keys against a throwaway vault: what each screen shows, and that a secret appears only after proof.
const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-browse-cli-"));
const master = "Synthetic browse master password", secret = "synthetic-browse-secret-7", envSecret = "synthetic-browse-env-8", seed = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const previous = { VAULT_HOME: process.env.VAULT_HOME, LC_ALL: process.env.LC_ALL }, original = childProcess.spawn;
let checks = 0, service, hello = { available: false };
const check = (value, expected) => { assert.deepEqual(value, expected); checks++; };
const ok = (value, label) => { assert.ok(value, label); checks++; };
const text = lines => lines.map(segs => segs.map(seg => seg[0]).join(""));
function stubHelper() {
  childProcess.spawn = (file, args = [], options) => {
    const verb = args[0];
    if (basename(String(file)).toLowerCase() !== "vault-helper.exe" || !["foreground-window", "hello-available", "hello-verify", "dpapi-protect", "dpapi-unprotect"].includes(verb)) return original(file, args, options);
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.kill = () => true; let input = "";
    child.stdin = new Writable({ write(chunk, _encoding, done) { input += chunk; done(); }, final(done) { done(); setImmediate(() => {
      const request = JSON.parse(input), answer = verb === "foreground-window" ? { hwnd: "1" } : verb === "hello-available" ? { available: hello.available } : verb === "hello-verify" ? { result: "Verified" } : { data: request.data };
      child.stdout.end(`${JSON.stringify(answer)}\n`); child.emit("close", 0);
    }); } });
    return child;
  };
  syncBuiltinESMExports();
}
try {
  process.env.VAULT_HOME = scratch; process.env.LC_ALL = "es";
  service = await startService({ home: scratch, idleMs: 1e12, presenceMs: 1e12 });
  const owner = await connect({ home: scratch, app: { id: "vault-app", name: "Synthetic manager", kind: "cosmic" } });
  const api = await connect({ home: scratch, app: { id: "vault-cli", name: "Synthetic console", kind: "cosmic" } });
  await owner.create(master);

  // An empty vault says so.
  let frames = 0, last, quitted = 0, copied = [], clock = 1_000_000;
  const clipboard = { async copy(value) { copied.push(value); }, async close() { copied.push("closed"); } };
  const make = (deps = {}) => createBrowser({ api, viaApp: false, now: () => clock, hwnd: async () => { throw new Error("no window"); }, clipboard, paint: view => { frames++; last = view; }, done: () => { quitted++; }, ...deps });
  let browser = make(); browser.resize(100, 28); await browser.load();
  ok(text(render(last, 100, 28, clock)).some(line => line.includes("No hay entradas")), "empty vault");

  // Entries: a login with a 2FA key, an environment, a note, a long title and enough others to page.
  const login = newEntry("login"); login.title = "Northwind Mail";
  for (const field of login.fields) { if (field.id === "username") field.value = "alex.rivera"; if (field.id === "password") field.value = secret; if (field.id === "website") field.value = "https://northwind.example"; }
  login.totp = seed;
  const env = newEntry("env"); env.title = "Sprout"; env.fields = [{ id: "API_URL", name: "", value: "https://api.example", secret: true }, { id: "API_TOKEN", name: "", value: envSecret, secret: true }];
  const note = newEntry("note"); note.title = "Meeting notes"; note.note = "First line\nSecond line";
  const long = newEntry("login"); long.title = "Cuenta de facturación de proveedores internacionales con nombre largo";
  for (const entry of [login, env, note, long]) await owner.entries.save(entry, 0);
  for (let i = 0; i < 56; i++) { const entry = newEntry("note"); entry.title = `Zeta ${String(i).padStart(2, "0")}`; await owner.entries.save(entry, 0); }
  browser = make(); browser.resize(100, 28); await browser.load();
  const screen = (w = 100, h = 28) => { const lines = render(last, w, h, clock); for (const line of lines) check(line.reduce((sum, seg) => sum + [...seg[0]].length, 0), w); check(lines.length, h); return text(lines); };
  let shot = screen();
  ok(shot[0].includes("Desbloqueado · 60 entradas"), "header count");
  ok(shot.some(line => line.includes("1–20 de 60")), "page range");
  ok(shot.some(line => line.includes("› Cuenta de factur") && line.includes("…")), "long title cut in the list");
  ok(!shot.join("\n").includes(secret), "no secret before proof");

  // Moving: down to Northwind Mail, the detail shows its fields with the secrets hidden and the 2FA code row.
  for (const key of decode("\x1b[B\x1b[B")) await browser.press(key);
  shot = screen(); ok(shot.some(line => line.includes("› Northwind Mail")), "moved"); ok(shot.some(line => line.includes("Contraseña") && line.includes("••••")), "masked"); ok(shot.some(line => line.includes("Código")), "code row");
  await browser.press("enter"); check(last.mode, "fields");
  await browser.press("down"); await browser.press({ char: "m" });
  // No Windows Hello window: the master password is asked inside the view.
  check(!!last.password, true); shot = screen(); ok(shot.some(line => line.includes("Contraseña maestra: ")), "password prompt");
  for (const char of master) await browser.press({ char }); ok(!screen().join("\n").includes(master), "password not echoed");
  await browser.press("enter");
  shot = screen();
  ok(shot.some(line => line.includes(secret) && line.includes("se oculta")), "value shown after proof");
  clock += 21000; await browser.tick(false); ok(!screen().join("\n").includes(secret), "hidden after 20 seconds");
  // Copy: the value goes to the clipboard, never on screen.
  await browser.press({ char: "c" }); for (const char of master) await browser.press({ char }); await browser.press("enter");
  check(copied, [secret]); shot = screen(); ok(!shot.join("\n").includes(secret) && shot.some(line => line.includes("Copiado")), "copied");
  // The 2FA code, worked out by the service.
  await browser.press("down"); await browser.press("down"); await browser.press({ char: "m" }); for (const char of master) await browser.press({ char }); await browser.press("enter");
  const code = await totp(seed, Date.now()), shownCode = last.shown.get(`${login.id}:@code`)?.value;
  ok(shownCode === code || shownCode === await totp(seed, Date.now() - 30000), "code");
  // Windows Hello over the terminal, through the native helper.
  if (process.platform !== "win32") console.log("Skipped on this system: Windows Hello over the full-screen view (needs Windows Hello).");
  if (process.platform === "win32") {
    stubHelper(); hello = { available: true }; await owner.hello.enable(master);
    const helloView = make({ hwnd: async () => "1" }); helloView.resize(100, 28); await helloView.load();
    for (const key of decode("\x1b[B\x1b[B\r\x1b[Bm")) await helloView.press(key);
    ok([...last.shown.values()].some(shown => shown.value === secret), "Hello shows the value");
    await owner.hello.disable(); hello = { available: false }; childProcess.spawn = original; syncBuiltinESMExports();
  }

  // Back to the list, then search: by name, by kind, and no results.
  await browser.press("left"); check(last.mode, "list");
  for (const key of decode("/north")) await browser.press(key); shot = screen();
  ok(shot.some(line => line.includes("› Northwind Mail")) && shot.some(line => line.includes("1 de 60")), "search by name");
  for (const key of decode("\x7f\x7f\x7f\x7f\x7fentorno")) await browser.press(key); ok(screen().some(line => line.includes("› Sprout")), "search by kind");
  for (const key of decode("\x7f\x7f\x7f\x7f\x7f\x7f\x7fzzz")) await browser.press(key); ok(screen().some(line => line.includes("Sin resultados")), "no results");
  await browser.press("escape"); check(last.query, ""); check(last.mode, "list");
  // An environment: each value on its own, secrets hidden.
  for (const key of decode("/sprout\r")) await browser.press(key); shot = screen();
  ok(shot.some(line => line.includes("API_URL") && line.includes("••••")) && shot.some(line => line.includes("API_TOKEN") && line.includes("••••")) && !shot.join("\n").includes(envSecret), "environment");
  await browser.press("left"); await browser.press("escape");
  // A secure note's text is hidden like a secret, and shown after the proof.
  for (const key of decode("/meeting\r")) await browser.press(key); ok(!screen().join("\n").includes("Second line"), "note hidden");
  await browser.press({ char: "m" }); for (const char of master) await browser.press({ char }); await browser.press("enter"); ok(screen().some(line => line.includes("Second line")), "note text");
  await browser.press("left"); await browser.press("escape");
  // Paging to the end.
  await browser.press("end"); shot = screen(); ok(shot.some(line => line.includes("› Zeta 55")) && shot.some(line => line.includes("41–60 de 60")), "end of the list");
  await browser.press("home"); await browser.press("pagedown"); ok(screen().some(line => line.includes("21–40 de 60") || line.includes("2–21 de 60")), "page down");

  // A narrow window shows one column: the list, then the detail alone.
  await browser.press("home"); shot = screen(80, 24); ok(shot.some(line => line.includes("› Cuenta de")) && !shot.some(line => line.includes("│")), "narrow list");
  await browser.press("enter"); shot = screen(80, 24); ok(shot.some(line => line.includes("Inicio de sesión")) && !shot.some(line => line.includes("Zeta")), "narrow detail");
  await browser.press("left");
  // A window too small says so; terminal output never fills the last cell.
  ok(text(render(last, 30, 10, clock))[0].includes("muy chica"), "too small");
  const out = ansi(render(last, 100, 28, clock), 100), rows = out.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").split("\r\n");
  check(rows.length, 28); check([...rows.at(-1)].length <= 99, true);
  // Lock: the locked screen, and the master password unlocks it again.
  await browser.press({ char: "b" }); check(last.locked, true); shot = screen(); ok(shot.some(line => line.includes("Vault está bloqueado")), "locked screen");
  await browser.press("enter"); for (const char of master) await browser.press({ char }); await browser.press("enter");
  check(last.locked, false); check(last.rows.length, 60);
  // A wrong master password is refused and shows nothing; it throttles later attempts, so it comes last.
  for (const key of decode("/north\r\x1b[B")) await browser.press(key); await browser.press({ char: "m" });
  for (const char of "Synthetic wrong password") await browser.press({ char }); await browser.press("enter");
  shot = screen(); ok(!shot.join("\n").includes(secret) && last.notice?.style === "err" && !last.locked, "wrong password refused");
  await browser.press("left");
  // Esc quits and clears the clipboard.
  copied = []; await browser.press("escape"); check(quitted, 0); check(last.query, ""); await browser.press("escape"); check(quitted, 1); check(copied, ["closed"]);
  // Keys from the terminal.
  check(decode("\x1b[A\x1b[B\x1b[C\x1b[D\x1b[5~\x1b[6~\r\x7f\x03a/"), ["up", "down", "right", "left", "pageup", "pagedown", "enter", "backspace", "quit", { char: "a" }, { char: "/" }]);
  check(decode("\x1b"), ["escape"]);
  console.log(`Browse checks passed: ${checks}.`);
} catch (error) {
  console.error(`Browse test failed: ${typeof error?.code === "string" ? error.code : error?.name ?? "error"}${error?.message && !/synthetic/i.test(error.message) ? ` ${String(error.message).slice(0, 300)}` : ""}.`);
  process.exitCode = 1;
} finally {
  childProcess.spawn = original; syncBuiltinESMExports();
  for (const key of Object.keys(previous)) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  await service?.shutdown?.().catch(() => undefined);
  await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
}
