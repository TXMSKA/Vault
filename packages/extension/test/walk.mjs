// Every screen of the built extension in both languages, dark, in a headless browser, with the worker played by stand-in.js. It takes captures and fails on
// text cut without an ellipsis, on anything wider than its window, on header ink outside its icon and on movement when less of it is asked for.
// node packages/extension/test/walk.mjs [captures folder]   (VAULT_BROWSER names the browser)
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, sleep, until } from "./cdp.mjs";
import { build } from "../scripts/build.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const captures = resolve(process.argv[2] ?? join(here, "../../../build/extension-captures")), store = join(captures, "store");
mkdirSync(store, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "extension-walk-"));
const made = build(join(work, "extension"), join(work, "compiled"));
const standIn = readFileSync(join(here, "stand-in.js"), "utf8");
const csp = JSON.parse(readFileSync(join(made.out, "manifest.json"), "utf8")).content_security_policy.extension_pages;

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".png": "image/png" };
const FIELD = "display:block;box-sizing:border-box;width:100%;height:40px;padding:0 40px 0 12px;border-radius:4px;border:1px solid #5a5d64;background:#1b1c1f;color:#eceded;font:400 14px/20px Segoe UI,system-ui;outline-color:#d6b46e";
/** A plain site, drawn so Vault's part stands out. */
function sitePage(kind, language, wide) {
  const es = language === "es";
  const fields = kind === "code" ? [[es ? "Código" : "Code", "text", "one-time-code"]] : kind === "new" ? [[es ? "Correo" : "Email", "email", "username"], [es ? "Contraseña nueva" : "New password", "password", "new-password"]]
    : [[es ? "Correo" : "Email", "email", "username"], [es ? "Contraseña" : "Password", "password", "current-password"]];
  return `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="dark"><body style="margin:0;padding:24px 48px;background:#232427;color:#eceded;font:400 14px/20px Segoe UI,system-ui">
<form style="width:${wide ? "360px;margin:120px auto" : "auto"}"><h3 style="margin:0 0 16px;font:600 22px/28px Segoe UI,system-ui">${kind === "new" ? es ? "Crear cuenta" : "Create account" : kind === "code" ? es ? "Verificar" : "Verify" : es ? "Entrar" : "Sign in"}</h3>
${fields.map(([label, type, auto], at) => `<label style="display:block;margin-bottom:16px;color:#b4b7bd;font-size:13px">${label}<input id="f${at}" type="${type}" autocomplete="${auto}" style="${FIELD};margin-top:4px"></label>`).join("")}
<div style="height:40px;border-radius:4px;background:#5a5d64;display:grid;place-items:center;font-weight:600;margin-top:24px">${es ? "Entrar" : "Continue"}</div></form></body>`;
}
const server = createServer((request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  if (url.pathname === "/site") { response.writeHead(200, { "content-type": TYPES[".html"] }); return response.end(sitePage(url.searchParams.get("kind"), url.searchParams.get("language"), url.searchParams.has("wide"))); }
  if (url.pathname === "/framed") {
    response.writeHead(200, { "content-type": TYPES[".html"] });
    return response.end(`<!doctype html><meta name="color-scheme" content="dark"><body style="margin:0;width:1280px;height:800px;background:#232427;overflow:hidden"><div style="position:absolute;top:0;left:0;right:0;height:44px;background:#2f3136"></div>
<iframe src="/popup.html" style="position:absolute;top:52px;right:16px;width:360px;height:560px;border:0;border-radius:12px;box-shadow:0 16px 48px #000a"></iframe></body>`);
  }
  try {
    const file = join(made.out, url.pathname.slice(1));
    assert.ok(file.startsWith(made.out));
    const headers = { "content-type": TYPES[extname(file)] ?? "application/octet-stream" };
    if (extname(file) === ".html") headers["content-security-policy"] = csp;
    const body = readFileSync(file); response.writeHead(200, headers); response.end(body);
  } catch { response.writeHead(404); response.end(); }
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

// Made-up logins, as the drawings have them.
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
function data(language) {
  const es = language === "es", login = (n, title, username, glyph, colour, extra = {}) => ({ id: id(n), version: 1, title, username, website: "https://shop.example.com", icon: `glyph:${glyph}:${colour}`, hasCode: false, match: "same", ...extra });
  const shop = login(1, es ? "Tienda" : "Shop", "ana@example.com", "shoppingCart", "#e88a80", { hasCode: true });
  const work = login(2, es ? "Tienda, trabajo" : "Shop, work", "orders@studio.example.com", "shoppingCart", "#83aee6");
  const family = login(3, es ? "Tienda, familia" : "Shop, family", "family.ruiz", "shoppingCart", "#86c290");
  const mail = login(4, es ? "Correo de trabajo" : "Work mail", "ana@example.com", "mail", "#83aee6", { website: "https://mail.example.com", match: undefined, hasCode: true });
  const bank = login(5, es ? "Banco Atlas" : "Atlas Bank", "ana.ruiz", "landmark", "#86c290", { website: "https://bank.example.org", match: undefined });
  const host = login(6, es ? "Panel del hosting" : "Hosting panel", "ana.ruiz", "cloud", "#83aee6", { website: "https://panel.example.net", match: undefined });
  const long = login(7, (es ? "Portal de atención a las personas asociadas de la cooperativa " : "Member service portal of the neighbourhood cooperative ").repeat(2), "a.very.long.username.that.does.not.fit.anywhere@subdomain.example.com", "globe", "#b39ae0");
  const rest = Array.from({ length: 42 }, (_, at) => login(10 + at, `${es ? "Cuenta" : "Account"} ${at + 1}`, "ana.ruiz", "key", "#72bfbd", { website: "https://other.example.org", match: undefined }));
  const seven = [shop, work, family, ...Array.from({ length: 4 }, (_, at) => login(60 + at, `${shop.title} ${at + 4}`, "ana.ruiz", "shoppingCart", "#e5a06a"))];
  return { shop, work, family, mail, bank, host, long, seven, all: [shop, mail, bank, host, work, family, ...rest] };
}

const browser = await launch({ args: ["--lang=en-US", "--hide-scrollbars", "--force-color-profile=srgb"] });
const taken = [], problems = [];
async function open(scene, path, width, height, { reduced = false } = {}) {
  const tab = await browser.page();
  await tab.call("Page.enable"); await tab.call("Runtime.enable");
  await tab.call("Page.addScriptToEvaluateOnNewDocument", { source: `const scene = ${JSON.stringify(scene)};\n${standIn}` });
  await tab.call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1.5, mobile: false });
  await tab.call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }, { name: "prefers-reduced-motion", value: reduced ? "reduce" : "no-preference" }] });
  await tab.call("Emulation.setFocusEmulationEnabled", { enabled: true });
  const listener = message => { if (message.sessionId === tab.sessionId && (message.method === "Runtime.exceptionThrown" || message.method === "Runtime.consoleAPICalled" && message.params.type === "error")) problems.push(`${path}: ${message.params.exceptionDetails?.exception?.description ?? message.params.args?.[0]?.value}`); };
  browser.listeners.add(listener);
  await tab.goto(`${origin}${path}`);
  await tab.evaluate("document.fonts.ready.then(() => true)");
  await sleep(250);
  tab.close = async () => { browser.listeners.delete(listener); await browser.send("Target.closeTarget", { targetId: tab.targetId }); };
  return tab;
}
/** Every frame of the extension in the tab: its document, reachable as they share an origin here. */
const DOCUMENTS = "[document, ...[...document.querySelectorAll('iframe')].map(f => f.contentDocument)]";
async function inspect(tab, name, limit) {
  const found = await tab.evaluate(`(()=>{const out=[];for(const d of ${DOCUMENTS}){if(!d)continue;
    for(const e of d.querySelectorAll('b,span,h1,h2,p,strong,code,button')){const s=d.defaultView.getComputedStyle(e);if(s.display==='inline'||s.visibility==='hidden')continue;
      if(e.scrollWidth>e.clientWidth+1&&s.textOverflow!=='ellipsis'&&s.overflow!=='auto'&&!e.matches('.sr'))out.push('cut: '+e.textContent.slice(0,40));}
    if(d.documentElement.scrollWidth>Math.min(d.defaultView.innerWidth,${limit})+1)out.push('wider: '+d.documentElement.scrollWidth);
    for(const h of d.querySelectorAll('.dh')){const icon=h.querySelector('.dhi').getBoundingClientRect(),c=d.createElement('canvas').getContext('2d');
      for(const e of h.querySelectorAll('h2,p')){const s=d.defaultView.getComputedStyle(e),r=e.getBoundingClientRect();c.font=s.fontWeight+' '+s.fontSize+' '+s.fontFamily;const m=c.measureText(e.textContent);
        const base=r.top+(r.height-m.fontBoundingBoxAscent-m.fontBoundingBoxDescent)/2+m.fontBoundingBoxAscent;
        if(base-m.actualBoundingBoxAscent<icon.top-0.5||base+m.actualBoundingBoxDescent>icon.bottom+0.5)out.push('ink outside the icon: '+e.tagName);}}}
    return out;})()`);
  problems.push(...found.map(item => `${name}: ${item}`));
}
async function shoot(tab, name, clip, folder = captures) {
  await sleep(300);
  const answer = await tab.call("Page.captureScreenshot", { format: "png", ...clip ? { clip: { ...clip, scale: 1 } } : {} });
  writeFileSync(join(folder, `${name}.png`), Buffer.from(answer.data, "base64")); taken.push(name);
}
const backdrop = tab => tab.call("Emulation.setDefaultBackgroundColorOverride", { color: { r: 35, g: 36, b: 39, a: 1 } });
const listDocument = "document.querySelector('vault-overlay') && [...document.querySelectorAll('vault-overlay')]";

