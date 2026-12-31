// A single document through a change of address. Let the worker answer focus out of order.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { parse } from "./dom.mjs";
import { fakeBrowser, fakeHost } from "./fake.mjs";
import { start } from "../src/broker.ts";

const host = fakeHost(), browser = fakeBrowser(host), worker = start(browser.api, {});
const login = host.add("Portal", "example.com"), frame = browser.content("https://example.com/apps");
const listeners = new Map(), waiting = [], hosts = new Set(), closed = [];
const flush = () => new Promise(done => setImmediate(done));
const fire = (name, input, key) => listeners.get(name)({ isTrusted: true, composedPath: () => [input], key, preventDefault() {}, stopImmediatePropagation() {} });
const element = () => ({
  style: { setProperty() {} }, append() {}, setAttribute() {}, attachShadow: element, showPopover() {},
  addEventListener() {}, remove() { hosts.delete(this); }, getBoundingClientRect() { return {}; },
});
globalThis.document = parse('<form><input autocomplete="username"><input type="password"></form>');
const [user, pass] = document.querySelectorAll("input");
globalThis.HTMLInputElement = user.constructor;
Object.defineProperty(HTMLInputElement.prototype, "value", { get() { return this.text ?? ""; }, set(text) { this.text = text; } });
user.dispatchEvent = pass.dispatchEvent = () => {};
document.activeElement = user;
document.documentElement = { append: host => hosts.add(host) };
document.createElement = document.createElementNS = element;
globalThis.location = new URL(frame.sender.url);
globalThis.window = { scrollX: 0, scrollY: 0, addEventListener: (key, run) => listeners.set(key, run) };
window.navigation = window;
globalThis.innerHeight = 720; globalThis.innerWidth = 1080;
globalThis.requestAnimationFrame = run => queueMicrotask(run);
globalThis.getComputedStyle = () => ({ borderRadius: "0" });
globalThis.MutationObserver = globalThis.ResizeObserver = class { observe() {} disconnect() {} };
let receive;
globalThis.chrome = {
  runtime: {
    id: browser.api.runtime.id, getURL: path => path, onMessage: { addListener: fn => { receive = fn; } },
    async sendMessage(message) {
      if (message.type === "closed") closed.push(message.token);
      const answer = await frame.send(message);
      if (message.type !== "focus") return answer;
      return new Promise(done => waiting.push({ ...answer, finish: () => done(answer) }));
    },
  },
  storage: { local: browser.api.storage.local, onChanged: { addListener() {} } },
};
new Function(stripTypeScriptTypes(readFileSync(new URL("../src/content.ts", import.meta.url), "utf8")))();
await flush();
assert.equal(hosts.size, 2);
fire("focusin", user); await flush();
frame.sender.url = location.href = "https://example.com/apps/deep?q=1#x";
fire("currententrychange"); await flush();
assert.equal(waiting.length, 2);
waiting[0].finish(); await flush();
assert.equal(hosts.size, 2);
waiting[1].finish(); await flush();
assert.equal(hosts.size, 3);
const token = waiting[1].token;
const list = browser.page("list", { tabId: 1 });
const rows = await list.send({ type: "list", token });
assert.deepEqual(rows.here.map(row => row.id), [login.id]);
assert.equal(host.asked.at(-1).url, frame.sender.url);
fire("keydown", user, "Escape"); await flush();
assert.equal(hosts.size, 2);
assert.deepEqual(closed, waiting.map(item => item.token));
const fill = token => {
  let result;
  receive({ type: "fill", token, password: login.password, username: login.username }, { id: chrome.runtime.id }, answer => { result = answer.filled; });
  return result;
};
assert.equal(fill(token), false);
assert.equal(pass.value, "");
fire("focusin", user); await flush(); waiting[2].finish(); await flush();
assert.equal(fill(waiting[2].token), true);
assert.equal(pass.value === login.password, true);
// Changing a field during the name's input event must not put a password into its replacement.
pass.value = ""; user.dispatchEvent = () => { pass.attributes.type = "search"; };
fill(waiting[2].token);
assert.equal(pass.value, "");
worker.host.close();
console.log("Extension content: in-page navigation, dismissal and fill passed.");
