import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { newEntry } from "vault-core";
import { startService } from "../src/server.ts";
import { BROWSER_ROUTES, routes } from "../src/routes.ts";
import { Apps } from "../src/secrets.ts";
import { connect, VaultClientError } from "../../client/dist/index.js";
import { main } from "../../cli/src/main.ts";

// The card of an app never allowed, and what a browser may do. Every value is synthetic; every home is a temporary folder.
const scratch = await mkdtemp(join(resolve(tmpdir()), "service-access-")), services = [], clients = [];
const previousHome = process.env.VAULT_HOME, previousLocale = process.env.LC_ALL;
const listeners = process.getMaxListeners();
process.setMaxListeners(60);
const password = randomBytes(30).toString("base64");
let checks = 0, stage = "setup";
const check = Object.fromEntries(["equal", "notEqual", "deepEqual", "match", "rejects", "ok"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const rejects = (operation, code) => check.rejects(operation, error => error instanceof VaultClientError && error.code === code);
const wait = ms => new Promise(done => setTimeout(done, ms));
const clock = () => { const c = { time: 1000000 }; c.now = () => c.time; return c; };
// Open to view: the idle time of a confirmed sitting closes Vault to view before it locks.
const open = service => { try { service.vault.memory.get(service.vault.memory.ticket()); return !service.vault.memory.closed; } catch { return false; } };
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; }, token: () => value }; };
const begin = async (name, c, options = {}) => { const home = join(scratch, name); const service = await startService({ home, now: c.now, presenceMs: 1e12, ...options }); services.push(service); return { home, service }; };
const as = async (home, id, kind = "cosmic", options = {}) => {
  const store = options.tokens ?? tokens(), api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: store, ...options });
  clients.push(api); return Object.assign(api, { token: () => store.token() });
};
/** An app that does not wait: its refused call says which card it raised. */
const asking = (home, id, kind = "app", options = {}) => as(home, id, kind, { waitForAccess: false, ...options });
const refused = async operation => { try { await operation(); } catch (error) { if (error instanceof VaultClientError) { checks++; return error; } throw error; } assert.fail("not refused"); };
const probe = (service, route, token, method = "GET", body) => new Promise((done, fail) => {
  const request = http.request({ hostname: "127.0.0.1", port: service.port, path: route, method, headers: { Authorization: `Bearer ${token}`, ...body === undefined ? {} : { "Content-Type": "application/json" } } }, response => {
    let text = ""; response.on("data", chunk => { text += chunk; }); response.on("end", () => { try { done({ status: response.statusCode, value: JSON.parse(text) }); } catch (error) { fail(error); } });
  });
  request.on("error", fail); request.end(body === undefined ? undefined : JSON.stringify(body));
});
const cards = service => service.prompts.pending(true).filter(prompt => prompt.kind === "app");
const card = async (service, id) => { for (let tries = 0; tries < 200; tries++) { const found = cards(service).find(prompt => prompt.app.id === id); if (found) return found; await wait(10); } throw new Error("no_card"); };

