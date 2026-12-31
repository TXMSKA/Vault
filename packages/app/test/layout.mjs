// The screens in a headless browser over a made-up bridge, at the four sizes and in both languages: nothing wider than the window, a dialog's header ink inside
// its icon's height, no fact with its value far from its label, and nothing thrown. `node test/layout.mjs [WxH] [screens] [languages]`; with VAULT_SHOTS set to a
// folder, each screen is saved there. `node test/layout.mjs motion` pauses each motion at five points, compares the last with rest, and saves them as they are.
// `motion` records the opening; `again` the closing, the answer at the middle and one run in real time.
// run.mjs runs it over the screens with the most to overflow; it needs Chrome or Edge.
import "../../../test/guard.mjs";
import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import { stripTypeScriptTypes } from "node:module"; import { launchChrome, closeBrowser, navigate, evaluate, cdp, sleep } from "../../../remote/test/harness.mjs";
const here = import.meta.dirname, R = path.join(here, "../src/renderer/"), shots = process.env.VAULT_SHOTS;
const SIZES = ["920x640", "1280x800", "504x640", "360x336"], ALL = "welcome,create,key,kept,recovery,empty,list,card,env,ssh,apikey,copied:a&u,edit,qr,newkey,newgen,menu,generator,account,security,timemenu,never,custom,allow,phones,dots,pairing,apps,data,start,import,import:m,conflicts,general";
const motion = ["motion", "again"].includes(process.argv[2]), args = process.argv.slice(motion ? 3 : 2);
const sizes = args[0] ? args[0].split("/") : motion ? ["920x640", "360x336"] : SIZES, list = args[1] || ALL, languages = args[2] ? args[2].split("/") : motion ? ["es"] : ["es", "en"];
const type = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".html": "text/html" };
const server = http.createServer((q, r) => { const p = new URL(q.url, "http://x").pathname.slice(1) || "index.html";
  try { let d, name = p;
    if (p === "index.html") d = fs.readFileSync(R + p, "utf8").replace('<script type="module" src="main.js">', '<script type="module" src="layout-bridge.js"></script><script type="module" src="main.js">');
    else if (p === "layout-bridge.js") d = fs.readFileSync(path.join(here, p));
    else { let f = path.join(R, p); if (path.relative(R, f).startsWith("..")) throw new Error("outside"); if (!fs.existsSync(f) && f.endsWith(".js")) f = f.slice(0, -3) + ".ts"; d = fs.readFileSync(f); if (f.endsWith(".ts")) { d = stripTypeScriptTypes(d.toString()); name = "x.js"; } }
    r.setHeader("content-type", type[path.extname(name)] || "text/plain"); r.end(d); } catch { r.statusCode = 404; r.end(); } });
