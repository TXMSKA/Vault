// The worker against a stand-in browser and host: who may ask what, where a value can go, which logins a page shows, saving, and the port to the host.
import assert from "node:assert/strict";
import { mock } from "node:test";
import { start, browserOf, SETTLE_MS } from "../src/broker.ts";
import { IDLE_MS, HOST_NAME } from "../src/host.ts";
import { accept, who } from "../src/messages.ts";
import { fakeBrowser, fakeHost, ID } from "./fake.mjs";

let checks = 0;
const check = Object.fromEntries(["equal", "deepEqual", "ok", "match"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const wait = ms => new Promise(done => setTimeout(done, ms));
const setup = options => { const host = fakeHost(options), browser = fakeBrowser(host); const worker = start(browser.api, { userAgentData: { brands: [{ brand: "Microsoft Edge" }] } }); return { host, ...browser, worker }; };
const values = entry => [entry.password];
const nowhere = (what, ...secrets) => { const text = JSON.stringify(what) ?? ""; for (const secret of secrets) check.equal(text.includes(secret), false); };
async function listFor(t, frame, field = "password") {
  const { token } = await frame.send({ type: "focus", field });
  const list = t.page("list", { tabId: frame.sender.tab.id });
  return { token, list, shown: await list.send({ type: "list", token }) };
}

// Who is speaking.
{
  const content = { id: ID, url: "https://example.com/a?x=1", origin: "https://example.com", frameId: 0, documentId: "d", tab: { id: 1 } };
  check.equal(who(content, ID).kind, "content");
  check.equal(who({ ...content, id: "another" }, ID), undefined);
  check.equal(who({ ...content, documentId: undefined }, ID), undefined);
  check.equal(who({ ...content, tab: undefined }, ID), undefined);
  check.equal(who({ ...content, documentId: "" }, ID), undefined);
  check.equal(who({ ...content, frameId: -1 }, ID), undefined);
  for (const origin of ["null", "file://", "data:", undefined]) check.equal(who({ ...content, origin }, ID), undefined);
  // A frame whose address is not of its origin is judged by the origin.
  check.equal(who({ ...content, url: "about:blank" }, ID).url, "https://example.com/");
  check.equal(who({ ...content, url: "https://other.example/x" }, ID).url, "https://example.com/");
  check.equal(who({ id: ID, url: `chrome-extension://dynamic-id/list.html#t` }, ID).page, "list");
  check.equal(who({ id: ID, url: `chrome-extension://${ID}/unknown.html` }, ID), undefined);
}
// What each may say.
{
  const content = who({ id: ID, url: "https://example.com", origin: "https://example.com", frameId: 0, documentId: "d", tab: { id: 1 } }, ID);
  const token = "01234567-89ab-4cde-8f01-23456789abcd", entry = token;
  check.ok(accept(content, { type: "focus", field: "password" }));
  check.ok(accept(content, { type: "submitted", username: "a", password: "b" }));
  for (const message of [null, "focus", [], {}, { type: "focus", field: "card" }, { type: "focus", field: "password", url: "https://other.example" }, { type: "submitted", username: "a", password: "x".repeat(16385) },
    { type: "fill", token, entry }, { type: "reveal", entry, field: "password" }, { type: "logins" }, { type: "copy", entry, field: "password" }, { type: "notice-reveal", token }, { type: "toString" }, { type: "constructor" }])
    check.equal(accept(content, message), false);
  const list = { kind: "page", page: "list", tabId: 1 };
  check.ok(accept(list, { type: "fill", token, entry }));
  for (const message of [{ type: "fill", token, entry, url: "https://example.com" }, { type: "fill", token: "nope", entry }, { type: "reveal", entry, field: "password" }, { type: "focus", field: "password" }, { type: "notice-reveal", token }, { type: "lock" }])
    check.equal(accept(list, message), false);
}
check.deepEqual([browserOf({ userAgentData: { brands: [{ brand: "Google Chrome" }] } }), browserOf({ brave: {} }), browserOf({ userAgent: "x OPR/1" }), browserOf({})], ["chrome", "brave", "opera", "chromium"]);

// A login saved for a site shows on every page of it.
{
  const t = setup();
  const bare = t.host.add("Portal", "portal.example.com"), deep = t.host.add("Deep", "https://deep.example/account/login");
  for (const url of ["https://portal.example.com/apps", "https://portal.example.com/apps/deeper/still?q=1#x", "https://www.portal.example.com/", "https://portal.example.com/after-navigation", "https://app.portal.example.com/x"]) {
    const { shown } = await listFor(t, t.content(url));
    check.deepEqual([url, shown.here.map(row => row.id)], [url, [bare.id]]);
  }
  const { shown } = await listFor(t, t.content("https://deep.example/"));
  check.deepEqual(shown.here.map(row => [row.id, row.match]), [[deep.id, "same"]]);
  // The address is the sender's, so a content script cannot name another.
  const elsewhere = await listFor(t, t.content("https://portal.example.com.evil.example/apps"));
  check.deepEqual(elsewhere.shown.here, []);
  nowhere(t.broadcasts, ...values(bare), ...values(deep));
  nowhere(shown, ...values(bare), ...values(deep));
}

// A value goes to the document with the field, and only when the list asks.
{
  const t = setup(), entry = t.host.add("Shop", "https://shop.example.com");
  const frame = t.content("https://shop.example.com/login"), other = t.content("https://shop.example.com/login", { tabId: 2 });
  const { token, list, shown } = await listFor(t, frame);
  check.equal(shown.site, "shop.example.com");
  // Neither the page nor another tab's list can use the token.
  check.equal(await frame.send({ type: "fill", token, entry: entry.id }), undefined);
  check.equal((await t.page("list", { tabId: 2 }).send({ type: "fill", token, entry: entry.id })).error, "stale");
  check.equal((await t.page("list", { tabId: 1 }).send({ type: "fill", token, entry: entry.id })).error, "stale");
  check.equal(t.host.asked.filter(request => request.op === "fill").length, 0);
  const answer = await list.send({ type: "fill", token, entry: entry.id });
  check.deepEqual(answer, { filled: true });
  const fills = t.sent.filter(item => item.message.type === "fill");
  check.deepEqual(fills.map(item => [item.tabId, item.to]), [[1, { documentId: frame.documentId }]]);
  check.equal(fills[0].message.password, entry.password);
  nowhere(answer, entry.password); nowhere(other.received, entry.password); nowhere(t.broadcasts, entry.password);
}
// A result that arrives after its list closed belongs to no field.
{
  const t = setup(), entry = t.host.add("Shop", "shop.example.com");
  const frame = t.content("https://shop.example.com/login");
  const { token, list } = await listFor(t, frame);
  const pending = list.send({ type: "fill", token, entry: entry.id });
  await frame.send({ type: "closed", token });
  check.equal((await pending).error, "stale");
  check.equal(frame.received.length, 0);
}
// A lock followed immediately by an unlock still ends the earlier read.
{
  const t = setup(), entry = t.host.add("Shop", "shop.example.com");
  const frame = t.content("https://shop.example.com/login");
  const { token, list } = await listFor(t, frame);
  const answer = t.host.answer;
  t.host.answer = request => {
    const result = answer(request);
    for (const state of ["locked", "ready"]) t.host.ports.at(-1).onMessage.fire({ event: "state", state });
    return result;
  };
  check.equal((await list.send({ type: "fill", token, entry: entry.id })).error, "stale");
  check.equal(frame.received.length, 0);
}
// A restarted worker closes leftover frames without opening a port.
{
  const t = setup(), frame = t.content("https://shop.example.com/login");
  const { token } = await listFor(t, frame);
  const restart = setup(), page = restart.content("https://shop.example.com/login");
  for (const [name, type] of [["list", "dismiss"], ["notice", "notice-close"]]) {
    await restart.page(name, { tabId: 1 }).send({ type: "alive", token });
    check.deepEqual(page.received.at(-1), { type, token });
  }
  check.deepEqual(restart.host.asked, []);
}
// Another site's login: refused until the person says so.
{
  const t = setup(), entry = t.host.add("Shop", "https://shop.example.com");
  const frame = t.content("https://shop-example.net/");
  const { token, list } = await listFor(t, frame);
  const refused = await list.send({ type: "fill", token, entry: entry.id });
  check.deepEqual([refused.error, refused.site], ["other_site", "shop.example.com"]);
  check.equal(frame.received.length, 0);
  check.deepEqual(await list.send({ type: "fill", token, entry: entry.id, other: true }), { filled: true });
}
// A field that asks for a new password never gets a saved one.
{
  const t = setup(), entry = t.host.add("Shop", "https://shop.example.com");
  const frame = t.content("https://shop.example.com/join");
  const { token, list } = await listFor(t, frame, "new");
  check.equal((await list.send({ type: "fill", token, entry: entry.id })).error, "invalid");
  check.deepEqual(await list.send({ type: "use", token, password: "made-up-generated-1" }), { filled: true });
  check.equal(frame.received.at(-1).generated, "made-up-generated-1");
  const code = await listFor(t, t.content("https://shop.example.com/2fa"), "code");
  check.deepEqual(await code.list.send({ type: "fill", token: code.token, entry: entry.id }), { filled: true });
}
// The popup fills the top frame of its tab, by the address the browser gives for it.
{
  const t = setup(), entry = t.host.add("Shop", "https://shop.example.com");
  const frame = t.content("https://shop.example.com/x", { tabId: 7 });
  const popup = t.page("popup");
  const site = await popup.send({ type: "site", tab: 7 });
  check.equal(site.documentId, frame.documentId);
  check.deepEqual([site.host, site.paused], ["shop.example.com", false]);
  check.deepEqual(await popup.send({ type: "complete", tab: 7, documentId: site.documentId, entry: entry.id }), { filled: true });
  check.equal(frame.received.at(-1).password, entry.password);
  check.equal((await popup.send({ type: "complete", tab: 8, documentId: site.documentId, entry: entry.id })).error, "no_field");
}

// Tab ids can be large. Confirmation belongs to the document seen in the popup, even on another page of the same site.
{
  const t = setup(), entry = t.host.add("Shop", "shop.example.com"), tab = 231456789;
  const popup = t.page("popup"), first = t.content("https://shop.example.com/apps", { tabId: tab });
  const { documentId } = await popup.send({ type: "site", tab });
  check.equal(documentId, first.documentId);
  const next = t.content("https://shop.example.com/next", { tabId: tab });
  check.equal((await popup.send({ type: "complete", tab, documentId, entry: entry.id, other: true })).error, "no_field");
  check.equal((await popup.send({ type: "suggest", tab, documentId, password: "made-up-generated" })).error, "no_field");
  check.equal(next.received.some(item => item.type === "fill"), false);
}
// Saving. A sent form is judged after the next page loads.
async function submit(t, url, username, password, tabId = 3) {
  const frame = t.content(url, { tabId });
  await frame.send({ type: "submitted", username, password });
  t.api.tabs.onUpdated.fire(tabId, { status: "complete" });
  await wait(360);
  const shown = t.sent.filter(item => item.message.type === "notice").at(-1);
  return { frame, token: shown?.message.token, page: t.page("notice", { tabId }) };
}
{
  const t = setup();
  const { token, page } = await submit(t, "https://new.example.com/login", "ana@example.com", "made-up-typed-1");
  const view = await page.send({ type: "notice", token });
  check.deepEqual([view.view, view.site, view.username], ["new", "new.example.com", "ana@example.com"]);
  nowhere(view, "made-up-typed-1");
  check.equal((await page.send({ type: "notice-reveal", token })).password, "made-up-typed-1");
  check.equal((await t.page("notice", { tabId: 3 }).send({ type: "notice-reveal", token })).error, "stale");
  const save = () => page.send({ type: "notice-save", token });
  const [first, again] = await Promise.all([save(), save()]);
  check.deepEqual(first, { done: "saved" }); check.equal(again.error, "busy");
  check.equal(t.host.entries.length, 1);
  check.equal(t.host.asked.find(request => request.op === "save").url, "https://new.example.com/login");
  check.equal((await page.send({ type: "notice-undo", token })).done, "undone");
  check.equal(t.host.entries.length, 0);
}
{
  const t = setup(), entry = t.host.add("Shop", "https://shop.example.com", { password: "made-up-old" });
  const same = await submit(t, "https://shop.example.com/login", entry.username, "made-up-old");
  check.equal(same.token, undefined);
  const { token, page } = await submit(t, "https://shop.example.com/login", entry.username, "made-up-changed");
  check.deepEqual([(await page.send({ type: "notice", token })).view, (await page.send({ type: "notice", token })).title], ["changed", "Shop"]);
  const update = () => page.send({ type: "notice-save", token });
  const [first, again] = await Promise.all([update(), update()]);
  check.deepEqual(first, { done: "updated" }); check.equal(again.error, "busy");
  check.equal(entry.version, 2);
  check.equal(entry.password, "made-up-changed");
  await page.send({ type: "notice-undo", token });
  check.equal(entry.password, "made-up-old");
}
// Two steps: the name of the first goes with the password of the second.
{
  const t = setup(), frame = t.content("https://two.example.com/a", { tabId: 3 });
  await frame.send({ type: "submitted", username: "first-step-name", password: "" });
  const { token, page } = await submit(t, "https://two.example.com/b", "", "made-up-second");
  check.equal((await page.send({ type: "notice", token })).username, "first-step-name");
  const later = await submit(t, "https://two.example.com/c", "", "made-up-third");
  check.equal((await later.page.send({ type: "notice", token: later.token })).username, "");
}
// Never on this site, and a paused site, offer nothing.
{
  const t = setup();
  const { token, page } = await submit(t, "https://never.example.com/", "a", "made-up-1");
  await page.send({ type: "notice", token }); await page.send({ type: "notice-never", token });
  check.deepEqual(t.stored.never, ["never.example.com"]);
  const before = t.sent.filter(item => item.message.type === "notice").length;
  await submit(t, "https://never.example.com/", "a", "made-up-2");
  check.equal(t.sent.filter(item => item.message.type === "notice").length, before);
  t.stored.paused = ["paused.example.com"];
  check.deepEqual(await t.content("https://paused.example.com/").send({ type: "focus", field: "password" }), { off: true });
  await submit(t, "https://paused.example.com/", "a", "made-up-3");
  check.equal(t.sent.filter(item => item.message.type === "notice").length, before);
  // Nothing but hosts was ever stored.
  check.deepEqual(Object.keys(t.stored).sort(), ["never", "paused"]);
}
// Locked: the notice offers to unlock, and judges after.
{
  const t = setup({ state: "locked" });
  const { token, page } = await submit(t, "https://locked.example.com/", "a", "made-up-locked");
  check.equal((await page.send({ type: "notice", token })).view, "locked");
  check.deepEqual(await page.send({ type: "notice-save", token }), { done: "saved" });
  check.ok(t.host.asked.some(request => request.op === "unlock"));
}

// Closing the card during unlock cancels the save. A later reply cannot take the place of a newer notice.
{
  const t = setup({ state: "locked" });
  const { token, page } = await submit(t, "https://locked.example/", "a", "made-up-locked");
  const saving = page.send({ type: "notice-save", token });
  await page.send({ type: "notice-close", token });
  check.equal((await saving).error, "stale");
  check.equal(t.host.entries.length, 0);
}
// Locking or revoking closes an offer, including any password the person revealed there.
for (const state of ["locked", "denied"]) {
  const t = setup();
  const { token, page } = await submit(t, "https://new.example/", "a", "made-up-new");
  await page.send({ type: "notice", token });
  t.host.ports.at(-1).onMessage.fire({ event: "state", state });
  check.equal(t.sent.at(-1).message.type, "notice-close");
  check.equal((await page.send({ type: "notice-reveal", token })).error, "stale");
}
// The states, and the port.
{
  const t = setup({ missing: true }), popup = t.page("popup");
  check.equal((await popup.send({ type: "state" })).state, "none");
}
{
  const t = setup({ silent: true }), popup = t.page("popup");
  check.equal((await popup.send({ type: "state" })).state, "old");
}
for (const state of ["locked", "ask", "denied", "none"]) {
  const t = setup({ state });
  const { shown } = await listFor(t, t.content("https://example.com/"));
  check.deepEqual([shown.state, shown.here, shown.all], [state, [], []]);
}
{
  const t = setup({ state: "ask" }), popup = t.page("popup");
  check.equal((await popup.send({ type: "connect" })).state, "ready");
  check.equal((await popup.send({ type: "lock" })).state, "locked");
  check.ok(t.broadcasts.some(message => message.type === "state" && message.state === "locked"));
}
// The service stops in the middle: the request fails and the next one opens a new port.
{
  const t = setup(), popup = t.page("popup");
  t.host.add("A", "https://example.com");
  await popup.send({ type: "logins" });
  t.host.ports.at(-1).drop("Native host has exited.");
  check.equal(t.worker.host.state, "error");
  check.equal((await popup.send({ type: "logins" })).all.length, 1);
  check.equal(t.host.connects, 2);
}
{
  mock.timers.enable({ apis: ["setTimeout"] });
  const t = setup(), popup = t.page("popup"), entry = t.host.add("A", "https://example.com", { picture: true });
  await popup.send({ type: "logins" });
  check.equal(t.host.asked[0].op, "hello"); check.equal(t.host.asked[0].browser, "edge");
  const pictures = () => popup.send({ type: "pictures", ids: [entry.id] });
  await Promise.all([pictures(), pictures()]); await pictures();
  check.equal(t.host.asked.filter(request => request.op === "pictures").length, 1);
  mock.timers.tick(IDLE_MS - 1); check.equal(t.host.ports[0].closed, false);
  mock.timers.tick(1); check.equal(t.host.ports[0].closed, true);
  mock.timers.reset();
}
check.equal(HOST_NAME, "com.txmska.vault");
check.ok(SETTLE_MS > 0);
console.log(`Extension worker: ${checks} checks passed.`);
// The notices kept waiting hold timers that nothing here needs.
process.exit(0);
