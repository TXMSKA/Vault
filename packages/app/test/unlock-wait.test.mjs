/**
 * One unlock at a time, and no wait that can leave the app without a control that works: Windows Hello that does not answer, is left, or is overtaken by a lock or by
 * another way in; requests that arrive before, during and after; and the app's own request to the paired phones. Against a stand-in client, so every answer comes when the case says.
 */
import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { createLink, IDENTITY } from "../dist/main/link.js";

export const counts = { checks: 0 };
const check = new Proxy(assert, { get: (target, name) => (...args) => { counts.checks++; return target[name](...args); } });
const tick = ms => new Promise(done => setTimeout(done, ms));
const until = async (predicate, label) => { const end = Date.now() + 3000; while (!predicate()) { if (Date.now() > end) throw new assert.AssertionError({ message: `Never became true: ${label}` }); await tick(5); } };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const later = () => new Date(Date.now() + 60000).toISOString();
const asks = id => ({ id, kind: "unlock", app: { id: "tool", name: "Tool" }, summary: { reason: null }, expiresAt: later() });
const ssh = id => ({ id, kind: "ssh", app: { id: "ssh-1", name: "ssh.exe" }, summary: { entry: "", label: "" }, expiresAt: later() });

/** The service as the link sees it. `vault` is what status says; every Hello call waits for the case. */
function stand() {
  const vault = { unlocked: false }, waiting = [], calls = [], prompts = [], waits = [], signals = [];
  const hello = () => { const one = deferred(); waiting.push(one); return one.promise; };
  const client = {
    status: async () => ({ created: true, unlocked: vault.unlocked, hello: { enabled: true, available: true }, phoneUnlock: true }),
    settings: { get: async () => ({ idleMinutes: 5, lockWithLastApp: true, language: "en", theme: "dark" }) },
    erase: { progress: async () => { throw { code: "operation_missing" }; } },
    prompts: {
      list: async immediate => { if (!immediate) await tick(20); return [...prompts]; },
      dismiss: async id => { calls.push(`dismiss ${id}`); return { ok: true }; },
      unlock: async () => { calls.push("phone ask"); return { id: "phone-1" }; },
      wait: async () => { const one = deferred(); waits.push(one); return one.promise; },
    },
    hello: { unlock: (hwnd, id, signal) => { calls.push("hello"); signals.push(signal); return hello().then(() => { vault.unlocked = true; }); } },
    unlock: async () => { calls.push("password"); vault.unlocked = true; },
    lock: async () => { calls.push("lock"); vault.unlocked = false; },
    sshApprove: async () => { throw { code: "not_pending" }; },
    present: async () => {}, close: async () => {},
  };
  return { client, vault, waiting, calls, prompts, waits, signals };
}
const links = [];
async function open(options = {}) {
  const service = stand(), how = [];
  const link = createLink({ connect: async () => service.client, handle: () => "1", unlockedWith: by => how.push(by), ...options });
  links.push(link); link.start(); await until(() => link.snapshot().phase === "ready", "ready");
  return { link, how, ...service };
}
try {
  { // A request already on screen, and the locked screen's own wait: the request waits behind, and comes forward when the unlock ends well.
    const { link, prompts, waiting, how, calls } = await open();
    prompts.push(ssh("a")); await until(() => link.snapshot().prompt?.id === "a", "the card");
    const unlocking = link.unlockWithHello(); await until(() => waiting.length === 1, "Windows asked");
    check.equal(link.snapshot().prompt, null); check.deepEqual(link.snapshot().helloWait, { from: "screen", held: 1 });
    prompts.push(ssh("b")); await until(() => link.snapshot().helloWait?.held === 2, "two wait");
    check.equal(link.snapshot().prompt, null);
    check.deepEqual(await link.unlockWithHello(), { ok: false, code: "unlock_wait" }, "one wait for the whole app");
    check.equal(calls.filter(call => call === "hello").length, 1);
    waiting[0].resolve(); check.deepEqual(await unlocking, { ok: true });
    check.equal(link.snapshot().helloWait, undefined); check.equal(link.snapshot().unlocked, true); check.equal(link.snapshot().prompt?.id, "a"); check.deepEqual(how, ["hello"]);
    prompts.push(ssh("c")); await until(() => link.snapshot().pending === 3, "one after the unlock is ordinary");
  }
  { // Windows did not confirm the person: the answer is told apart from a lock, so that the screen says it.
    const { link, waiting, vault } = await open();
    const refused = link.unlockWithHello(); await until(() => waiting.length === 1, "Windows asked");
    waiting[0].reject({ code: "locked" }); check.deepEqual(await refused, { ok: false, code: "hello_refused" }); check.equal(vault.unlocked, false);
    const ended = link.unlockWithHello(); await until(() => waiting.length === 2, "Windows asked again");
    await link.lock(); check.deepEqual(await ended, { ok: false, code: "locked" });
  }
  { // Left by the person: every control again, and a Windows answer that comes later opens nothing.
    const { link, prompts, waiting, calls, vault, how, signals } = await open();
    const unlocking = link.unlockWithHello(); await until(() => waiting.length === 1, "Windows asked");
    prompts.push(ssh("a")); await until(() => link.snapshot().helloWait?.held === 1, "arrived during");
    link.stopHello(); check.deepEqual(await unlocking, { ok: false, code: "cancelled" });
    check.equal(link.snapshot().helloWait, undefined); check.equal(link.snapshot().prompt?.id, "a"); check.equal(signals[0].aborted, true, "the Windows window is taken away");
    waiting[0].resolve(); await until(() => calls.includes("lock"), "locked again"); check.equal(vault.unlocked, false); check.deepEqual(how, []);
  }
  { // Windows never answers: the wait ends by itself, the request is shown, and the next try is free. A late answer is the person's own and stays.
    const { link, prompts, waiting, calls } = await open({ helloMs: 60 });
    prompts.push(asks("a")); await until(() => link.snapshot().prompt?.id === "a", "the card");
    check.deepEqual(await link.unlockWithHello(), { ok: false, code: "no_answer" });
    check.equal(link.snapshot().helloWait, undefined); check.equal(link.snapshot().prompt?.id, "a");
    check.deepEqual(await link.unlockPrompt("a", "synthetic"), { ok: true }); check.ok(calls.includes("password"));
    check.ok(!calls.includes("lock"));
  }
  { // Lock answers at once, with the call to Windows still out and the service's own lock still busy.
    const { link, waiting, client, calls } = await open();
    const unlocking = link.unlockWithHello(); await until(() => waiting.length === 1, "Windows asked");
    const slow = deferred(), lock = client.lock; client.lock = async () => { await slow.promise; return lock(); };
    const locking = link.lock();
    check.equal(link.snapshot().unlocked, false); check.equal(link.snapshot().helloWait, undefined);
    check.deepEqual(await unlocking, { ok: false, code: "locked" });
    slow.resolve(); check.deepEqual(await locking, { ok: true }); check.ok(calls.includes("lock"));
    check.deepEqual(await link.lock(), { ok: true }, "already locked: it says so again");
  }
  { // A read of the state that began before the lock does not open the screen again.
    const { link, vault, client } = await open();
    vault.unlocked = true; await link.refresh(); check.equal(link.snapshot().unlocked, true);
    const slow = deferred(), status = client.status; let held = 0;
    client.status = async () => { const answer = await status(); if (!held++) await slow.promise; return answer; };
    const reading = link.refresh(); await until(() => held === 1, "a read is out");
    const seen = []; link.onChange(view => seen.push(view.unlocked));
    await link.lock(); slow.resolve(); await reading; await link.refresh();
    check.ok(seen.every(unlocked => !unlocked), "never said open again");
  }
  { // A late Hello must close the view again without turning a system lock into a manual one.
    const { link, client, waiting, vault } = await open(), locks = [];
    client.lock = async options => { locks.push(options); vault.unlocked = false; };
    const unlocking = link.unlockWithHello(); await until(() => waiting.length === 1, "Windows asked");
    await link.systemLock(); check.deepEqual(await unlocking, { ok: false, code: "locked" });
    waiting[0].resolve(); await until(() => locks.length === 2, "closed the view again");
    check.deepEqual(locks, [{ system: true }, { system: true }]); check.equal(vault.unlocked, false);
  }
  { // A system lock hides the entries and cancels an approval before the service replies.
    const { link, client, vault, prompts } = await open();
    vault.unlocked = true; await link.refresh();
    prompts.push(ssh("card")); await until(() => link.snapshot().prompt?.id === "card", "ssh card");
    let signal; const pending = deferred(), slow = deferred();
    client.sshApprove = (_id, _proof, asked) => { signal = asked; return pending.promise; };
    client.lock = async options => { check.deepEqual(options, { system: true }); await slow.promise; vault.unlocked = false; };
    const answer = link.keyApproveWithHello("card");
    check.deepEqual(await link.unlockWithPhone(), { ok: false, code: "busy" });
    const locking = link.systemLock();
    check.equal(link.snapshot().unlocked, false); check.equal(signal.aborted, true);
    check.deepEqual(await answer, { ok: false, code: "locked" });
    slow.resolve(); pending.resolve(); check.deepEqual(await locking, { ok: true });
  }
  { // Opened another way while Windows waits: the wait is over.
    const { link, vault, waiting } = await open();
    const unlocking = link.unlockWithHello(); await until(() => waiting.length === 1, "Windows asked");
    vault.unlocked = true; await link.refresh();
    check.deepEqual(await unlocking, { ok: true }); check.equal(link.snapshot().helloWait, undefined);
  }
  { // A card's Windows Hello: another card's or the screen's answer is refused meanwhile, and a request the service says is over leaves the screen.
    const { link, prompts, waiting } = await open();
    prompts.push(asks("a")); await until(() => link.snapshot().prompt?.id === "a", "the card");
    const card = link.unlockPromptWithHello("a"); await until(() => waiting.length === 1, "Windows asked");
    check.equal(link.snapshot().helloWait?.from, "card"); check.equal(link.snapshot().prompt?.id, "a", "the card that asked stays");
    check.deepEqual(await link.unlockWithHello(), { ok: false, code: "unlock_wait" });
    waiting[0].resolve(); check.deepEqual(await card, { ok: true });
  }
  {
    const { link, prompts } = await open();
    prompts.push(ssh("a")); await until(() => link.snapshot().prompt?.id === "a", "the card");
    check.deepEqual(await link.keyApprove("a", "synthetic"), { ok: false, code: "not_pending" }); check.equal(link.snapshot().prompt, null, "no card stays after its request ended");
  }
  { // The phones: approved, rejected, not answered, taken back. One at a time, and the app's own request is no card.
    const { link, prompts, waits, calls, vault } = await open();
    prompts.push({ id: "phone-1", kind: "unlock", app: { id: IDENTITY.id, name: IDENTITY.name }, summary: { reason: null }, expiresAt: later() });
    let asked = link.unlockWithPhone(); await until(() => waits.length === 1, "waiting");
    check.deepEqual(await link.unlockWithHello(), { ok: false, code: "unlock_wait" });
    check.equal(link.snapshot().phoneWait, true); check.equal(link.snapshot().prompt, null); check.equal(link.snapshot().pending, 0);
    check.deepEqual(await link.unlockWithPhone(), { ok: false, code: "busy" });
    waits[0].resolve({ state: "cancelled" }); check.deepEqual(await asked, { ok: false, code: "phone_rejected" }); check.equal(link.snapshot().phoneWait, undefined);
    asked = link.unlockWithPhone(); await until(() => waits.length === 2, "waiting"); waits[1].resolve({ state: "expired" }); check.deepEqual(await asked, { ok: false, code: "phone_expired" });
    asked = link.unlockWithPhone(); await until(() => waits.length === 3, "waiting"); link.stopPhone(); check.equal(link.snapshot().phoneWait, undefined);
    waits[2].resolve({ state: "cancelled" }); check.deepEqual(await asked, { ok: false, code: "cancelled" }); check.ok(calls.includes("dismiss phone-1"));
    asked = link.unlockWithPhone(); await until(() => waits.length === 4, "waiting"); vault.unlocked = true; waits[3].resolve({ state: "done" }); check.deepEqual(await asked, { ok: true }); check.equal(link.snapshot().unlocked, true);
  }
  { // "View all" lists every kind that one proof can answer, together; a run with a problem, an SSH request that unlocks and an unlock card stay out.
    const { link, prompts, client, calls } = await open();
    const base = (id, kind, summary) => ({ id, kind, app: { id: "tool", name: "Tool" }, summary, createdAt: new Date().toISOString(), expiresAt: later() });
    const run = id => base(id, "run", { project: "p", cwd: "C:\\p", commands: [["npm", "test"]] });
    client.runs = { list: async () => [{ id: "r2", short: null, problem: "missing" }, { id: "r1", short: null, problem: null }] };
    prompts.push(base("k", "key", { entry: "e", label: "Payments" }), run("r1"), run("r2"), ssh("locked-out"), base("h", "ssh", { entry: "e", label: "server" }), base("s", "sign", { name: "Releases", label: "a.zip", digest: "0".repeat(64) }), base("c", "signcreate", { name: "New" }), asks("u"));
    await until(() => link.snapshot().pending === 8, "all arrived");
    check.deepEqual(link.batchViews().map(view => view.id).sort(), ["c", "h", "k", "r1", "s"]); check.equal(link.snapshot().batch, 5);
    check.ok(link.snapshot().lifetime > 0 && link.snapshot().lifetime <= 60000, "the ring counts the time the request was given");
    let sent; client.prompts.approveAll = async ids => { sent = ids; return { results: ids.map(id => ({ id, ok: true })) }; };
    check.deepEqual(await link.approveAll(["k", "r1", "r2"]), { ok: false, code: "review_changed" }); check.equal(sent, undefined);
    check.equal((await link.approveAll(["k", "r1", "s"])).ok, true); check.deepEqual(sent, ["k", "r1", "s"]);
    check.ok(!calls.some(call => call.startsWith("dismiss")));
  }
  { // A key read that waits as an unlock names the key, when the service says it.
    const { link, prompts } = await open();
    prompts.push({ ...asks("w"), summary: { reason: null, wants: { kind: "key", name: "Payments" } } }); await until(() => link.snapshot().prompt?.id === "w", "the card");
    check.equal(link.snapshot().prompt.wants, "Payments");
  }
  console.log(`Unlock waits: ${counts.checks} checks passed.`);
} finally {
  for (const link of links) await link.stop().catch(() => undefined);
}