await new Promise(ok => server.listen(0, "127.0.0.1", ok)); const url = "http://127.0.0.1:" + server.address().port + "/";
const wait = ms => sleep(ms), click = sel => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return "missing ${sel.replace(/"/g,"'")}";e.click();return true})()`);
const nav = a => click(`.v-nav[data-anchor="${a}"]`);
const scripts = {
  list: async () => { await click(".erow"); }, listu: async () => { await click(".erow"); }, open: async () => { await click(".erow"); }, newkey: async () => { await click(".add"); await wait(150); await click(".menu .menu-item"); },
  edit: async () => { await click(".erow"); await wait(200); await click('.headtools button:last-child'); }, qr: async () => { await click(".erow"); await wait(250); await click('.code-row .ib.seg:not(.v-copy)'); },
  copied: async () => { await click(".erow"); await wait(250); await click('.v-acts .btn'); },
  generator: async () => { await click('.v-dk[aria-label="Generador"], .v-dk[aria-label="Generator"]'); }, empty: async () => {},
  account: () => click('.v-dk[aria-label="Ajustes"], .v-dk[aria-label="Settings"]'),
  ...Object.fromEntries(["security", "phones", "apps", "data", "general"].map(a => [a, async () => { await click('.v-dk[aria-label="Ajustes"], .v-dk[aria-label="Settings"]'); await wait(200); await nav(a); }])),
  appcard: async () => {},
  rename: async () => { await click('.v-dk[aria-label="Ajustes"], .v-dk[aria-label="Settings"]'); await wait(200); await nav("phones"); await wait(200); await click(".v-dots"); await wait(150); return evaluate(`(()=>{const e=[...document.querySelectorAll(".menu-item")].find(n=>/^(Cambiar nombre|Rename)$/.test(n.textContent));if(!e)return "missing rename";e.click();return true})()`); },
  pairing: async () => { await click('.v-dk[aria-label="Ajustes"]'); await wait(200); await nav("phones"); await wait(200); await click(".settings-phones > .btn"); },
  import: async () => { await click('.v-dk[aria-label="Ajustes"]'); await wait(200); await nav("data"); await wait(100); await click(".settings-section:not([hidden]) .v-go"); await wait(200); await click(".dropzone"); },
  allow: async () => { await scripts.security(); await wait(200); await click('.v-allow .btn'); }, timemenu: async () => { await scripts.security(); await wait(200); await click('.v-settings .settings-section:not([hidden]) .settings-row .select[aria-label^="En este"], .v-settings .settings-section:not([hidden]) .settings-row .select[aria-label^="On this"]'); }, never: async () => { await scripts.timemenu(); await wait(150); await evaluate('[...document.querySelectorAll(".menu-item")].at(-1)?.click()'); }, custom: async () => { await scripts.timemenu(); await wait(150); await evaluate('[...document.querySelectorAll(".menu-item")].at(-2)?.click()'); }, dots: async () => { await scripts.phones(); await wait(200); await click('.v-dots'); },
  start: async () => { await click('.v-dk[aria-label="Ajustes"]'); await wait(200); await nav("data"); await wait(100); await click(".settings-section:not([hidden]) .v-go"); },
  conflicts: async () => { await scripts.import(); await wait(300); await click(".v-importfoot .btn.primary"); },
  ...Object.fromEntries([["card", 1], ["env", 2], ["ssh", 3], ["apikey", 5]].map(([n, at]) => [n, async () => { await evaluate(`document.querySelectorAll(".erow")[${at}].click()`); }])),
  error: async () => { await click(".erow"); await wait(250); await click('.v-acts .btn'); },
  newgen: async () => { await scripts.newkey(); await wait(400); await click('.v-tune button'); },
  kept: async () => { await scripts.key(); await wait(400); await evaluate(`[...document.querySelectorAll(".v-sheetways .btn")].at(-1).click()`); },
  menu: async () => { await click(".add"); },
  welcome: async () => {}, create: async () => { await click(".choices .btn"); }, recovery: async () => { await click('[data-r]'); },
  key: async () => { await click(".choices .btn"); await wait(150); await evaluate(`(()=>{const i=[...document.querySelectorAll("input")];for(const x of i){x.value="una frase larga de prueba";x.dispatchEvent(new Event("input",{bubbles:true}))}document.querySelector("form").requestSubmit()})()`); },
};

