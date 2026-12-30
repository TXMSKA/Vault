// Shared e2e harness: headless Chrome or Edge over CDP with a WebAuthn virtual authenticator, and small helpers. Headless only, 127.0.0.1 only, zero dependencies.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, '..');
const BROWSERS = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].filter(Boolean);
const BROWSER = BROWSERS.find((p) => existsSync(p));

export const b64u = (b) => Buffer.from(b).toString('base64url');
export const unb64u = (s) => Buffer.from(s, 'base64url');
export const sha256 = (b) => createHash('sha256').update(b).digest();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const secrets = new Set();
export const redact = (s) => {
  let t = String(s);
  t = t.replace(/#p=[A-Za-z0-9_.-]+/g, '#p=<redacted>');
  for (const x of secrets) if (x) t = t.split(x).join('<redacted>');
  return t;
};
export const log = (...a) => console.log(redact(a.join(' ')));

export const res = { passed: 0, failed: 0, failures: [] };
export function ok(name, cond, detail = '') {
  if (cond) { res.passed++; log(`  PASS  ${name}${detail ? '  (' + detail + ')' : ''}`); }
  else { res.failed++; res.failures.push(name); log(`  FAIL  ${name}${detail ? '  (' + detail + ')' : ''}`); }
  return !!cond;
}
export async function runCase(title, fn) {
  log(`\n== ${title}`);
  try { await fn(); } catch (e) { ok(`${title}: no exception`, false, e && e.message ? e.message : e); }
}
export async function waitFor(fn, timeoutMs = 10000, every = 150) {
  const end = Date.now() + timeoutMs; let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch { /* retry */ }
    await sleep(every);
  }
  return null;
}

// ---------- CDP ----------
let chrome, ws, nextId = 1, sessionId;
export let authId;
export const consoleLog = []; // CSP violations, exceptions and console errors seen by the page
const pending = new Map();
/** Called with every protocol event. */
export const listeners = new Set();
export function cdp(method, params = {}, sess = sessionId) {
  const id = nextId++;
  return new Promise((resolve, rej) => {
    pending.set(id, { res: resolve, rej, method });
    ws.send(JSON.stringify({ id, method, params, ...(sess ? { sessionId: sess } : {}) }));
  });
}
export async function evaluate(expr) {
  const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}
export const q = (id) => `document.querySelector('[data-testid="${id}"]')`;
export const exists = (id) => evaluate(`!!${q(id)}`);
export const visible = (id) => evaluate(`(()=>{const e=${q(id)};return !!e && e.getClientRects().length>0 && getComputedStyle(e).visibility!=='hidden';})()`);
export const textOf = (id) => evaluate(`(()=>{const e=${q(id)};return e?e.textContent.trim():null})()`);
export const click = (id) => evaluate(`(()=>{const e=${q(id)};if(!e)return false;e.click();return true})()`);
export const count = (sel) => evaluate(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
export const screen = () => evaluate(`(()=>{const e=document.querySelector('#root > [data-testid^="screen-"]');return e?e.getAttribute('data-testid'):null})()`);
export const waitScreen = (name, ms = 12000) => waitFor(async () => (await screen()) === name, ms, 120);
export const phoneState = () => evaluate(`JSON.stringify(window.__vaultTest && window.__vaultTest.state)`).then((s) => { try { return JSON.parse(s); } catch { return s; } });
export async function setCode(code) {
  await evaluate(`(()=>{const f=[...document.querySelectorAll('[data-testid^="code-"].field, input.field')];const c=${JSON.stringify(code)};f.forEach((x,i)=>{x.value=c.slice(i*4,i*4+4);x.dispatchEvent(new Event('input',{bubbles:true}))});return f.length})()`);
}

/** The phone's platform authenticator, in place of the one before it; with `prf` its passkeys give a key, as those that can unlock do. */
export async function useAuthenticator({ prf = false } = {}) {
  if (authId) await cdp('WebAuthn.removeVirtualAuthenticator', { authenticatorId: authId });
  ({ authenticatorId: authId } = await cdp('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
    isUserVerified: true, automaticPresenceSimulation: true, ...prf ? { hasPrf: true, ctap2Version: 'ctap2_1' } : {} } }));
}
export async function launchChrome({ width = 390, height = 844, dpr = 2, prf = false, args = [] } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'vault-e2e-profile-'));
  chrome = spawn(BROWSER, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--hide-scrollbars',
    '--lang=en-US', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', ...args, 'about:blank'],
  { stdio: 'ignore', windowsHide: true });
  chrome.profile = profile;
  const f = join(profile, 'DevToolsActivePort');
  const lines = await waitFor(() => existsSync(f) && readFileSync(f, 'utf8').split('\n').filter(Boolean).length >= 2 && readFileSync(f, 'utf8').split('\n'), 20000, 100);
  if (!lines) throw new Error('Chrome DevToolsActivePort not found');
  ws = new WebSocket(`ws://127.0.0.1:${lines[0]}${lines[1]}`);
  await new Promise((resolve, rej) => { ws.onopen = resolve; ws.onerror = () => rej(new Error('ws error')); });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method) for (const listener of listeners) listener(m);
    if (m.method === 'Log.entryAdded') consoleLog.push({ kind: 'log', level: m.params.entry.level, text: String(m.params.entry.text || '').slice(0, 300), url: m.params.entry.url || '' });
    else if (m.method === 'Runtime.exceptionThrown') consoleLog.push({ kind: 'exception', level: 'error', text: String(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 300) });
    else if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) consoleLog.push({ kind: 'console', level: m.params.type, text: m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300) });
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.rej(new Error(`${p.method}: ${m.error.message}`)) : p.res(m.result);
    }
  };
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' }, undefined);
  ({ sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true }, undefined));
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Log.enable');
  await cdp('WebAuthn.enable', { enableUI: false });
  await useAuthenticator({ prf });
  await setViewport(width, height, dpr);
}
/** `device` is the size of the screen itself, when it is not the window's: a keyboard takes height from the window only. */
export async function setViewport(width, height, dpr = 2, device = null) {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false, ...device ? { screenWidth: device[0], screenHeight: device[1] } : {} });
}
export async function navigate(url) {
  await cdp('Page.navigate', { url });
  await waitFor(() => evaluate('document.readyState').then((s) => s === 'complete'), 15000, 100);
}
export async function reload() {
  await cdp('Page.reload', {});
  await sleep(200);
  await waitFor(() => evaluate('document.readyState').then((s) => s === 'complete'), 15000, 100);
}
export async function closeBrowser() {
  try { if (ws) ws.close(); } catch { /* */ }
  try { if (chrome) { chrome.kill(); await sleep(500); } } catch { /* */ }
  try { if (chrome?.profile) rmSync(chrome.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* */ }
}
export const hasBrowser = () => !!BROWSER;
