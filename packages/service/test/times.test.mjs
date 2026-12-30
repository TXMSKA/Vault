import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { PassThrough, Writable } from "node:stream";
import { newEntry, VaultMemory } from "vault-core";
import { connect, VaultClientError } from "../../client/dist/index.js";
import { startService } from "../src/server.ts";
import { Lifecycle } from "../src/lifecycle.ts";
import { CLOSED_ROUTES, routes } from "../src/routes.ts";
import { main } from "../../cli/src/main.ts";

// How long one confirmation and one request last: every value at its last millisecond and the first after it, on an injected clock. Synthetic values, temporary home.
const scratch = await mkdtemp(join(resolve(tmpdir()), "service-times-")), home = join(scratch, "home"), clients = [], services = [];
const password = randomBytes(30).toString("base64");
const MINUTE = 60000, clock = { time: 1_700_000_000_000 };
let checks = 0, stage = "start";
const check = Object.fromEntries(["equal", "deepEqual", "ok", "match"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const rejects = async (operation, code) => { checks++; await assert.rejects(operation, error => error instanceof VaultClientError && error.code === code); };
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (id, kind = "cosmic", store = tokens()) => { const api = Object.assign({ ...await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: store }) }, { store }); clients.push(api); return api; };
const original = childProcess.spawn, previous = { VAULT_HOME: process.env.VAULT_HOME, LC_ALL: process.env.LC_ALL };
const windows = process.platform === "win32";
// Windows Hello answers "Verified" without the helper being run.
function stubHelper() {
  childProcess.spawn = (file, args = [], options) => {
    const verb = args[0];
    if (basename(String(file)).toLowerCase() !== "vault-helper.exe" || !["foreground-window", "hello-available", "hello-verify", "dpapi-protect", "dpapi-unprotect"].includes(verb)) return original(file, args, options);
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.kill = () => true; let input = "";
    child.stdin = new Writable({ write(chunk, _encoding, done) { input += chunk; done(); }, final(done) { done(); setImmediate(() => {
      const request = JSON.parse(input), answer = verb === "foreground-window" ? { hwnd: "1" } : verb === "hello-available" ? { available: true } : verb === "hello-verify" ? { result: "Verified" } : { data: request.data };
      child.stdout.end(`${JSON.stringify(answer)}\n`); child.emit("close", 0);
    }); } });
    return child;
  };
  syncBuiltinESMExports();
}
async function run(args, answers = [], { tty = true } = {}) {
  const queue = [...answers], out = [], err = [], asked = [];
  const io = { isTTY: () => tty, ask: async label => { asked.push(label); if (!queue.length) throw Object.assign(new Error("unexpected prompt"), { code: "unexpected_prompt" }); return queue.shift(); }, write: text => out.push(text), error: text => err.push(text), out: () => {}, err: () => {} };
  return { code: await main(args, io), out, err, asked, left: queue.length };
}

