// The extension pages on the window's small test DOM. No browser, app or clipboard.
import assert from "node:assert/strict";
import "../../app/test/dom.mjs";
import { texts } from "../src/page.ts";

let checks = 0, now = 1000;
const check = (got, want) => { checks++; assert.equal(got, want); };
const roots = {}, listeners = [], sent = [], timers = [];
const flush = () => new Promise(done => setImmediate(done));
const click = async element => { await element.fire("click", { isTrusted: true, stopPropagation() {} }); await flush(); };
const name = (root, label) => root.all().find(item => item.attrs["aria-label"] === label);
const last = type => sent.findLast(item => item.type === type);
const words = root => root.all().flatMap(item => item.children.filter(child => typeof child === "string"));
const login = { id: crypto.randomUUID(), title: "Shop", website: "shop.example", username: "example", match: "related", hasCode: true };
let state = "ready", fail = false, release, unlock;
const push = next => {
  state = next;
  for (const listener of listeners) listener({ type: "state", state }, { id: "unit" });
};
document.querySelector = selector => document.body.querySelector(selector);
document.documentElement = document.createElement("html");
document.getElementById = id => roots[id] ??= document.createElement("main");
globalThis.location = { hash: "#test" };
globalThis.setInterval = fn => timers.push(fn);
globalThis.ResizeObserver = class { observe() {} };
globalThis.IntersectionObserver = class {
  constructor(run) { this.run = run; }
  observe() { this.run([{ isVisible: true, isIntersecting: true, intersectionRatio: 1 }]); }
  takeRecords() { return []; }
};
performance.now = () => now;
globalThis.chrome = {
  tabs: { query: async () => [{ id: 7 }] }, i18n: { getUILanguage: () => "en" },
  storage: { local: { get: async () => ({}) } },
  runtime: {
    id: "unit", onMessage: { addListener: fn => listeners.push(fn) },
    sendMessage: async message => {
      sent.push(message);
      const info = { state, language: "en" };
      switch (message.type) {
        case "state": return info;
        case "site": return { host: "shop.example", url: "http://shop.example:8080/apps", documentId: "doc" };
        case "list": if (fail) return { ...info, error: "gone" };
        case "logins": return { ...info, field: "password", here: [login], all: [login] };
        case "unlock": return new Promise(done => { unlock = done; });
        case "save": return new Promise(done => { release = done; });
        case "notice": return { ...info, view: "new", username: "example", site: "shop.example" };
        case "notice-reveal": return { password: "example-secret" };
        case "notice-save": return { done: "saved" };
        case "notice-undo": return { error: "not_found" };
        default: return {};
      }
    },
  },
};

check(texts("example-code", "label", true).querySelector("b").hasAttribute("title"), false);
await import("../src/popup.ts"); await flush();
const popup = roots.pp;
check(last("code"), undefined);
await click(popup.querySelector(".primary"));
check(!!popup.querySelector(".sheet"), true);
check(document.activeElement.children[0].children[0], "Cancel");
check(popup.querySelector(".area").inert, true);
push("locked"); await flush();
check(!!popup.querySelector(".sheet"), false);
check(words(popup).includes("Shop"), false);
await click(popup.querySelector(".primary"));
check(words(popup).includes("Waiting for Vault"), true);
check(popup.querySelector(".primary").disabled, true);
unlock({}); await flush();
push("ready"); await flush();
await click(popup.querySelector(".add"));
const password = popup.querySelectorAll("input").find(item => item.attrs.name === "password");
check(password.value.length > 0, true); check(password.hasAttribute("value"), false);
const form = popup.querySelector("form");
await Promise.all([form.fire("submit"), form.fire("submit")]);
check(sent.filter(item => item.type === "save").length, 1);
check(last("save").url, "http://shop.example:8080");
release({}); await flush();

fail = true;
await import("../src/list.ts"); await flush();
check(words(roots.pop).includes("Vault did not answer"), true);
fail = false; now += 600;
await click(roots.pop.querySelector(".er"));
check(words(roots.pop).includes("Shop"), true);
await click(roots.pop.querySelector(".er"));
check(words(roots.pop).includes("Use here"), true);
push("locked"); await flush();
await click(roots.pop.querySelector(".er"));
check(words(roots.pop).includes("Waiting for Vault"), true);
unlock({}); await flush(); push("ready"); await flush();
check(words(roots.pop).includes("Use here"), false);

await import("../src/notice.ts"); await flush(); now += 600;
const notice = roots.notice;
await click(name(notice, "Show"));
check(words(notice).includes("example-secret"), true);
check(notice.all().some(item => Object.values(item.attrs).includes("example-secret")), false);
await click(notice.querySelector(".pri"));
await click(notice.querySelector(".tst").querySelector("button"));
check(words(notice).includes("It could not be done"), true);
console.log(`Extension screens: ${checks} checks passed.`);
process.exit(0);