/** What a page holds that the walk refuses. */
const CHECKS = `(() => {
  const found = [], shown = node => { const r = node.getBoundingClientRect(); return r.width && r.height && !node.closest("[hidden]") && getComputedStyle(node).visibility !== "hidden"; };
  for (const node of document.querySelectorAll("#app *")) if (shown(node) && node.getBoundingClientRect().right > innerWidth + 1 && !node.closest("svg, .dialview")) { found.push("wider than the window: " + node.className); break; }
  const ink = node => { const style = getComputedStyle(node), box = node.getBoundingClientRect(), context = document.createElement("canvas").getContext("2d"); context.font = style.fontStyle + " " + style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
    const m = context.measureText(node.textContent), height = parseFloat(style.lineHeight), base = box.top + (height - m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2 + m.fontBoundingBoxAscent; return { top: base - m.actualBoundingBoxAscent, bottom: base + m.actualBoundingBoxDescent }; };
  for (const head of document.querySelectorAll(".dialog .rhead")) { const tile = head.firstElementChild, title = head.querySelector("h2"), sub = head.querySelector("p"); if (!tile || !title || tile.contains(title) || !shown(head)) continue;
    const icon = tile.getBoundingClientRect(); if (ink(title).top < icon.top - 0.5 || sub && ink(sub).bottom > icon.bottom + 0.5) found.push("header ink outside its icon: " + title.textContent); }
  // A label and its value side by side, both plain text, with more than 96 px of nothing between them.
  for (const row of document.querySelectorAll("#app .setting, #app .kv > div, #app .v-fact, #app .v-cell, #app .account-menu-space, #app .sline")) { if (!shown(row) || row.children.length !== 2) continue; const [a, b] = row.children;
    if (a.querySelector("button, input, select") || b.matches("button, input, select, .toggle") || b.querySelector("button, input, select")) continue;
    const text = node => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect(); }; const x = text(a), y = text(b); if (y.top < x.bottom && y.left - x.right > 96) found.push("fact with a gap: " + row.textContent); }
  return [...found, ...window.__errors];
})()`;
const shot = async file => { const { data } = await cdp("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(shots, file), Buffer.from(data, "base64")); };
async function open(size, raw, lang, calm) {
  const [w, h] = size.split("x").map(Number), [n, flags = ""] = raw.split(":");
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: calm ? "reduce" : "no-preference" }] });
  await cdp("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await navigate(url + "?s=" + n + "&l=" + lang + (flags ? "&" + flags : "")); await wait(350); return n;
}
/** Each motion: the screen it starts from, the press that begins it, and the part whose place is compared with rest. */
const MOTIONS = {
  dock: { from: "rows", press: '.v-dk:nth-of-type(2)', part: ".v-mark" },
  category: { from: "account", press: '.v-nav[data-anchor="security"]', part: "#settings-security" },
  addmenu: { from: "rows", press: ".add", part: ".popover" },
  dots: { from: "phones", press: ".v-dots", part: ".popover" },
  qr: { from: "open", press: ".code-row .ib.seg:not(.v-copy)", part: ".v-qrdialog" },
  copy: { from: "open", press: ".v-acts .btn.primary", part: ".v-acts .v-line-time", endless: true },
};
/**
 * Each motion again as it closes, as it is answered at its middle, and once in real time. `open` begins it, `shut` is the way back (by default the same
 * part closing), `turn` is what is pressed at the middle. Numbers are [x, y, width, height, opacity with its ancestors'].
 */
const PRESS = sel => `document.querySelector(${JSON.stringify(sel)})?.click()`, ESCAPE = `(document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`;
const dk = n => `.v-dk:nth-of-type(${n})`, navTo = a => `.v-nav[data-anchor="${a}"]`;
const AGAIN = {
  dock: { from: "rows", open: PRESS(dk(2)), shut: PRESS(dk(1)), turn: PRESS(dk(3)), part: ".v-mark", moves: true },
  category: { from: "account", open: PRESS(navTo("security")), shut: PRESS(navTo("general")), turn: PRESS(navTo("data")), part: ".settings-section:not([hidden])" },
  addmenu: { from: "rows", open: PRESS(".add"), shut: ESCAPE, turn: ESCAPE, part: ".popover" },
  dots: { from: "phones", open: PRESS(".v-dots"), shut: ESCAPE, turn: ESCAPE, part: ".popover" },
  qr: { from: "open", open: PRESS(".code-row .ib.seg:not(.v-copy)"), shut: ESCAPE, turn: ESCAPE, part: ".v-qrdialog" },
  copy: { from: "open", open: PRESS(".v-acts .btn.primary"), turn: PRESS(".v-acts .btn"), part: ".v-acts .v-line-time", endless: true },
  update: { from: "account", own: true, open: `window.__emit({ update: "1.0.0-beta.9" })`, shut: `window.__emit({ update: null })`, turn: `window.__emit({ update: null })`, part: ".v-update-card" },
};
// An exit plays on a still copy in a closed shadow root, out of reach of querySelector and document.getAnimations: the page's animate() is noted as it is called.
const NOTE = `window.__made ??= (() => { const made = [], real = Element.prototype.animate; Element.prototype.animate = function (...args) { const run = real.apply(this, args); made.push([this, run]); return run; }; return made; })()`;
const NODE = part => `(window.__made.findLast(([node]) => node.isConnected && !document.contains(node) && node.matches(${JSON.stringify(part)}))?.[0] || document.querySelector(${JSON.stringify(part)}))`;
const RUNS = `[...new Set([...document.getAnimations(), ...window.__made.map(([, run]) => run)])].filter(a => a.playState !== "finished" && a.playState !== "idle")`;
const PLACE = part => `(() => { const node = ${NODE(part)}; if (!node) return null; const r = node.getBoundingClientRect(); let o = 1; for (let n = node; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return [r.x, r.y, r.width, r.height, o].map(v => Math.round(v * 100) / 100); })()`;
const apart = (a, b) => !a || !b ? (a || b ? Infinity : 0) : Math.max(...a.map((value, i) => Math.abs(value - b[i]) * (i === 4 ? 100 : 1)));
/** Presses, waits for what it brings and holds every motion where it starts. */
const hold = (action, part) => evaluate(`(async () => { ${NOTE}; window.__made.length = 0; ${action}; for (let i = 0; i < 30 && !${NODE(part)}; i++) await new Promise(requestAnimationFrame); await 0;
  const all = ${RUNS}; all.forEach(a => { a.pause(); a.currentTime = 0; }); window.__run = all;
  return Math.max(0, ...all.map(a => a.effect.getComputedTiming().endTime).filter(Number.isFinite)); })()`);