try {
  stubHelper(); process.env.VAULT_HOME = home; process.env.LC_ALL = "en";
  const open = () => startService({ home, now: () => clock.time, idleMs: 1e12, presenceMs: 1e12, prompts: { waitMs: 5 } });
  let service = await open(); services.push(service);
  let ui = await as("vault-app"), cli = await as("vault-cli");
  let agent = await as("synthetic-agent", "agent");
  await ui.apps.allow("synthetic-agent"); await ui.create(password);
  const environment = newEntry("env"); environment.title = "synthetic-project"; environment.fields = [{ id: "SYNTHETIC_VALUE", name: "Synthetic", value: "synthetic", secret: true }]; await ui.entries.save(environment, 0);
  const submit = () => agent.runs.submit({ project: "synthetic-project", commands: [[process.execPath, "-e", ""]], cwd: scratch, env: {} });
  const set = async (change, proof) => ui.settings.set({ ...await ui.settings.get(), ...change }, proof);
  const held = run => ui.runs.approveHeld(run.id);
  const settled = async () => { service.runs.stopAll(); await Promise.all([...service.runs.executions]).catch(() => undefined); };

  stage = "the defaults, and a settings file of an earlier build";
  {
    const view = await ui.settings.get();
    check.equal(view.approveMinutes, 15); check.equal(view.phoneMinutes, "computer"); check.equal(view.requestMinutes, 15); check.equal(view.computers.length, 1); check.equal(view.computers[0].own, true);
  }
  await set({ requestMinutes: 1440 }, { masterPassword: password });

  stage = "every time of a confirmation";
  await set({ approveMinutes: 1 });
  for (const minutes of [1, 3, 5, 10, 15, 30, 60, 120, 180, 300, 720, 1440]) {
    stage = `a confirmation of ${minutes} minutes`;
    if (minutes > 1) await set({ approveMinutes: minutes }, { masterPassword: password });
    await ui.runs.approve((await submit()).id, password);
    const first = await submit();
    clock.time += minutes * MINUTE - 1; await held(first);
    // Using it does not extend it.
    const second = await submit();
    clock.time += 1; await rejects(() => held(second), "proof_required");
    await ui.runs.reject(second.id); await settled(); clock.time += 31000;
  }

  stage = "never";
  await assert.rejects(() => set({ approveMinutes: null }, { hwnd: "1" }), { code: "proof_required" }); checks++;
  await assert.rejects(() => set({ approveMinutes: null }), { code: "proof_required" }); checks++;
  await set({ approveMinutes: null }, { masterPassword: password });
  await ui.runs.approve((await submit()).id, password);
  clock.time += 400 * 24 * 60 * MINUTE; await held(await submit()); await settled();

  stage = "a shorter time applies to what stands, every time ends it";
  // Left alone for so long Vault is closed to view, and a setting is changed after it is opened again.
  await ui.unlock(password); await set({ approveMinutes: 0 }); await set({ approveMinutes: 15 }, { masterPassword: password }); await rejects(async () => held(await submit()), "proof_required");
  await ui.runs.approve((await submit()).id, password); await set({ approveMinutes: 0 });
  await rejects(async () => held(await submit()), "proof_required");
  await ui.runs.approve((await submit()).id, password); await rejects(async () => held(await submit()), "proof_required");
  for (const waiting of await ui.runs.list().then(rows => rows.filter(row => row.status === "pending"))) await ui.runs.reject(waiting.id);
  await assert.rejects(() => set({ approveMinutes: 15 }), { code: "proof_required" }); checks++;
  await set({ approveMinutes: 15 }, { masterPassword: password });

  stage = "a clock that jumps";
  await ui.runs.approve((await submit()).id, password);
  clock.time -= 5000; await held(await submit());
  clock.time -= 1000; await rejects(async () => held(await submit()), "proof_required");
  clock.time += 6000;
  await ui.runs.approve((await submit()).id, password);
  clock.time += 16 * MINUTE; await rejects(async () => held(await submit()), "proof_required");
  await settled(); for (const waiting of await ui.runs.list().then(rows => rows.filter(row => row.status === "pending"))) await ui.runs.reject(waiting.id);

  stage = "nobody but the app uses the app's confirmation";
  await ui.runs.approve((await submit()).id, password);
  {
    const waiting = await submit();
    await rejects(() => agent.runs.approveHeld(waiting.id), "forbidden");
    await rejects(() => cli.runs.approveHeld(waiting.id), "proof_required");
    cli.confirmation.keep();
    await rejects(() => cli.runs.approveHeld(waiting.id), "proof_required");
    await cli.runs.approve(waiting.id, password); check.equal(cli.confirmation.held(), true);
  }
  stage = "the console's confirmation is its own process's";
  {
    // A second console process of the same install holds the same key and no pass.
    const other = await as("vault-cli", "cosmic", cli.store); other.confirmation.keep();
    const waiting = await submit();
    check.equal(other.confirmation.held(), false);
    await rejects(() => other.runs.approveHeld(waiting.id), "proof_required");
    await cli.runs.approveHeld(waiting.id); checks++;
    clock.time += 15 * MINUTE;
    const late = await submit();
    await rejects(() => cli.runs.approveHeld(late.id), "proof_required"); check.equal(cli.confirmation.held(), false);
    // A made up pass, and another process's, are both nothing.
    const memory = new VaultMemory(() => clock.time, null); memory.open(await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]), memory.ticket());
    const lifecycle = new Lifecycle(memory, () => clock.time);
    lifecycle.present("vault-cli", "one"); lifecycle.present("vault-cli", "two");
    const pass = lifecycle.issuePass("one");
    check.equal(lifecycle.usePass("one", pass), true); check.equal(lifecycle.usePass("two", pass), false); check.equal(lifecycle.usePass("one", "made-up"), false);
    lifecycle.leave("vault-cli", "two"); lifecycle.present("vault-cli", "two"); check.equal(lifecycle.usePass("one", pass), true);
  }
  await settled(); for (const waiting of await ui.runs.list().then(rows => rows.filter(row => row.status === "pending"))) await ui.runs.reject(waiting.id);

  stage = "a console that is not a terminal keeps no confirmation";
  {
    await submit();
    const refused = await run(["approve"], [], { tty: false });
    check.equal(refused.code === 0 || refused.code === 1, true); check.equal(refused.asked.length, 0);
    check.equal((await ui.runs.list().then(rows => rows.filter(row => row.status === "pending"))).length, 1);
  }
  stage = "one password for the requests of one console run";
  {
    await submit(); clock.time += 31000;
    const answered = await run(["approve", "--all"], [password, "y"]);
    check.equal(answered.code, 0); check.equal(answered.asked.filter(label => /password/i.test(label)).length, 1); check.equal((await ui.runs.list().then(rows => rows.filter(row => row.status === "pending"))).length, 0);
  }
  await settled();

  stage = "a lock and a restart";
  await ui.runs.approve((await submit()).id, password);
  await ui.lock(); clock.time += 31000;
  {
    const waiting = await submit();
    await assert.rejects(() => held(waiting), error => ["locked", "proof_required"].includes(error.code)); checks++;
    await ui.runs.reject(waiting.id);
  }
  await settled(); await service.shutdown(); service = await open(); services.push(service);
  ui = await as("vault-app"); agent = await as("synthetic-agent", "agent", agent.store);
  {
    const waiting = await submit();
    await assert.rejects(() => held(waiting), error => ["locked", "proof_required"].includes(error.code)); checks++;
    await ui.runs.reject(waiting.id);
  }
  check.equal((await ui.status()).unlocked, false); await ui.unlock(password);

  stage = "how long a request waits";
  for (const minutes of [5, 15, 30, 60, 120, 180, 300, 720, 1440]) {
    stage = `a request of ${minutes} minutes`;
    await ui.settings.set({ ...await ui.settings.get(), requestMinutes: minutes }, minutes > (await ui.settings.get()).requestMinutes ? { masterPassword: password } : undefined);
    const waiting = await submit();
    check.equal(Date.parse(waiting.expiresAt) - clock.time, minutes * MINUTE);
    const prompt = service.prompts.ssh({ id: "synthetic-ssh", name: "Synthetic ssh" }, { entry: "", label: "" });
    const listed = (await ui.prompts.list(true)).find(row => row.id === prompt.id);
    check.equal(Date.parse(listed.expiresAt) - Date.parse(listed.createdAt), minutes * MINUTE);
    clock.time += minutes * MINUTE - 1; check.equal((await agent.runs.get(waiting.id)).status, "pending");
    clock.time += 1; check.equal((await agent.runs.get(waiting.id)).status, "expired");
    await ui.unlock(password);
  }

  stage = "a revoked app's pending run never starts";
  {
    const doomed = await as("synthetic-doomed", "agent"); await ui.apps.allow("synthetic-doomed");
    const waiting = await doomed.runs.submit({ project: "synthetic-project", commands: [[process.execPath, "-e", ""]], cwd: scratch, env: {} });
    await ui.apps.revoke("synthetic-doomed");
    check.equal((await ui.runs.list().then(rows => rows.filter(row => row.status === "pending"))).some(row => row.id === waiting.id), false);
  }

  stage = "the limits of every time";
  {
    const proof = { masterPassword: password };
    const wrong = { approveMinutes: [-1, 1441, 1.5, "15", "never"], phoneMinutes: [-1, 1441, 2.5, "60", false], requestMinutes: [0, 1441, 1.5, "15", null], idleMinutes: [0, 1441, 2.5, "5", null] };
    for (const [key, values] of Object.entries(wrong)) for (const value of values) { await assert.rejects(async () => set({ [key]: value }, proof), { code: "invalid" }, `${key} ${value}`); checks++; }
    for (const [key, values] of Object.entries({ approveMinutes: [0, 1, 7, 1440, null], phoneMinutes: [0, 1, 1440, null, "computer"], requestMinutes: [1, 7, 1440], idleMinutes: [1, 7, 1440] }))
      for (const value of values) { clock.time += 31000; await ui.unlock(password); await set({ [key]: value }).catch(async error => { if (error.code !== "proof_required") throw error; clock.time += 31000; await set({ [key]: value }, proof); }); check.equal((await ui.settings.get())[key], value); }
    clock.time += 31000; await ui.unlock(password); await set({ approveMinutes: 15, requestMinutes: 15, idleMinutes: 5 });
  }
  await rejects(() => agent.settings.get(), "forbidden");

  stage = "the console's settings";
  {
    await set({ approveMinutes: 15, requestMinutes: 15 });
    const listed = await run(["settings"]);
    check.ok(listed.out.some(line => line.startsWith("approve | 15 |"))); check.ok(listed.out.some(line => line.startsWith("approve phones | device |"))); check.ok(listed.out.some(line => line.startsWith("requests | 15 |")));
    let answer = await run(["settings", "set", "approve", "5"]); check.equal(answer.code, 0); check.equal(answer.asked.length, 0);
    answer = await run(["settings", "set", "approve", "never"], [password]); check.equal(answer.code, 0); check.equal(answer.asked.length, 1);
    check.equal((await ui.settings.get()).approveMinutes, null);
    // A phone following a device set to never can still choose never explicitly.
    await rejects(() => set({ phoneMinutes: null }), "proof_required");
    clock.time += 31000;
    answer = await run(["settings", "set", "approve", "phones", "never"], [password]); check.equal(answer.code, 0);
    await set({ phoneMinutes: 15 });
    clock.time += 31000;
    answer = await run(["settings", "set", "approve", "phones", "device"], [password]);
    check.equal(answer.code, 0); check.ok(answer.out.some(line => line.includes("without a password")));
    clock.time += 31000;
    answer = await run(["settings", "set", "approve", "30"]); check.equal(answer.code, 0); check.equal(answer.asked.length, 0);
    answer = await run(["settings", "set", "approve", "phones", "never"], [password]); check.equal(answer.code, 0); check.ok(answer.out.some(line => line.includes("without a password")));
    answer = await run(["settings", "set", "approve", "phones", "device"]); check.equal((await ui.settings.get()).phoneMinutes, "computer");
    answer = await run(["settings", "set", "requests", "60"], [password]); check.equal(answer.code, 0); check.equal((await ui.settings.get()).requestMinutes, 60);
    answer = await run(["settings", "set", "approve", "never"], [], { tty: false }); check.equal(answer.code, 1); check.equal((await ui.settings.get()).approveMinutes, 30);
    answer = await run(["settings", "set", "approve", "No Such Computer", "5"]); check.equal(answer.code, 1);
    answer = await run(["settings", "set", "approve", "every"]); check.equal(answer.code, 0); check.equal((await ui.settings.get()).approveMinutes, 0);
    for (const [typed, minutes] of [["15m", 15], ["3h", 180], ["1440", 1440], ["1", 1], ["24h", 1440]]) { clock.time += 31000; answer = await run(["settings", "set", "approve", typed], [password]); check.equal(answer.code, 0); check.equal((await ui.settings.get()).approveMinutes, minutes); }
    for (const typed of ["1441", "25h", "1.5", "soon", "15s", "-1"]) for (const key of [["approve"], ["requests"], ["idle"], ["approve", "phones"]]) { answer = await run(["settings", "set", ...key, typed], [password]); check.ok(answer.code !== 0, `${key} ${typed}`); }
    for (const key of ["requests", "idle"]) { answer = await run(["settings", "set", key, "0"]); check.ok(answer.code !== 0); }
    clock.time += 31000; answer = await run(["settings", "set", "idle", "3h"], [password]); check.equal(answer.code, 0); check.equal((await ui.settings.get()).idleMinutes, 180);
  }

  stage = "a settings file of an earlier build";
  {
    await settled(); await service.shutdown();
    const file = join(home, "settings.json");
    await writeFile(file, JSON.stringify({ idleMinutes: 30, lockWithLastApp: false, language: "es", theme: "dark" }));
    service = await open(); services.push(service); ui = await as("vault-app"); agent = await as("synthetic-agent", "agent", agent.store);
    const view = await ui.settings.get();
    check.equal(view.idleMinutes, 30); check.equal(view.language, "es"); check.equal(view.approveMinutes, 15); check.equal(view.requestMinutes, 15);
    check.equal(JSON.parse(await readFile(file, "utf8")).theme, "dark");
  }

  stage = "Windows Hello over a request while Vault is locked";
  if (windows) {
    await ui.unlock(password); await ui.hello.enable(password); await ui.apps.allow("synthetic-agent");
    await ui.lock(); clock.time += 31000;
    const waiting = await submit();
    await ui.runs.approveWithHello(waiting.id, "1"); checks++;
    check.equal((await ui.status()).unlocked, true); check.equal((await ui.runs.list().then(rows => rows.filter(row => row.status === "pending"))).some(row => row.id === waiting.id), false);
    await ui.lock(); clock.time += 31000;
    const ssh = service.prompts.ssh({ id: "synthetic-ssh", name: "Synthetic ssh" }, { entry: "", label: "" });
    await ui.sshApprove(ssh.id, { hwnd: "1" }); checks++;
    check.equal((await ui.status()).unlocked, true); check.equal((await ui.prompts.list(true)).some(prompt => prompt.id === ssh.id), false);
  } else console.log("Skipped on this system: Windows Hello over a request while locked (needs Windows Hello).");
  stage = "closed to view: the idle time while a confirmation stands";
  {
    const memory = new VaultMemory(() => clock.time, MINUTE), lifecycle = new Lifecycle(memory, () => clock.time, 60000);
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    memory.open(key, memory.ticket()); lifecycle.proved();
    clock.time += MINUTE - 1; check.equal(memory.closed, false);
    clock.time += 1; check.equal(memory.closed, true); check.equal(memory.expired(), false); check.equal(lifecycle.proofValid(), true);
    // Use does not open it again, and it ends for good with the confirmation.
    check.equal(memory.touch(), true); check.equal(memory.closed, true);
    clock.time += 14 * MINUTE - 1; check.equal(memory.expired(), false);
    clock.time += 1; check.equal(memory.expired(), true); check.equal(memory.closed, false);
    // Opening it shows again; a lock by hand ends both.
    memory.open(key, memory.ticket()); lifecycle.proved(); clock.time += MINUTE; check.equal(memory.closed, true);
    memory.open(key, memory.ticket()); check.equal(memory.closed, false);
    memory.lock(); check.equal(lifecycle.proofValid(), false); check.equal(memory.closed, false);
  }
  stage = "closed to view: every route of the table but the listed ones answers locked";
  {
    await settled(); await service.shutdown();
    service = await startService({ home, now: () => clock.time, presenceMs: 1e12, prompts: { waitMs: 5 } }); services.push(service);
    ui = await as("vault-app"); agent = await as("synthetic-agent", "agent", agent.store);
    const bearer = await ui.store.get(), base = JSON.parse(await readFile(join(home, "run", "service.json"), "utf8"));
    await ui.unlock(password); await ui.settings.set({ ...await ui.settings.get(), idleMinutes: 5, approveMinutes: 60 }, { masterPassword: password });
    clock.time += 31000; await ui.lock(); clock.time += 31000; await ui.unlock(password);
    const waiting = await submit();
    clock.time += 6 * MINUTE;
    const status = await ui.status();
    check.equal(status.unlocked, false); check.equal(status.serving, true); check.equal(status.proofValid, true);
    for (const attempt of [() => ui.entries.list(), () => ui.entries.save(newEntry("note"), 0), () => ui.apps.list(), () => ui.settings.set({ idleMinutes: 5, lockWithLastApp: true, language: "es", theme: "system" }), () => ui.export("json", { masterPassword: password }), () => ui.remote.phones()]) await rejects(attempt, "locked");
    check.equal((await ui.runs.list().then(rows => rows.filter(row => row.status === "pending"))).some(row => row.id === waiting.id), true);
    await ui.runs.approveHeld(waiting.id); checks++;
    check.ok((await ui.settings.get()).approveMinutes === 60);
    // A request to see asks for an unlock, as with a locked Vault; unlocking leaves the state.
    const card = await ui.prompts.unlock(); check.equal((await ui.prompts.list(true)).some(prompt => prompt.id === card.id), true);
    await ui.unlock(password); check.equal((await ui.status()).unlocked, true); check.equal((await ui.entries.list()).length > 0, true);
    clock.time += 6 * MINUTE; check.equal((await ui.status()).serving, true);
    await ui.lock(); check.equal((await ui.status()).serving, undefined); clock.time += 31000;
    await ui.unlock(password); clock.time += 61 * MINUTE;
    const gone = await ui.status(); check.equal(gone.unlocked, false); check.equal(gone.serving, undefined);
    // The table walked: what is not listed refuses before it reads anything.
    await ui.unlock(password); clock.time += 6 * MINUTE;
    let refused = 0;
    for (const route of routes) {
      const listed = CLOSED_ROUTES.has(`${route.method} ${route.path}`);
      if (route.access === "public" || route.access === "bootstrap") { check.equal(listed, true); continue; }
      if (listed) continue;
      // Input of the right shape, so the answer is about the state and not about the input.
      const shaped = list => Object.fromEntries(list.split("|")[0].split(",").filter(Boolean).map(key => [key, "synthetic"])), query = new URLSearchParams(shaped(route.query ?? ""));
      const response = await fetch(`http://127.0.0.1:${base.port}${route.path.replace("{id}", "synthetic-agent")}${query.size ? `?${query}` : ""}`, { method: route.method, headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, ...route.method === "GET" ? {} : { body: JSON.stringify(shaped(route.keys)) } });
      const answer = await response.json();
      // Or one the app may not call at all.
      if (response.status === 403) continue;
      check.equal(response.status, 423, `${route.method} ${route.path} answered ${response.status}`); check.equal(answer.error.code, "locked"); refused++;
    }
    check.ok(refused > 20);
    for (const listed of CLOSED_ROUTES) check.ok(routes.some(route => `${route.method} ${route.path}` === listed), listed);
  }
  console.log(`Vault times tests passed (${checks} checks).`);
} catch (error) {
  console.error(`Vault times tests failed at ${stage}: ${error?.name === "AssertionError" ? error.message?.slice(0, 300) : error?.code ?? error?.message ?? "operation"}.`);
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /times\.test\.mjs/.test(line)).join("\n"));
  process.exitCode = 1;
} finally {
  childProcess.spawn = original; syncBuiltinESMExports();
  for (const service of services) { service.runs.stopAll(); await Promise.all([...service.runs.executions]).catch(() => undefined); }
  await Promise.all(clients.map(api => api.close().catch(() => undefined))); await Promise.all(services.map(service => service.shutdown().catch(() => undefined)));
  for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  await rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