try {
  stage = "a saved browser this version does not know";
  {
    const folder = join(scratch, "rows"), file = join(folder, "secrets", "apps.json"); await mkdir(join(folder, "secrets"), { recursive: true });
    const row = (id, kind = "app", permissions = []) => ({ app: { id, name: "Synthetic", kind, kinds: ["login"], permissions, status: "granted" }, tokenHash: randomBytes(32).toString("hex") });
    const legacy = row("plain-app"); legacy.app.name = "Example\u202e";
    await writeFile(file, JSON.stringify([row("browser-future"), legacy, row("browser-edge", "app", ["import"]), row("browser-chrome", "agent")]));
    const apps = new Apps(folder); await apps.load();
    check.deepEqual(apps.list().map(app => [app.id, app.name, app.permissions]), [["plain-app", "plain-app", []], ["browser-edge", "Edge", []]]);
    for (const name of ["Example\u202e", "A\u200bB", "App\u2028Allow"]) await check.rejects(apps.register({ id: "other-app", kind: "app", name }), { code: "invalid" });
    check.deepEqual(JSON.parse(await readFile(file, "utf8")).map(saved => saved.app.id), ["plain-app", "browser-edge"]);
  }

  stage = "no vault yet";
  const c = clock(), { home, service } = await begin("main", c, { idleMs: 10 * 60000 });
  const ui = await as(home, "vault-app");
  const early = await asking(home, "early-app");
  check.equal((await refused(() => early.entries.list())).prompt, undefined);
  check.equal(cards(service).length, 0);

  stage = "one card";
  await ui.create(password);
  const login = newEntry("login"); login.title = "Example"; login.recovery = [{ used: false, value: "SYNTHETIC-RECOVERY" }];
  login.fields = login.fields.map(field => field.id === "website" ? { ...field, value: "https://example.test" } : field.id === "password" ? { ...field, value: randomBytes(18).toString("base64") } : field);
  await ui.entries.save(login, 0);
  const one = await asking(home, "one-app");
  // Looking is not asking.
  check.equal((await refused(() => one.status())).prompt, undefined);
  check.equal((await refused(() => one.present())).prompt, undefined);
  check.equal((await probe(service, "/v1/apps/leave", one.token(), "POST", { session: randomUUID() })).value.error.fields?.prompt, undefined);
  check.equal((await refused(() => one.lock())).prompt, undefined);
  check.equal((await one.apps.self()).status, "pending");
  check.equal(cards(service).length, 0);
  const parallel = await Promise.all([1, 2, 3, 4].map(() => refused(() => one.entries.list())));
  const first = parallel[0].prompt;
  check.ok(first); check.deepEqual(parallel.map(error => [error.code, error.prompt]), Array(4).fill(["pending", first]));
  check.equal((await refused(() => one.entries.list())).prompt, first);
  check.equal(cards(service).length, 1);
  check.deepEqual(cards(service)[0].summary, { reads: "app" });
  const hearing = one.prompts.wait(first);

  stage = "forbidden routes raise nothing";
  const agent = await asking(home, "codex", "agent");
  for (const call of [() => agent.entries.list(), () => agent.apps.list()]) { const error = await refused(call); check.deepEqual([error.code, error.prompt], ["pending", undefined]); }
  const plain = await asking(home, "other-app");
  for (const path of ["/v1/keys", "/v1/env", "/v1/signing/public", "/v1/entries/ask/wait"]) {
    const answer = await probe(service, path, plain.token());
    check.deepEqual([answer.value.error.code, answer.value.error.fields.prompt], ["pending", undefined]);
  }
  check.equal((await refused(() => plain.apps.list())).prompt, undefined);
  await rejects(plain.prompts.wait(first), "not_found");
  check.deepEqual(cards(service).map(prompt => prompt.app.id), ["one-app"]);

  stage = "deny";
  await ui.prompts.dismiss(first);
  check.equal((await hearing).state, "cancelled");
  check.equal((await one.prompts.wait(first)).state, "cancelled");
  check.equal((await refused(() => one.entries.list())).prompt, undefined);
  check.equal(cards(service).length, 0);
  c.time += 5 * 60000; await ui.unlock(password);
  const again = (await refused(() => one.entries.list())).prompt;
  check.ok(again); check.notEqual(again, first);

  stage = "allow lets the same call through";
  let told = 0;
  const patient = await as(home, "patient-app", "app", { onAccess: () => { told++; } });
  const waiting = patient.entries.list();
  const asked = await card(service, "patient-app");
  await ui.apps.approve(asked.id, { password });
  check.equal((await waiting).length, 1); check.equal(told, 1);
  check.equal(service.apps.list().find(app => app.id === "patient-app").status, "granted");
  check.equal(service.lifecycle.has("patient-app"), true);

  stage = "deny answers a waiting call";
  const turned = await as(home, "turned-app", "app");
  const losing = turned.entries.list();
  await ui.prompts.dismiss((await card(service, "turned-app")).id);
  await rejects(losing, "denied");

  stage = "a caller that gives up";
  for (const close of [true, false]) {
    const id = close ? "closed-app" : "aborted-app", app = await as(home, id, "app"), controller = new AbortController();
    const answer = rejects(close ? app.entries.list() : app.hello.unlock("1", undefined, controller.signal), "cancelled");
    const prompt = await card(service, id);
    for (let i = 0; !service.prompts.sleepers.size && i < 100; i++) await wait(10);
    check.equal(service.prompts.sleepers.size, 1);
    if (close) await app.close(); else controller.abort();
    await answer;
    for (let i = 0; service.prompts.sleepers.size && i < 100; i++) await wait(10);
    check.equal(service.prompts.sleepers.size, 0);
    await ui.prompts.dismiss(prompt.id);
  }

  stage = "a retry sends the original body once";
  const draft = newEntry("note"); draft.title = "Before";
  const writer = await as(home, "writer-app", "app"), savedOnce = writer.entries.save(draft, 0);
  const writeCard = await card(service, "writer-app"); draft.title = "After";
  await ui.apps.approve(writeCard.id, { password }); await savedOnce;
  const savedRow = await ui.entries.get(draft.id);
  check.deepEqual([savedRow.entry.title, savedRow.version], ["Before", 1]);
  await rejects(ui.apps.approve(writeCard.id, { password }), "not_pending");

  stage = "a replacement token cannot inherit an open card";
  const old = await asking(home, "replaced-app"), oldId = (await refused(() => old.entries.list())).prompt;
  const replacement = await asking(home, "replaced-app");
  await rejects(ui.apps.approve(oldId, { password }), "not_pending");
  check.equal((await replacement.apps.self()).status, "pending");
  const fresh = (await refused(() => replacement.entries.list())).prompt;
  check.notEqual(fresh, oldId); await ui.prompts.dismiss(fresh);
  const third = await asking(home, "replaced-app");
  check.equal((await refused(() => third.entries.list())).prompt, undefined);

  stage = "an agent waits";
  // An agent waits too, and its wait is served although an agent may otherwise only propose runs.
  const builder = await as(home, "opencode", "agent");
  const run = builder.runs.submit({ project: "Missing", cwd: scratch, commands: [["node", "--version"]] });
  await ui.apps.approve((await card(service, "opencode")).id, { password });
  await check.rejects(run, error => error instanceof VaultClientError && error.code !== "forbidden" && error.code !== "pending");

  stage = "allowed from Settings and the console";
  const settings = await asking(home, "settings-app");
  const bySettings = (await refused(() => settings.entries.list())).prompt;
  await ui.apps.allow("settings-app");
  check.equal((await settings.prompts.wait(bySettings)).state, "done");
  const consoleApi = await as(home, "vault-cli");
  const console = await asking(home, "console-app");
  const byConsole = (await refused(() => console.entries.list())).prompt;
  await consoleApi.apps.allow("console-app", { masterPassword: password });
  check.equal((await console.prompts.wait(byConsole)).state, "done");

  stage = "revoked raises nothing";
  await ui.apps.revoke("console-app");
  check.equal((await refused(() => console.entries.list())).code, "revoked");
  check.equal(cards(service).some(prompt => prompt.app.id === "console-app"), false);
  const gone = await asking(home, "gone-app");
  const goneCard = (await refused(() => gone.entries.list())).prompt;
  await ui.apps.revoke("gone-app");
  check.equal(service.prompts.asked.get(goneCard).state, "cancelled");

  stage = "locked with a password";
  c.time += 60000; await ui.lock();
  const shut = await asking(home, "locked-app");
  const lockedCard = (await refused(() => shut.entries.list())).prompt;
  check.ok(lockedCard);
  await rejects(ui.apps.allow("locked-app"), "locked");
  // The same answers as an ssh card: without a proof that opens Vault, and with a wrong password, it stays locked.
  await rejects(ui.apps.approve(lockedCard, {}), "proof_required");
  await rejects(ui.apps.approve(lockedCard, { password: `${password}x` }), "locked");
  check.equal(service.prompts.asked.get(lockedCard).state, "pending"); check.equal(open(service), false);
  c.time += 31000; await ui.apps.approve(lockedCard, { password });
  check.equal(open(service), true); check.equal((await shut.prompts.wait(lockedCard)).state, "done");

  stage = "never ahead of time";
  c.time += 60000; await ui.unlock(password);
  await ui.approvals.allowAll(10, { password });
  const ahead = await asking(home, "ahead-app");
  const aheadCard = (await refused(() => ahead.entries.list())).prompt;
  await wait(100);
  check.equal(service.prompts.asked.get(aheadCard).state, "pending");
  check.equal((await probe(service, "/v1/apps/approve", ui.token(), "POST", { allow: "always", id: aheadCard, password })).status, 400);
  check.equal((await probe(service, "/v1/apps/approve", consoleApi.token(), "POST", { id: aheadCard, password })).status, 403);
  check.equal(service.prompts.asked.get(aheadCard).state, "pending");
  await ui.approvals.stop();

  stage = "the console answers";
  process.env.VAULT_HOME = home; process.env.LC_ALL = "en";
  const output = [], errors = [], answers = [], questions = [];
  const io = { isTTY: () => true, async ask(label) { questions.push(label); if (!answers.length) throw new Error("unexpected_prompt"); return answers.shift(); }, write(value) { output.push(value); }, error(value) { errors.push(value); }, out(value) { output.push(value); }, err(value) { errors.push(value); } };
  // What still waits from above is turned down, so the list holds this card alone.
  for (const prompt of service.prompts.pending(true)) await ui.prompts.dismiss(prompt.id);
  const listed = await asking(home, "listed-app");
  await refused(() => listed.entries.list());
  check.equal(await main(["approve", "--terminal", "--all"], io), 0);
  check.equal(output.some(line => line.includes("listed-app") && line.includes("asks to use Vault")), true);
  check.equal(output.some(line => line.includes("left waiting")), true);
  check.equal(cards(service).length, 1);
  answers.push("y", password);
  check.equal(await main(["approve", "--terminal"], io), 0);
  check.equal(cards(service).length, 0);
  check.equal(service.apps.list().find(app => app.id === "listed-app").status, "granted");
  check.match(questions[0], /^Allow this app\? \(y\/n, Enter leaves it waiting\)/);

  stage = "a console cannot answer a dismissed card";
  const stale = await asking(home, "stale-app");
  const staleId = (await refused(() => stale.entries.list())).prompt;
  const staleIo = { ...io, async ask(label) {
    if (label.startsWith("Allow this app")) { await ui.prompts.dismiss(staleId); return "y"; }
    return password;
  } };
  check.notEqual(await main(["approve", "--terminal"], staleIo), 0);
  check.equal(errors.at(-1), "That request was already answered.");
  check.equal((await stale.apps.self()).status, "pending");

  stage = "an agent id that is also a property of Object";
  const custom = main(["run", "--agent", "constructor", "--project", "Missing", "--", process.execPath, "-v"], io);
  await ui.prompts.dismiss((await card(service, "constructor")).id);
  check.equal(await custom, 1);
  check.equal(errors.filter(line => line === "Waiting for Vault to allow constructor.").length, 1);

  stage = "a batch with the window";
  c.time += 60000; await ui.unlock(password);
  // The console of the step above registered again, so the earlier key of vault-cli no longer serves.
  const terminal = await as(home, "vault-cli");
  const batched = [await asking(home, "batch-a"), await asking(home, "batch-b")];
  const ids = [];
  for (const app of batched) ids.push((await refused(() => app.entries.list())).prompt);
  check.equal((await terminal.prompts.approveAll(ids, { password })).results.every(result => !result.ok && result.code === "forbidden"), true);
  check.equal((await ui.prompts.approveAll(ids, { password })).results.every(result => result.ok), true);

  stage = "at most five cards";
  c.time += 60000;
  const crowd = [];
  for (let n = 1; n <= 6; n++) crowd.push((await refused(async () => (await asking(home, `crowd-${n}`)).entries.list())).prompt);
  check.equal(crowd.slice(0, 5).every(Boolean), true); check.equal(crowd[5], undefined);
  check.equal(cards(service).length, 5);
  for (const prompt of cards(service)) await ui.prompts.dismiss(prompt.id);

  stage = "the last place goes to an allowed app";
  service.prompts.limits.total = 2;
  const a = await asking(home, "first-place"), b = await asking(home, "last-place");
  check.ok((await refused(() => a.entries.list())).prompt);
  check.equal((await refused(() => b.entries.list())).prompt, undefined);
  const real = await patient.permissions.request();
  check.ok(real.id);
  for (const prompt of service.prompts.pending(true)) await ui.prompts.dismiss(prompt.id);
  service.prompts.limits.total = 50;

  stage = "expiry";
  {
    const late = clock(), other = await begin("late", late, { prompts: { waitMs: 50 } });
    const person = await as(other.home, "vault-app");
    await person.create(password);
    const slow = await as(other.home, "slow-app", "app");
    const call = slow.entries.list();
    await card(other.service, "slow-app");
    late.time += 16 * 60000;
    await rejects(call, "expired");
  }

  stage = "one answer while the grant is written";
  {
    const now = clock(), room = await begin("race", now), desk = await as(room.home, "vault-app");
    await desk.create(password);
    const guest = await asking(room.home, "race-app"), ticket = (await refused(() => guest.entries.list())).prompt;
    const { apps, prompts } = room.service, write = apps.setStatus.bind(apps);
    apps.setStatus = async (...args) => {
      now.time += 16 * 60000;
      assert.throws(() => prompts.dismiss(ticket), { code: "not_pending" });
      return write(...args);
    };
    await desk.apps.approve(ticket, { password });
    check.equal((await guest.prompts.wait(ticket)).state, "done");
    apps.setStatus = write;
    await desk.unlock(password);
    // The first permission check reads the store. A grant during that read must not leave a new card.
    const fast = await asking(room.home, "race-fast"), store = room.service.vault.store, read = store.envelope.bind(store);
    store.envelope = async () => { store.envelope = read; await apps.setStatus("race-fast", "granted"); return read(); };
    check.deepEqual(await fast.entries.list(), []);
    check.equal(cards(room.service).length, 0);
    const next = await asking(room.home, "race-next"), id = (await refused(() => next.entries.list())).prompt;
    const earlier = apps.setStatus("race-next", "revoked");
    await check.rejects(apps.setStatus("race-next", "granted", true), { code: "not_pending" });
    await earlier; check.equal(apps.list().find(app => app.id === "race-next").status, "revoked");
    prompts.cancelForErase(); check.equal(prompts.asked.get(id).state, "cancelled");
  }

  stage = "an old answer cannot grant after restart";
  {
    const now = clock(), room = await begin("restart", now), desk = await as(room.home, "vault-app");
    await desk.create(password);
    const store = tokens(), first = await asking(room.home, "restart-app", "app", { tokens: store });
    const id = (await refused(() => first.entries.list())).prompt;
    const counts = () => ["SIGINT", "SIGTERM"].map(name => process.listenerCount(name)), before = counts();
    await first.close(); await desk.close(); await room.service.shutdown();
    check.deepEqual(counts(), before.map(count => count - 1));
    const back = await begin("restart", now), window = await as(back.home, "vault-app");
    const returned = await asking(room.home, "restart-app", "app", { tokens: store });
    await rejects(window.apps.approve(id, { password }), "not_found");
    check.equal((await returned.apps.self()).status, "pending");
    check.notEqual((await refused(() => returned.entries.list())).prompt, id);
  }

  stage = "a browser";
  {
    const c2 = clock(), own = await begin("browser", c2, { idleMs: 10 * 60000 });
    const person = await as(own.home, "vault-app");
    await person.create(password);
    const saved = newEntry("login"); saved.title = "Example"; saved.recovery = [{ used: false, value: "SYNTHETIC-RECOVERY" }];
    saved.fields = saved.fields.map(field => field.id === "password" ? { ...field, value: "synthetic-value" } : field);
    await person.entries.save(saved, 0);
    await rejects(as(own.home, "browser-netscape", "app"), "invalid");
    await rejects(as(own.home, "browser-edge", "agent"), "invalid");
    const edge = await asking(own.home, "browser-edge");
    const id = (await refused(() => edge.listLogins())).prompt;
    const shown = cards(own.service)[0];
    check.deepEqual(shown.app, { id: "browser-edge", name: "Edge" }); check.deepEqual(shown.summary, { reads: "browser" });
    await person.apps.approve(id, { password });
    const view = own.service.apps.list().find(app => app.id === "browser-edge");
    check.deepEqual(view.kinds, ["login"]);
    await person.apps.allow("browser-edge");
    check.equal((await probe(own.service, "/v1/apps/permissions/import", edge.token(), "POST", { password })).status, 403);
    // Every route outside its own list is refused, whatever it would take.
    check.deepEqual(BROWSER_ROUTES, new Set([
      "GET /v1/status", "POST /v1/apps/present", "POST /v1/apps/leave", "GET /v1/apps/self", "POST /v1/lock",
      "POST /v1/prompts/unlock", "GET /v1/prompts/wait", "GET /v1/logins/all", "GET /v1/logins/get", "POST /v1/entries", "POST /v1/entries/remove",
    ]));
    let outside = 0;
    for (const route of routes) if (!["public", "bootstrap"].includes(route.access) && !BROWSER_ROUTES.has(`${route.method} ${route.path}`)) {
      if (outside % 200 === 0) c2.time += 60000;
      const answer = await probe(own.service, route.path.replace("{id}", "vault-app"), edge.token(), route.method, route.method === "GET" ? undefined : {});
      assert.equal(answer.value.error?.code, "forbidden", `${route.method} ${route.path}`); outside++;
    }
    check.equal(outside > 50, true);
    for (const name of BROWSER_ROUTES) assert.ok(routes.some(route => `${route.method} ${route.path}` === name), name);
    c2.time += 60000; await person.unlock(password);
    await edge.present();
    check.equal((await edge.listLogins()).length, 1);
    const got = await edge.getLogin(saved.id);
    check.deepEqual(got.entry.recovery, []); check.equal(got.entry.fields.some(field => field.id === "$apps"), false);
    await edge.entries.save({ ...got.entry, title: "Renamed" }, got.version);
    const kept = (await person.entries.get(saved.id)).entry;
    check.equal(kept.title, "Renamed"); check.deepEqual(kept.recovery, [{ used: false, value: "SYNTHETIC-RECOVERY" }]);
    const note = newEntry("note"); note.title = "No";
    await rejects(edge.entries.save(note, 0), "not_found");
    await person.entries.save(note, 0);
    await rejects(edge.getLogin(note.id), "not_found");
    await rejects(edge.entries.save({ ...got.entry, id: note.id }, 1), "not_found");
    check.equal((await person.entries.get(note.id)).entry.kind, "note");

    // Listing on every page is not the person using Vault; reading one login is.
    c2.time += 9 * 60000; await edge.listLogins(); c2.time += 2 * 60000;
    check.equal(open(own.service), false);
    await person.unlock(password);
    c2.time += 9 * 60000; await edge.getLogin(saved.id); c2.time += 2 * 60000;
    check.equal(open(own.service), true);

    // The last app that counts goes while the browser stays: Vault locks. The browser going, or being revoked, locks nothing.
    await person.close();
    check.equal(open(own.service), false);
    const back = await as(own.home, "vault-app");
    await back.unlock(password);
    for (const [session, presence] of own.service.lifecycle.presences) if (presence.app === "vault-app") own.service.lifecycle.presences.delete(session);
    await edge.close();
    check.equal(open(own.service), true);
    own.service.lifecycle.revoke("browser-edge");
    check.equal(open(own.service), true);
  }
  globalThis.console.log(`Vault app access tests passed: ${checks} checks.`);
} catch (error) {
  globalThis.console.error(`Vault app access tests failed at: ${stage}. ${error?.name === "AssertionError" ? "assertion" : error?.code ?? error?.name}`);
  globalThis.console.error((error?.stack ?? "").split("\n").filter(line => /app-access\.test\.mjs:\d+/.test(line)).join("\n"));
  process.exitCode = 1;
  throw error;
} finally {
  for (const api of clients) await api.close().catch(() => undefined);
  for (const service of services) await service.shutdown().catch(() => undefined);
  process.setMaxListeners(listeners);
  process.env.VAULT_HOME = previousHome; if (previousHome === undefined) delete process.env.VAULT_HOME;
  process.env.LC_ALL = previousLocale; if (previousLocale === undefined) delete process.env.LC_ALL;
  await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
}