async function walk(language) {
  const d = data(language), site = "shop.example.com";
  // The list under a field, drawn by the content script on a plain site.
  const lists = [
    ["list-one", "login", { here: [d.shop], all: d.all, site }],
    ["list-several", "login", { here: d.seven, all: d.all, site }],
    ["list-code", "code", { here: [d.shop], all: d.all, field: "code", site }],
    ["list-new", "new", { here: [], all: d.all, field: "new", site }],
    ["list-locked", "login", { state: "locked", site }],
    ["list-connect", "login", { state: "ask", site }],
    ["list-denied", "login", { state: "denied", site }],
    ["list-no-vault", "login", { state: "none", site }],
    ["list-old-vault", "login", { state: "old", site }],
    ["list-no-login", "login", { here: [], all: d.all, site: "new.example.com" }],
    ["list-long", "login", { here: [d.long, { ...d.shop, match: "related", website: "https://pay.shop.example.com" }], all: d.all, site }],
  ];
  for (const [name, kind, scene] of lists) {
    const tab = await open({ ...scene, language }, `/site?kind=${kind}&language=${language}`, 384, 440);
    await tab.call("Runtime.evaluate", { expression: readFileSync(join(made.out, "content.js"), "utf8") });
    await sleep(300);
    await tab.click(kind === "new" ? "#f1" : "#f0");
    await sleep(900);
    await inspect(tab, `${name}-${language}`, 384);
    await shoot(tab, `${name}-${language}`);
    await tab.close();
  }
  // A login of another site: the press is a real one, so this also proves the list counts it.
  {
    const tab = await open({ here: [{ ...d.shop, match: "related" }], all: d.all, site: "shop-example.net", language }, `/site?kind=login&language=${language}`, 384, 440);
    await tab.call("Runtime.evaluate", { expression: readFileSync(join(made.out, "content.js"), "utf8") });
    await sleep(300); await tab.click("#f0"); await sleep(1000);
    // The frame is in a closed shadow root: it is pressed where it stands, under the field.
    const at = await tab.evaluate("(()=>{const r=document.querySelector('#f0').getBoundingClientRect();return [r.x+r.width/2,r.bottom+8+30]})()");
    await tab.clickAt(at[0], at[1]); await sleep(600);
    await shoot(tab, `list-other-site-${language}`);
    await tab.close();
  }
  // The notice.
  const notices = [["notice-save", { view: "new", site, username: "ana@example.com" }], ["notice-update", { view: "changed", site, title: d.shop.title, username: "ana@example.com" }], ["notice-locked", { view: "locked", site, username: "ana@example.com" }],
    ["notice-long", { view: "changed", site, title: d.long.title, username: d.long.username }]];
  for (const [name, notice] of notices) {
    const tab = await open({ notice, language }, "/notice.html#01234567-89ab-4cde-8f01-23456789abcd", 360, 340);
    await backdrop(tab); await inspect(tab, `${name}-${language}`, 360);
    await shoot(tab, `${name}-${language}`);
    if (name === "notice-save") {
      await sleep(600); await tab.click(".dh .ib2"); await until(() => tab.evaluate("!!document.querySelector('.popover')"), 3000, "the menu");
      await shoot(tab, `notice-menu-${language}`);
      await tab.key("Escape", "Escape", 27); await sleep(900);
      await tab.click(".b.pri"); await until(() => tab.evaluate("!!document.querySelector('.tst')"), 3000, "the saved notice");
      await inspect(tab, `notice-saved-${language}`, 360); await shoot(tab, `notice-saved-${language}`, { x: 0, y: 0, width: 360, height: 72 });
    }
    await tab.close();
  }
  // The popup.
  const popup = async (name, scene, height = 560, act) => {
    const tab = await open({ site, here: [d.shop], all: d.all, ...scene, language }, "/popup.html", 360, height);
    await act?.(tab);
    await sleep(300); await inspect(tab, `${name}-${language}`, 360);
    await shoot(tab, `${name}-${language}`);
    await tab.close();
  };
  await popup("popup-home", {});
  await popup("popup-search", {}, 560, async tab => { await tab.click(".search input"); await tab.type("ana"); });
  await popup("popup-entry", {}, 560, async tab => { await tab.click(`.er[data-id="${d.mail.id}"]`); });
  await popup("popup-add", { site: "new.example.com", here: [] }, 560, async tab => { await tab.click(".top .add"); });
  await popup("popup-no-login", { site: "new.example.com", here: [] });
  await popup("popup-generator", {}, 560, async tab => { await tab.click(".v-dockin .v-dk:nth-of-type(2)"); });
  await popup("popup-menu", {}, 560, async tab => { await tab.click(".ph2 .ib2"); });
  await popup("popup-paused", { paused: [site] });
  await popup("popup-long", { here: [d.long], all: [d.long, ...d.all] });
  await popup("popup-empty", { site: undefined, here: [], all: [] });
  for (const [name, state] of [["popup-locked", "locked"], ["popup-connect", "ask"], ["popup-no-vault", "none"], ["popup-old-vault", "old"], ["popup-denied", "denied"], ["popup-unreachable", "error"]]) await popup(name, { state }, 400);
  // Settings.
  for (const [name, scene] of [["options", { only: true, paused: ["panel.example.com"], never: ["bank.example.com", "intranet.example.com"] }], ["options-empty", {}]]) {
    const tab = await open({ ...scene, language }, "/options.html", 560, 520);
    await inspect(tab, `${name}-${language}`, 560); await shoot(tab, `${name}-${language}`);
    await tab.close();
  }
  // The captures of the store, 1280 by 800.
  {
    const tab = await open({ here: [d.shop, d.work, d.family], all: d.all, site, language }, `/site?kind=login&language=${language}&wide`, 1280, 800);
    await tab.call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await tab.call("Runtime.evaluate", { expression: readFileSync(join(made.out, "content.js"), "utf8") });
    await sleep(300); await tab.click("#f0"); await sleep(900); await shoot(tab, `1-list-${language}`, undefined, store);
    await tab.evaluate("document.activeElement.blur()");
    await tab.evaluate("window.__deliver({ type: 'notice', token: '01234567-89ab-4cde-8f01-23456789abcd' })");
    await tab.close();
  }
  {
    const tab = await open({ notice: { view: "new", site, username: "ana@example.com" }, language }, `/site?kind=login&language=${language}&wide`, 1280, 800);
    await tab.call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await tab.call("Runtime.evaluate", { expression: readFileSync(join(made.out, "content.js"), "utf8") });
    await sleep(300); await tab.evaluate("window.__deliver({ type: 'notice', token: '01234567-89ab-4cde-8f01-23456789abcd' })");
    // The frame says its height as the worker would pass it on.
    await sleep(500); await tab.evaluate("window.__deliver({ type: 'notice-size', token: '01234567-89ab-4cde-8f01-23456789abcd', width: 360, height: 251 })");
    await sleep(500); await shoot(tab, `2-save-${language}`, undefined, store);
    await tab.close();
  }
  {
    const tab = await open({ site, here: [d.shop], all: d.all, language }, "/framed", 1280, 800);
    await tab.call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await sleep(800); await shoot(tab, `3-popup-${language}`, undefined, store);
    await tab.close();
  }
  // Movement: a change of screen moves, and with less movement asked for nothing travels or grows.
  for (const reduced of [false, true]) {
    const tab = await open({ site, here: [d.shop], all: d.all, language }, "/popup.html", 360, 560, { reduced });
    await tab.click(".v-dockin .v-dk:nth-of-type(2)");
    const moving = await tab.evaluate("document.getAnimations().map(a => ({ travels: a.effect.getKeyframes().some(k => k.transform && k.transform !== 'none'), time: a.effect.getTiming().duration }))");
    if (!reduced && !moving.length) problems.push(`motion-${language}: a change of screen did not move`);
    if (reduced && moving.some(item => item.travels && item.time > 0)) problems.push(`motion-${language}: something travels with less motion asked for`);
    await tab.close();
  }
}

try {
  for (const language of ["es", "en"]) await walk(language);
} finally {
  await browser.close();
  server.close();
  const { rmSync } = await import("node:fs"); rmSync(work, { recursive: true, force: true });
}
console.log(problems.length ? `Extension walk: ${problems.length} problems.\n${[...new Set(problems)].join("\n")}` : `Extension walk: ${taken.length} captures, no problem found.`);
process.exitCode = problems.length ? 1 : 0;