const seek = time => evaluate(`window.__run.forEach(a => { a.currentTime = ${time}; })`);
async function frames(tag, part, length, endless) {
  const span = endless ? 30000 : length, places = [];
  for (const [index, time] of [0, 16, span / 2, Math.max(0, span - 1)].entries()) { await seek(Math.min(time, Math.max(0, span - 1))); await wait(50); places.push(await evaluate(PLACE(part))); if (shots) await shot(`${tag}-${index}.png`); }
  await evaluate("window.__run.forEach(a => a.finish())"); await wait(80); places.push(await evaluate(PLACE(part))); if (shots) await shot(`${tag}-4.png`);
  return places;
}
async function again(size) {
  for (const [name, spec] of Object.entries(AGAIN)) {
    if (process.env.ONLY && !process.env.ONLY.split(",").includes(name)) continue;
    const start = async () => { const n = await open(size, spec.from, languages[0], false); await scripts[n]?.(); await wait(600); await evaluate("document.getAnimations().forEach(a => a.finish())"); await evaluate(NOTE + "; 1"); await wait(50); };
    const report = (what, length, places, note = "") => console.log(`${size}-${name}-${what} ${Math.round(length)} ms ${note} ${places.map(p => p ? p.join(",") : "gone").join(" | ")}`);
    if (spec.own) { await start(); const length = await hold(spec.open, spec.part), places = await frames(`${size}-${name}-own`, spec.part, length); walked++; report("own", length, places); }
    if (spec.shut) {
      await start(); await hold(spec.open, spec.part); await evaluate("window.__run.forEach(a => a.finish())"); await wait(80);
      const length = await hold(spec.shut, spec.part), places = await frames(`${size}-${name}-close`, spec.part, length); walked++; report("close", length, places);
      // A part that is closing is at its last frame either out of sight or where it stays.
      const [last, rest] = [places[3], places[4]]; if (apart(last, rest) > 0.5 && !(rest === null && last && last[4] < 0.05)) console.log(`  NOTE ${size}-${name}-close: the last frame is not what rest shows`);
    }
    await start(); const first = await hold(spec.open, spec.part); await seek(spec.endless ? 1000 : first / 2); await wait(50);
    const middle = await evaluate(PLACE(spec.part)), length = await hold(spec.turn, spec.part), places = await frames(`${size}-${name}-interrupted`, spec.part, length, spec.endless); walked++;
    report("interrupted", length, places, `at the middle ${middle?.join(",")};`);
    if (spec.moves && apart(middle, places[0]) > 0.5) failures.push(`${size}-${name}: answered at its middle it jumps ${apart(middle, places[0]).toFixed(1)} px before going on`);
    for (const way of spec.shut ? ["open", "shut"] : ["open"]) {
      await start(); if (way === "shut") { await evaluate(spec.open); await wait(600); }
      const run = await evaluate(`(async () => { ${NOTE}; window.__made.length = 0; const out = [], from = performance.now(); ${spec[way]}; for (let i = 0; i < 30; i++) { await new Promise(requestAnimationFrame); out.push([Math.round(performance.now() - from), ${PLACE(spec.part)}]); } return out; })()`);
      await wait(400); const rest = await evaluate(PLACE(spec.part)), seen = run.filter(([, place]) => place), settled = run.findIndex(([, place], i) => run.slice(i).every(([, other]) => apart(other, rest) <= 0.5));
      walked++; console.log(`${size}-${name}-real-${way}: first frame at ${run[0][0]} ms ${seen[0]?.[1].join(",") ?? "gone"}, at rest from ${settled < 0 ? "never" : run[settled][0] + " ms"}, ${new Set(run.map(([, p]) => String(p))).size} different frames`);
      if (!spec.endless && settled < 0) failures.push(`${size}-${name}-real-${way}: never reaches its place at rest`);
      if (!spec.endless && way === "open" && apart(run[0][1], rest) <= 0.5) failures.push(`${size}-${name}-real-${way}: the first painted frame is already the final one`);
    }
  }
}
const failures = []; let walked = 0;
try { await launchChrome(); } catch (error) {
  // A machine without Chrome or Edge says so; anything else is a failure.
  if (!["ENOENT", "ERR_INVALID_ARG_TYPE"].includes(error.code)) throw error;
  console.log("Vault app layout: skipped, no Chrome or Edge on this machine."); server.close(); process.exit(0);
}
try {
  if (process.argv[2] === "again") for (const size of sizes) await again(size);
  else if (motion) for (const size of sizes) for (const [name, spec] of Object.entries(MOTIONS).filter(([name]) => !process.env.ONLY || process.env.ONLY.split(",").includes(name))) for (const calm of [false, true]) {
    const tag = `${size}-${name}${calm ? "-reduced" : ""}`, n = await open(size, spec.from, languages[0], calm);
    if (spec.press) { await scripts[n]?.(); await wait(500); await evaluate(`document.getAnimations().forEach(a => a.finish()); document.querySelector(${JSON.stringify(spec.press)})?.click()`); }
    await wait(spec.press ? 40 : 0);
    const found = await evaluate(`(() => { const all = document.getAnimations(); all.forEach(a => a.pause()); window.__run = all; return { count: all.length, length: Math.max(0, ...all.map(a => a.effect.getComputedTiming().endTime)), there: !!document.querySelector(${JSON.stringify(spec.part)}) }; })()`);
    if (!found.there) { console.log(tag, "not on this screen"); continue; }
    walked++;
    const length = spec.endless ? 30000 : found.length, at = [0, 16, length / 2, Math.max(0, length - 1)], place = () => evaluate(`(() => { const node = document.querySelector(${JSON.stringify(spec.part)}), r = node.getBoundingClientRect(); return [r.x, r.y, r.width, r.height, Number(getComputedStyle(node).opacity)]; })()`);
    let last;
    for (const [index, time] of at.entries()) { await evaluate(`window.__run.forEach(a => { a.currentTime = ${time}; })`); await wait(60); if (shots) await shot(`${tag}-${index}.png`); if (index === 3) last = await place(); }
    await evaluate("window.__run.forEach(a => a.finish())"); await wait(60); if (shots) await shot(`${tag}-4.png`);
    const rest = await place(), jump = spec.endless ? 0 : Math.max(...last.map((value, i) => Math.abs(value - rest[i])));
    console.log(tag, `${found.count} animations, ${Math.round(found.length)} ms, jump at the end ${jump.toFixed(2)}`);
    if (jump > 0.5) failures.push(`${tag}: jumps ${jump.toFixed(2)} from the last frame to rest`);
    if (!spec.endless && found.length > 240.5) failures.push(`${tag}: ${found.length} ms is over 240`);
  }
  else for (const size of sizes) for (const lang of languages) for (const raw of list.split(",")) {
    // The walk finds its buttons by their Spanish names where it has to: those screens are walked in Spanish.
    if (lang === "en" && /^(pairing|allow|never|custom|timemenu|dots|import|conflicts|start)/.test(raw)) continue;
    const n = await open(size, raw, lang, true), tag = `${size}-${lang}-${raw.replace(":", "-")}`;
    try { const missing = await scripts[n]?.(); if (typeof missing === "string") failures.push(`${tag}: ${missing}`); } catch (error) { failures.push(`${tag}: ${error.message}`); }
    await wait(600); walked++;
    for (const item of await evaluate(CHECKS)) failures.push(`${tag}: ${item}`);
    if (shots) await shot(tag + ".png");
  }
} finally { await closeBrowser(); server.close(); }
for (const failure of failures) console.log(failure.slice(0, 300));
console.log(`Vault app layout: ${walked} ${motion ? "motions" : "screens"}, ${failures.length} failures.`);
process.exit(failures.length ? 1 : 0);
