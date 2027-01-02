// End to end: the real Vault service (in-process, temporary home) + the relay mock + the phone app in headless Chrome or Edge
// with a WebAuthn virtual authenticator. Needs a built tree for packages/client/dist (npm run build). Not part of the light checks.
// Usage: node remote/test/e2e.mjs (E2E_SHOTS=<folder> also saves each phone screen at 390x844, the smallest 320x568 and the largest 430x932)
import '../../test/guard.mjs';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { newEntry } from 'vault-core';
import {
  ROOT, log, sleep, waitFor, ok, runCase, res, b64u, unb64u, secrets, launchChrome, closeBrowser, hasBrowser, navigate, evaluate,
  click, exists, visible, textOf, count, screen, waitScreen, setCode, consoleLog, cdp, setViewport, reload, listeners, phoneState,
} from './harness.mjs';
import { startQuantum } from './quantum-fake.mjs';
import { encodeQr } from '../../packages/app/src/renderer/qr.ts';
import { readVapid, startPush, subscriber } from './push-fake.mjs';

// Screens for review, only when asked: each at the usual phone size, the smallest ones and the largest, then back to the usual one.
const SHOTS = process.env.E2E_SHOTS;
// `prep`, when given, runs at each size after the redraw (a resize puts the screen back at its top).
async function shot(name, prep) {
  if (!SHOTS) return;
  await sleep(400);
  const held = (await screen()) === 'screen-result';
  if (held) await evaluate(`(Object.defineProperty(document, 'hidden', { get: () => true, configurable: true }), document.dispatchEvent(new Event('visibilitychange')), true)`);
  for (const [width, height] of [[390, 844], [320, 568], [360, 640], [430, 932]]) {
    await setViewport(width, height); await sleep(1200); // a resize redraws the screen, and its entrance animation ends first
    if (prep) { await prep(); await sleep(400); }
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(SHOTS, `phone-${name}-${width}x${height}.png`), Buffer.from(data, 'base64'));
  }
  await setViewport(390, 844);
  if (held) await evaluate(`(delete document.hidden, document.dispatchEvent(new Event('visibilitychange')), true)`);
}
// The same at the tablet sizes of the sketch, then back to the phone.
async function shotWide(name) {
  if (!SHOTS) return;
  for (const [width, height] of [[1024, 768], [768, 1024]]) {
    await setViewport(width, height); await sleep(1200);
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(SHOTS, `tablet-${name}-${width}x${height}.png`), Buffer.from(data, 'base64'));
  }
  await setViewport(390, 844); await sleep(600);
}

const repo = join(ROOT, '..');
const imp = (p) => import(pathToFileURL(join(repo, p)).href);
const { startRelay } = await imp('remote/relay/mock.mjs');
const { deriveKeys, seal, unseal } = await imp('remote/protocol/envelope.js');
const { startService } = await imp('packages/service/src/server.ts');
const { connect } = await imp('packages/client/dist/index.js');

// What the fake camera shows: a QR drawn by the project's own encoder, or a blank card for no text. Three frames, which Chrome plays in a loop.
function qrVideo(text) {
  const width = 640, height = 480, luma = Buffer.alloc(width * height, 235);
  if (text) {
    const qr = encodeQr(text), px = Math.floor(400 / (qr.size + 8)), left = Math.floor((width - qr.size * px) / 2), top = Math.floor((height - qr.size * px) / 2);
    for (let y = 0; y < qr.size * px; y++) for (let x = 0; x < qr.size * px; x++) if (qr.modules[Math.floor(y / px)][Math.floor(x / px)]) luma[(top + y) * width + left + x] = 20;
  }
  const chroma = Buffer.alloc((width * height) / 2, 128), frame = Buffer.concat([Buffer.from('FRAME\n'), luma, chroma]);
  return Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420jpeg\n`), frame, frame, frame]);
}

const password = randomBytes(30).toString('base64');
const scratch = await mkdtemp(join(resolve(tmpdir()), 'remote-e2e-'));
const home = join(scratch, 'home');
const CAM = join(scratch, 'camera.y4m');
const clients = [];
let relay, service, ui, agent, S = null, pairId = null;
let quantum, push, second;
// Headless Chrome cannot subscribe to a real push service, and nothing here may reach one: the page's PushManager hands out a subscription whose
// endpoint is the local push service of this test, and the permission prompt is answered.
const phoneSub = subscriber();
const pushStub = (endpoint) => `(() => {
  if (!window.PushManager) return;
  const data = ${JSON.stringify({ endpoint, p256dh: phoneSub.p256dh, auth: phoneSub.auth })};
  const sub = () => localStorage.getItem('__sub') ? { endpoint: data.endpoint, toJSON: () => ({ endpoint: data.endpoint, keys: { p256dh: data.p256dh, auth: data.auth } }), unsubscribe: async () => { localStorage.removeItem('__sub'); return true; } } : null;
  PushManager.prototype.subscribe = async function (o) { localStorage.setItem('__sub', btoa(String.fromCharCode(...new Uint8Array(o.applicationServerKey)))); return sub(); };
  PushManager.prototype.getSubscription = async () => sub();
  Object.defineProperty(Notification, 'permission', { get: () => localStorage.getItem('__perm') || 'default', configurable: true });
  Notification.requestPermission = async () => { localStorage.setItem('__perm', 'granted'); return 'granted'; };
})()`;
const spanish = () => cdp('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(Navigator.prototype,'language',{get:()=>'es-AR'});Object.defineProperty(Navigator.prototype,'languages',{get:()=>['es-AR','es']});" });

const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (id, kind = 'cosmic') => { const api = await connect({ home, app: { id, name: `E2E ${id}`, kind }, tokens: tokens() }); clients.push(api); return api; };

// ---- tampering: the service polls the relay with the global fetch, so the test sits in that path and rewrites one approval's signature
// (it holds S from the pairing link, as an attacker who read the link would). Everything else passes through untouched.
let tamperNext = false;
// `holdApproval`, when set, runs once while the service holds a received approval and before it reads it.
let holdApproval = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const r = await realFetch(url, init);
  if (holdApproval && String(url).includes('op=recv') && String(url).includes('to=vault') && S && String(url).includes(pairId)) {
    const seen = await r.clone().json().catch(() => null), keys = await deriveKeys(S);
    for (const m of seen?.messages ?? []) {
      let msg = null; try { msg = await unseal({ pairId, encKey: keys.encKey }, 'vault', m.body); } catch { continue; }
      if (msg.type === 'approval' || msg.type === 'approval-batch') { const hold = holdApproval; holdApproval = null; await hold(); break; }
    }
  }
  if (!tamperNext || !String(url).includes('op=recv') || !String(url).includes('to=vault') || !S || !String(url).includes(pairId)) return r;
  const json = await r.clone().json().catch(() => null);
  if (!json || !Array.isArray(json.messages) || !json.messages.length) return r;
  const keys = await deriveKeys(S);
  const ctx = { pairId, encKey: keys.encKey };
  let changed = false;
  for (const m of json.messages) {
    let msg = null;
    try { msg = await unseal(ctx, 'vault', m.body); } catch { continue; }
    if (msg.type !== 'approval' || !msg.signature) continue;
    const sig = Buffer.from(unb64u(msg.signature)); sig[sig.length - 1] ^= 1;
    m.body = await seal(ctx, 'vault', { ...msg, signature: b64u(sig) });
    changed = true;
  }
  if (changed) tamperNext = false;
  return new Response(JSON.stringify(json), { status: r.status, headers: { 'content-type': 'application/json' } });
};

const rowsOf = () => evaluate(`[...document.querySelectorAll('[data-testid="request-row"]')].map(e=>({id:e.dataset.id,kind:e.dataset.kind,title:e.querySelector('.t').textContent}))`);
const tab = (name) => evaluate(`document.querySelector('[data-testid="tab-${name}"]').click()`);
const submitRun = (commands = [[process.execPath, '-e', '']]) => agent.runs.submit({ project: 'e2e-project', commands, cwd: scratch, env: {} });
const status = async (id) => (await agent.runs.get(id)).status;
const pendingIs = (n) => waitFor(async () => (await phoneState())?.pending === n, 20000, 200);
// The rows are on the list: a request that opened by itself is gone back from.
async function toRows() { if ((await screen()) === 'screen-focus') { await click('back'); await waitScreen('screen-list', 5000); } }
async function phoneRows(n) {
  if (!(await pendingIs(n))) return null;
  if (!n) return true;
  await sleep(150); await toRows();
  return waitFor(async () => (await count('[data-testid="request-row"]')) === n, 5000, 100);
}
async function openFirstRow() {
  await toRows();
  const r = await rowsOf();
  if (!r.length) return false;
  await evaluate(`document.querySelector('[data-testid="request-row"]').click()`);
  return !!(await waitScreen('screen-focus', 5000));
}
const resultText = () => waitFor(async () => (await screen()) === 'screen-result' && (await textOf('result')), 20000, 150);
async function toList() {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const sc = await screen();
    if (sc === 'screen-list') return true;
    if (sc === 'screen-focus') await click('back');
    else if (sc === 'screen-result') await click('result-done');
    else if (sc === 'screen-paired') await click('paired-done');
    else if (sc === 'screen-settings' || sc === 'screen-history') await tab('requests');
    await sleep(250);
  }
  return false;
}
// Unpair sits in the computer's own sheet, opened from its row in Settings.
async function unpairAt(i = 0) {
  await evaluate(`document.querySelectorAll('[data-testid="computer-options"]')[${i}].click()`);
  await waitFor(() => exists('sheet-device'), 3000, 100);
  await click('unpair');
  await waitFor(() => exists('sheet-unpair'), 3000, 100);
}
// Plays a message from the Vault to the paired phone (as the service seals it), to stand for what only a second phone could cause.
async function toPhone(msg) {
  const keys = await deriveKeys(S);
  const body = await seal({ pairId, encKey: keys.encKey }, 'phone', msg);
  const r = await realFetch(`${relay.url}/api/relay.php?op=send`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Relay-Token': keys.accessToken }, body: JSON.stringify({ pairId, to: 'phone', body }) });
  return r.status;
}
const historyIds = () => evaluate(`new Promise((res, rej) => { const o = indexedDB.open('vault-app', 1); o.onerror = () => rej(o.error); o.onsuccess = () => { const g = o.result.transaction('kv').objectStore('kv').get('history'); g.onsuccess = () => { o.result.close(); res((g.result || []).map((h) => h.id)); }; }; })`);
function learn(link) {
  const frag = new URL(link).hash.slice(3);
  const [id, s] = frag.split('.');
  pairId = id; S = unb64u(s);
  secrets.add(s);
}

async function main() {
  if (!hasBrowser()) { log('No Chrome or Edge found; set CHROME to a browser path.'); res.failed++; res.failures.push('no browser'); return; }
  quantum = await startQuantum();
  push = await startPush();
  relay = await startRelay({ port: 0, quantum: { api: quantum.api, site: quantum.site }, limits: { rateMax: 1000 } });
  const origin = relay.url; // http://localhost:<port>
  quantum.serves(origin);
  process.env.VAULT_REMOTE_ORIGIN = origin;
  service = await startService({ home, idleMs: 60 * 60000, presenceMs: 1e12, remote: { origin, pollMs: 250, pingMs: 3000, computer: 'Desk PC', pushOrigins: [push.origin] } });
  ui = await as('vault-app'); const cli = await as('vault-cli'); agent = await as('e2e-agent', 'agent');
  await ui.create(password);
  await cli.apps.allow('e2e-agent', { masterPassword: password });
  // The project the runs name: without its values a run cannot start.
  const env = newEntry('env'); env.title = 'e2e-project'; env.fields = [{ id: 'E2E_VALUE', name: '', value: 'synthetic', secret: true }]; await ui.entries.save(env, 0);
  await writeFile(CAM, qrVideo(''));
  await launchChrome({ args: ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${CAM}`] });
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: pushStub(`${push.origin}/send/phone`) });

  await runCase('1 pairing by QR', async () => {
    const p = await ui.remote.pairStart();
    ok('pair start gives a link, a 4-4-4 code and a computer name', p.link.startsWith(origin + '/#p=') && /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(p.code) && !!p.computer, p.computer);
    learn(p.link);
    await navigate(origin + '/');
    ok('welcome', !!(await waitScreen('screen-welcome', 10000))); await shot('welcome');
    await click('signin');
    ok('the sign-in goes to the account page and comes back to Pair', !!(await waitScreen('screen-pair', 15000)), await screen()); await shot('pair');
    const sent = quantum.seen.authorize[0];
    ok('the account page got appId vault, clientId vault-browser, S256 and a state', !!sent && sent.appId === 'vault' && sent.clientId === 'vault-browser' && sent.codeChallengeMethod === 'S256' && !!sent.state && !!sent.computerId && !!sent.deviceName);
    ok('the address keeps no code after the way back', (await evaluate('location.href')) === origin + '/', await evaluate('location.pathname'));
    ok('the pair screen has no sample QR or code', !(await evaluate(`!!document.querySelector('#screen-pair .mock') || /[0-9A-Z]{4}-[0-9A-Z]{4}/.test(document.querySelector('#screen-pair').textContent)`)));
    ok('the pair screen has the back arrow, like Code', await exists('pair-back'));
    await click('pair-back');
    ok('back from Pair goes to Settings, which shows the account', !!(await waitScreen('screen-settings', 5000)) && (await evaluate(`document.querySelector('[data-testid="account"]').textContent.includes(${JSON.stringify(quantum.email)})`)));
    await shot('settings-unpaired');
    await click('signout');
    ok('Sign out goes to Welcome', !!(await waitScreen('screen-welcome', 8000)));
    ok('and revoked at Quantum', !!(await waitFor(() => quantum.seen.revoke === 1, 5000, 100)));
    await navigate('about:blank');
    await navigate(origin + '/');
    ok('signed out stays signed out after a restart', !!(await waitScreen('screen-welcome', 8000)));
    // An old local flag is not a session.
    await evaluate(`localStorage.setItem('vault-session', '{"sim":true}')`); await reload();
    ok('the old flag does not sign in', !!(await waitScreen('screen-welcome', 8000)) && (await evaluate(`localStorage.getItem('vault-session')`)) === null);
    // The camera refused: the card says so and the code still works.
    await click('signin'); await waitScreen('screen-pair', 15000);
    await cdp('Browser.setPermission', { origin, permission: { name: 'camera' }, setting: 'denied' }, undefined);
    await click('pair-scan');
    ok('a refused camera says it is unavailable', !!(await waitFor(async () => (await textOf('scan-note')) === 'Camera unavailable', 8000, 150)), await textOf('scan-note'));
    ok('and the code boxes still take a code', await evaluate(`(()=>{const f=[...document.querySelectorAll('.field')];return f.length===3&&f.every((x)=>!x.readOnly&&!x.disabled)})()`));
    await shot('pair-no-camera');
    await click('pair-back'); await waitScreen('screen-settings', 5000); await click('signout'); await waitScreen('screen-welcome', 8000);
    await navigate('about:blank');
    await navigate(p.link);
    ok('a pairing link opened signed out asks to sign in first', !!(await waitScreen('screen-welcome', 10000)));
    await click('signin');
    ok('confirm screen after the sign-in, with the link kept', !!(await waitScreen('screen-confirm', 15000)), await screen()); await shot('confirm');
    ok('the computerId is the same after a sign-out', quantum.seen.authorize.length > 1 && new Set(quantum.seen.authorize.map((p) => p.computerId)).size === 1);
    // A request already waiting reaches the phone with the pairing, in the same relay answer as 'paired'.
    const early = await submitRun();
    await click('confirm');
    ok('phone shows Paired', !!(await waitScreen('screen-paired', 20000))); await shot('paired');
    const w = await waitFor(async () => { const r = await ui.remote.pairWait(p.id); return r.state === 'paired' ? r : null; }, 15000, 300);
    ok('the computer says paired', !!w);
    const phones = await ui.remote.phones();
    ok('one phone listed', phones.length === 1 && typeof phones[0].name === 'string', JSON.stringify(phones.map((x) => Object.keys(x))));
    ok('the paired screen offers notifications, and asked for nothing by itself', (await evaluate(`document.querySelector('[data-testid="notify"]').dataset.state`)) === 'off' && (await evaluate(`document.querySelector('[data-testid="notify-toggle"]').getAttribute('aria-checked')`)) === 'false' && (await evaluate('Notification.permission')) === 'default');
    ok('no sheet opens by itself after a pairing', !(await evaluate(`!!document.querySelector('#layer .sheet')`)));
    await click('notify-toggle');
    ok('the switch turns notifications on where it is', !!(await waitFor(async () => (await evaluate(`document.querySelector('[data-testid="notify-toggle"]')?.getAttribute('aria-checked')`)) === 'true' && service.remote.phonesList.some((ph) => ph.push), 10000, 150)) && (await screen()) === 'screen-paired');
    await click('notify-toggle');
    ok('and off again', !!(await waitFor(() => service.remote.phonesList.every((ph) => !ph.push), 10000, 150)));
    await click('paired-done');
    ok('list', !!(await waitScreen('screen-list', 8000)));
    ok('the list shows the request that waited', (await count('[data-testid="request-row"]')) === 1);
    await reload();
    ok('when the app opens again, the one request is open by itself', !!(await waitScreen('screen-focus', 10000)) && !(await evaluate(`!!document.querySelector('#layer .sheet')`)), await screen());
    await toRows();
    if (SHOTS) { await tab('history'); ok('history tab', !!(await waitScreen('screen-history', 5000))); await sleep(400); await shot('history-empty'); await tab('requests'); await waitScreen('screen-list', 5000); }
    ok('the request that waited during pairing is on the phone', !!(await phoneRows(1)), JSON.stringify(await rowsOf())); await shot('list-one');
    await ui.runs.reject(early.id);
    ok('and goes when the computer answers it', !!(await phoneRows(0))); await shot('list-none');
  });
  if (!(await ui.remote.phones()).length) { log('\npairing failed: remaining cases skipped'); res.failed++; res.failures.push('cases skipped'); return; }

  await runCase('2 a run request approved from the phone', async () => {
    const r = await submitRun();
    ok('the card reaches the phone', !!(await phoneRows(1)));
    ok('it is a run card', (await rowsOf())[0].kind === 'run', JSON.stringify(await rowsOf()));
    ok('opens', await openFirstRow());
    // The card shows the command whole, as the person would type it: quotes only around an argument with a space or an empty one, backslashes as they are.
    const shown = await evaluate(`[...document.querySelectorAll('[data-testid="commands"] .cmd')].map((e) => e.textContent)`);
    const typed = [process.execPath, '-e', ''].map((a) => (/[\s"]/.test(a) || !a ? `"${a.replace(/"/g, '\\"')}"` : a)).join(' ');
    ok('the card shows the whole command as typed', JSON.stringify(shown) === JSON.stringify([typed]), JSON.stringify(shown));
    await shot('card-run');
    ok('there is no Details toggle', !(await exists('details-open')));
    ok('the card shows the folder, and names no computer while there is one', await evaluate(`(()=>{const l=[...document.querySelectorAll('.ibf .fact .l')].map((e)=>e.textContent);return l.join()==='Folder'})()`));
    ok('Approve is enabled at once on a request that fits', !(await evaluate(`document.querySelector('[data-testid="approve"]').disabled`)));
    if (SHOTS) {
      // The answer is held on its way to the Vault so the phone can be shot while it approves (the three sizes take a few seconds).
      holdApproval = async () => { await sleep(7000); };
    }
    await click('approve');
    if (SHOTS) {
      ok('the phone says it is sending', !!(await waitFor(() => evaluate(`/Sending/.test(document.querySelector('[data-testid="approve"]').textContent)`), 8000, 100)));
      ok('Approve shows a spinner and Sending, Reject is disabled', await evaluate(`(()=>{const a=document.querySelector('[data-testid="approve"]'),d=document.querySelector('[data-testid="deny"]');return a.disabled&&d.disabled&&/Sending/.test(a.textContent)&&!!a.querySelector('.spin')&&a.querySelector('.spin').offsetWidth===16})()`));
      ok('Sending is said once, on the button, not again as a line', await evaluate(`document.querySelector('[data-testid="request-note"]').hidden`));
      await shot('approving');
    }
    ok('phone shows Approved', (await resultText()) === 'Approved', await textOf('result')); await shot('result-approved');
    const finished = await waitFor(async () => ['done', 'failed', 'rejected', 'stopped', 'expired'].includes(await status(r.id)), 15000, 250);
    ok('the run ran to the end on the computer', !!finished && (await status(r.id)) === 'done', await status(r.id));
    await click('result-done');
  });

  await runCase('3 a run request rejected from the phone', async () => {
    const r = await submitRun();
    ok('the card reaches the phone', !!(await phoneRows(1)));
    ok('opens', await openFirstRow());
    await click('deny');
    ok('phone shows Rejected', (await resultText()) === 'Rejected', await textOf('result')); await shot('result-rejected');
    ok('the run is rejected on the computer', !!(await waitFor(async () => (await status(r.id)) === 'rejected', 15000, 250)), await status(r.id));
    await click('result-done');
  });

  await runCase('4 a tampered signature is rejected and the request stays', async () => {
    // The approval before this one left the phone confirmed, and a standing answer signs nothing: it asks every time while a signature is tampered with.
    await ui.settings.set({ ...await ui.settings.get(), phoneMinutes: 0 });
    await sleep(4000);
    const r = await submitRun();
    ok('the card reaches the phone', !!(await phoneRows(1)));
    ok('opens', await openFirstRow());
    tamperNext = true;
    await click('approve');
    const t = await resultText();
    ok('phone shows Failed', t === 'Failed', t);
    ok('reason is the signature check', /signature/i.test((await textOf('result-reason')) || ''), await textOf('result-reason')); await shot('error-signature');
    ok('the run is still pending on the computer', (await status(r.id)) === 'pending');
    await click('result-done');
    await ui.runs.reject(r.id);
    ok('cleaned up on the computer', (await status(r.id)) === 'rejected');
    await ui.settings.set({ ...await ui.settings.get(), phoneMinutes: 'computer' }, { masterPassword: password });
    await toList();
  });

  await runCase('5 answered on the computer shows Answered elsewhere on the phone', async () => {
    await waitFor(async () => (await count('[data-testid="request-row"]')) === 0, 15000, 250);
    const r = await submitRun();
    ok('the card reaches the phone', !!(await phoneRows(1)));
    ok('opens', await openFirstRow());
    await ui.runs.reject(r.id);
    const t = await resultText();
    ok('phone shows that it was answered on the computer', /^Answered on .+/.test(t || ''), t);
    ok('and says where to see the result', /Open Vault on the device to see the result/.test((await evaluate(`document.querySelector('[data-testid="screen-result"]').textContent`)) || ''));
    await shot('result-already-answered');
    await click('result-done');
    ok('the card is gone', !!(await phoneRows(0)));
  });

  await runCase('5b a decision on the computer reaches the phone while it approves another', async () => {
    await toList(); await waitFor(async () => (await count('[data-testid="request-row"]')) === 0, 15000, 250);
    const a = await submitRun(), b = await submitRun();
    ok('both cards reach the phone', !!(await phoneRows(2)));
    ok('opens the first', await openFirstRow());
    holdApproval = async () => { await ui.runs.reject(b.id); await sleep(1500); };
    await click('approve');
    ok('phone shows Approved', (await resultText()) === 'Approved', await textOf('result'));
    await click('result-done');
    ok('the other card went, answered on the computer', !!(await phoneRows(0)), JSON.stringify(await rowsOf()));
    await waitFor(async () => (await status(a.id)) === 'done', 15000, 250);
  });

  await runCase('5c a denial is shown only once the Vault confirms it', async () => {
    await toList();
    const r = await submitRun();
    ok('the card reaches the phone', !!(await phoneRows(1)));
    ok('opens', await openFirstRow());
    await ui.lock();
    await click('deny');
    ok('while the rejection travels, Reject shows the spinner and Approve does not say Sending', !!(await waitFor(() => evaluate(`(()=>{const a=document.querySelector('[data-testid="approve"]'),d=document.querySelector('[data-testid="deny"]');return !!a&&!!d&&a.disabled&&d.disabled&&/Sending/.test(d.textContent)&&!!d.querySelector('.spin')&&!/Sending/.test(a.textContent)})()`), 8000, 100)));
    await sleep(3000);
    ok('the locked Vault did not answer: no Rejected shown', (await screen()) === 'screen-focus', await screen());
    ok('the phone says Vault did not answer', !!(await waitFor(async () => /Vault did not answer/.test((await textOf('request-note')) || ''), 30000, 500)), await textOf('request-note')); await shot('error-timeout');
    await cli.unlock(password); await sleep(3000); // a few polls, so the late denial has reached the Vault
    // The late denial is not applied; the card stays on, or comes back to, the phone while the computer still holds the request.
    ok('the late denial was not applied', (await status(r.id)) === 'pending', await status(r.id));
    ok('the card is on the phone while the computer holds it', !!(await waitFor(async () => (await toRows(), (await rowsOf()).some((row) => row.id === r.id)), 20000, 250)), JSON.stringify(await rowsOf()));
    await ui.runs.reject(r.id);
    ok('cleaned up on the computer', (await status(r.id)) === 'rejected');
    await toList();
    ok('the card leaves the phone once the computer has ended it', !!(await phoneRows(0)), JSON.stringify(await rowsOf()));
    await toList();
  });

  await runCase('5e another phone\'s answer only changes the text shown', async () => {
    await toList(); await waitFor(async () => (await count('[data-testid="request-row"]')) === 0, 15000, 250);
    const a = await submitRun(), b = await submitRun();
    ok('both cards reach the phone', !!(await phoneRows(2)));
    for (const [r, ended, title] of [[a, 'approved', 'Approved on another device'], [b, 'rejected', 'Rejected on another device']]) {
      await toList();
      await evaluate(`document.querySelector('[data-testid="request-row"][data-id="${r.id}"]').click()`);
      ok('opens', !!(await waitScreen('screen-focus', 5000)));
      // What the Vault sends the other phones once one phone answered: status "rejected", reason "replay", and how it ended, for display only.
      ok(`another phone's ${ended} answer reaches this phone`, (await toPhone({ type: 'result', id: r.id, status: 'rejected', reason: 'replay', ended })) === 200);
      const t = await resultText();
      ok(`the phone says "${title}"`, t === title, t);
      ok('never as its own answer', (await evaluate(`document.querySelector('[data-testid="screen-result"]').dataset.result`)) === 'answered');
      if (ended === 'approved') await shot('result-approved-elsewhere');
      await click('result-done');
    }
    ok('both cards are gone', !!(await phoneRows(0)));
    const ids = await historyIds();
    ok('neither is written to History', !ids.includes(a.id) && !ids.includes(b.id), JSON.stringify(ids));
    ok('nothing was applied: both still wait on the computer', (await status(a.id)) === 'pending' && (await status(b.id)) === 'pending');
    await ui.runs.reject(a.id); await ui.runs.reject(b.id);
  });

  // Runs without E2E_SHOTS too: it holds the checks of Approve waiting until every command was read.
  await runCase('5d screens with many, long and settings', async () => {
    await toList();
    const long = [[process.execPath, '-e', 'x'.repeat(300)], ['npm', 'run', 'build', '--workspace', 'packages/a-very-long-workspace-name-that-goes-on'], ['git', 'status']];
    const many = [];
    // Runs while the phone is still paired (case 6 unpairs it). An app may hold three requests at once, so six cards come from three agents.
    const others = [];
    for (const id of ['e2e-agent-b', 'e2e-agent-c']) { const api = await as(id, 'agent'); await cli.apps.allow(id, { masterPassword: password }); others.push(api); }
    many.push(await submitRun(long));
    for (const api of others) for (let i = 0; i < 2; i++) many.push(await api.runs.submit({ project: 'e2e-project', commands: [[process.execPath, '-e', '']], cwd: scratch, env: {} }));
    many.push(await submitRun());
    const six = !!(await phoneRows(6));
    const seen = await Promise.all((await rowsOf()).map(async (row) => ({ ...row, status: await status(row.id).catch(() => 'other app'), ours: many.some((r) => r.id === row.id) })));
    ok('six cards reach the phone', six, JSON.stringify(seen)); await shot('list-many');
    const thirds = await evaluate(`[...document.querySelectorAll('[data-testid="request-row"][data-kind="run"] .s')].map((e)=>e.textContent)`);
    ok('the command line of a row has no program folder', thirds.length > 0 && thirds.every((t) => !/^["']/.test(t) && !/[A-Za-z]:\\/.test(t) && /^node(\.exe)? -e/.test(t)), JSON.stringify(thirds));
    await evaluate(`document.querySelector('[data-testid="request-row"][data-id="${many[0].id}"]').click()`);
    ok('opens the long one', !!(await waitScreen('screen-focus', 5000)));
    await setViewport(320, 568); await sleep(1500);
    const dis = () => evaluate(`document.querySelector('[data-testid="approve"]').disabled`);
    const toEnd = () => evaluate(`(()=>{const f=document.querySelector('[data-testid="request-scroll"]');f.scrollTop=f.scrollHeight;return true})()`);
    ok('Approve starts disabled at 320x568 on the long request', (await dis()) === true);
    ok('the hint says to scroll to read it all', !!(await visible('scroll-hint')) && (await textOf('scroll-hint')) === 'Scroll to read all');
    ok('Reject is not disabled by it', (await evaluate(`document.querySelector('[data-testid="deny"]').disabled`)) === false);
    // The wait is in the code too, not only on the button: a tap with the button's disabled state taken off does nothing.
    await evaluate(`(()=>{const a=document.querySelector('[data-testid="approve"]');a.disabled=false;a.click();return true})()`); await sleep(1500);
    ok('a tap on Approve before the end was read does nothing', (await screen()) === 'screen-focus' && !(await evaluate(`/Sending/.test(document.querySelector('[data-testid="approve"]').textContent)`)) && (await status(many[0].id)) === 'pending');
    await evaluate(`window.dispatchEvent(new Event('resize'))`); await sleep(200);
    ok('and Approve is disabled again at the next check', (await dis()) === true);
    // A request that arrives while this one is open redraws the screen: the place scrolled to is kept and Approve still waits.
    const mid = await evaluate(`(()=>{const f=document.querySelector('[data-testid="request-scroll"]');f.scrollTop=Math.round((f.scrollHeight-f.clientHeight)/3);return f.scrollTop})()`);
    await sleep(300);
    many.push(await submitRun());
    ok('a seventh card arrives while the long one is open', !!(await waitFor(async () => /of 7$/.test((await textOf('focus-count')) || ''), 20000, 200)), await textOf('focus-count'));
    ok('the redraw keeps the place and Approve still waits', mid > 0 && (await evaluate(`Math.abs(document.querySelector('[data-testid="request-scroll"]').scrollTop-${mid})<=1`)) && (await dis()) === true, String(mid));
    // A turn of the phone before the end was read reflows the card: the place in pixels no longer follows what was read, so reading starts again at the top.
    const third = `(()=>{const f=document.querySelector('[data-testid="request-scroll"]');f.scrollTop=Math.round((f.scrollHeight-f.clientHeight)/3);return f.scrollTop})()`;
    const atTop = () => evaluate(`document.querySelector('[data-testid="request-scroll"]').scrollTop`);
    await setViewport(400, 568); await sleep(1500); // across the 389 px breakpoint: the screen is redrawn
    ok('after a redraw at another width the card is back at its top and Approve still waits', (await atTop()) === 0 && (await dis()) === true, String(await atTop()));
    ok('scrolled a third down again', (await evaluate(third)) > 0);
    await sleep(300);
    await setViewport(430, 568); await sleep(1500); // no breakpoint: the card only reflows
    ok('after a reflow alone the card is back at its top and Approve still waits', (await atTop()) === 0 && (await dis()) === true, String(await atTop()));
    await setViewport(320, 568); await sleep(1500);
    ok('the commands have no inner scroll or cap', await evaluate(`(()=>{const c=document.querySelector('[data-testid="commands"]');const s=getComputedStyle(c);return c.scrollHeight<=c.clientHeight+1&&s.maxHeight==='none'&&s.overflowY==='visible'})()`));
    ok('each command is numbered when there are several', (await evaluate(`[...document.querySelectorAll('[data-testid="commands"] i')].map((e)=>e.textContent).join('|')`)) === '1|2|3');
    await shot('card-run-long');
    await setViewport(320, 568); await sleep(1500);
    await toEnd(); await sleep(400);
    ok('Approve is enabled once the area is scrolled to its end', (await dis()) === false);
    ok('and the hint is gone', !(await visible('scroll-hint')));
    const texts = await evaluate(`[...document.querySelectorAll('[data-testid="commands"] .cmd')].map((e)=>({t:e.textContent,v:e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'}))`);
    ok('all three command texts are in the DOM and visible', texts.length === 3 && texts.every((x) => x.v) && texts[0].t.includes('x'.repeat(300)) && texts[1].t.includes('a-very-long-workspace-name-that-goes-on') && texts[2].t.includes('git status'), JSON.stringify(texts.map((x) => x.t.length)));
    ok('the last command and the facts are in view at the end', await evaluate(`(()=>{const f=document.querySelector('[data-testid="request-scroll"]').getBoundingClientRect(),c=[...document.querySelectorAll('.cmd')].pop().getBoundingClientRect(),i=document.querySelector('.ibf').getBoundingClientRect();return c.bottom<=f.bottom+1&&c.top>=f.top&&i.bottom<=f.bottom+1})()`));
    await shot('card-run-long-end', toEnd);
    // Once read, Approve stays enabled: scrolled back up, the phone turned, and after another request was in focus.
    await setViewport(320, 568); await sleep(1500);
    await evaluate(`document.querySelector('[data-testid="request-scroll"]').scrollTop=0`); await sleep(300);
    ok('scrolling back up does not hold Approve again', (await dis()) === false);
    await setViewport(568, 320); await sleep(1500);
    ok('a turn of the phone does not hold it again', (await dis()) === false);
    await setViewport(390, 844); await sleep(1500);
    await click('back'); await waitScreen('screen-list', 5000);
    await evaluate(`document.querySelector('[data-testid="request-row"][data-id="${many[1].id}"]').click()`); await waitScreen('screen-focus', 5000); await sleep(400);
    ok('a request that fits is enabled at once', (await count('[data-testid="commands"] .cmd')) === 1 && (await dis()) === false);
    await click('back'); await waitScreen('screen-list', 5000);
    await evaluate(`document.querySelector('[data-testid="request-row"][data-id="${many[0].id}"]').click()`); await waitScreen('screen-focus', 5000); await sleep(400);
    await setViewport(320, 568); await sleep(1500);
    ok('back on the long one at 320x568, it is still enabled', (await count('[data-testid="commands"] .cmd')) === 3 && (await dis()) === false);
    await setViewport(390, 844); await sleep(600);
    await toList();
    for (const r of many) await ui.runs.reject(r.id);
    await phoneRows(0);
    // History: seeded with varied entries only if it is kept as plain data the page can write (it is: IndexedDB, no encryption), then the page is reloaded to read them.
    const day = 86400000, t0 = Date.now();
    const cmdOf = (c) => c;
    const seed = [
      { id: 'seed-1', kind: 'run', title: 'Run command', sub: 'claude-code · vault', cmd: cmdOf('"' + process.execPath + '" build.js --prod'), outcome: 'approved', at: t0 - 2 * 3600000 },
      { id: 'seed-2', kind: 'run', title: 'Run 2 commands', sub: 'codex · web-shop', cmd: cmdOf('npm run test --workspace packages/shop'), outcome: 'failed', at: t0 - 3 * 3600000 },
      { id: 'seed-3', kind: 'run', title: 'Run command', sub: 'claude-code · docs-site', cmd: cmdOf('git push origin main'), outcome: 'rejected', at: t0 - day - 3600000 },
      { id: 'seed-4', kind: 'run', title: 'Run command', sub: 'e2e-agent-b · long-project-name-here', cmd: cmdOf('C:\\tools\\bin\\python.exe -m pytest tests'), outcome: 'expired', at: t0 - day - 5 * 3600000 },
      { id: 'seed-5', kind: 'ssh', title: 'SSH connection', sub: 'Asked 09:12', outcome: 'approved', at: t0 - 2 * day - 3600000 },
      { id: 'seed-6', kind: 'run', title: 'Run command', sub: 'codex · web-shop', cmd: cmdOf('docker compose up -d'), outcome: 'denied', at: t0 - 2 * day - 7200000 },
    ];
    await evaluate(`new Promise((res, rej) => { const o = indexedDB.open('vault-app', 1); o.onerror = () => rej(o.error); o.onsuccess = () => { const db = o.result, tx = db.transaction('kv', 'readwrite'), st = tx.objectStore('kv'), g = st.get('history'); g.onsuccess = () => { st.put([...(g.result || []), ...${JSON.stringify(seed)}], 'history'); }; tx.oncomplete = () => { db.close(); res(true); }; tx.onerror = () => rej(tx.error); }; })`);
    await reload();
    ok('the list is back after the reload', !!(await waitScreen('screen-list', 10000)));
    await tab('history'); ok('history tab', !!(await waitScreen('screen-history', 5000))); await sleep(500);
    ok('the filters are All, Approved, Rejected, Failed, Expired', (await evaluate(`[...document.querySelectorAll('.fchip')].map((e)=>e.textContent).join()`)) === 'All,Approved,Rejected,Failed,Expired');
    await setViewport(320, 568); await sleep(1500);
    ok('the chips row fades at the right edge at 320x568', await evaluate(`(()=>{const c=document.querySelector('.chips');return c.scrollWidth>c.clientWidth&&c.classList.contains('fade')})()`));
    ok('under 360 px the subtitle is the agent only', await evaluate(`[...document.querySelectorAll('[data-testid="history-row"] .s')].every((e)=>e.textContent.split(' · ').length<=2)`));
    ok('history command lines have no program folder', await evaluate(`[...document.querySelectorAll('[data-testid="history-row"] .s')].map((e)=>e.textContent.split(' · ')[1]||'').every((t)=>!/[\\\\/]/.test(t.split(' ')[0])&&!/^["']/.test(t))`));
    await click('filter-failed');
    ok('the Failed filter keeps only Failed rows, in the warn colour', await evaluate(`(()=>{const r=[...document.querySelectorAll('[data-testid="history-row"]')];const w=getComputedStyle(document.body).getPropertyValue('--warn').trim();return r.length>0&&r.every((e)=>e.dataset.outcome==='failed')&&getComputedStyle(r[0].querySelector('.mk')).backgroundColor==='rgb(224, 176, 74)'})()`));
    await click('filter-all'); await sleep(300);
    await shot('history');
    await tab('settings'); await sleep(500);
    await setViewport(320, 568); await sleep(1500);
    await click('computer-options'); await waitFor(() => exists('sheet-device'), 3000, 100); await sleep(400);
    ok('the Unpair button is 44 px high', (await evaluate(`Math.round(document.querySelector('[data-testid="unpair"]').getBoundingClientRect().height)`)) >= 44);
    await shot('device-sheet');
    await click('sheet-close'); await waitFor(async () => !(await exists('sheet-device')), 3000, 100);
    ok('the last row of Settings clears the tab bar', await evaluate(`(()=>{const f=document.querySelector('[data-testid="version"]');f.parentElement.scrollTop=f.parentElement.scrollHeight;return f.getBoundingClientRect().bottom<=document.querySelector('.dock').getBoundingClientRect().top})()`));
    await shot('settings');
    await toList();
  });

  await runCase('5f resolve all, view all, and one passkey over the ticked ones', async () => {
    await toList();
    for (const row of await rowsOf()) await ui.prompts.dismiss(row.id).catch(() => undefined);
    ok('the list is empty', !!(await phoneRows(0)));
    const prompts = () => service.prompts;
    const items = () => evaluate(`[...document.querySelectorAll('[data-testid="review-item"]')].map((e)=>e.dataset.id)`);
    const openAll = async () => { await click('resolve-all'); await waitScreen('screen-focus', 5000); await sleep(700); await click('view-all'); return !!(await waitScreen('screen-review', 5000)); };
    const run = await submitRun();
    ok('a run alone has no button under the list', !!(await phoneRows(1)) && !(await exists('resolve-all')));
    const made = [await agent.signing.create('E2E Alpha'), await agent.signing.create('E2E Beta'), await agent.signing.create('E2E Gamma')];
    ok('four cards reach the phone', !!(await phoneRows(4)));
    ok('one gold button, Resolve all', !!(await waitFor(async () => (await textOf('resolve-all') || '').trim() === 'Resolve all', 8000, 150)) && !(await exists('approve-all')) && !(await exists('reject-all')));
    for (const [width, height] of [[320, 568], [390, 844]]) {
      await setViewport(width, height); await sleep(1200);
      ok(`at ${width} the button does not wrap or cut its words`, await evaluate(`(()=>{const b=document.querySelector('[data-testid="resolve-all"]');return b.scrollWidth<=b.clientWidth+1&&b.getBoundingClientRect().right<=innerWidth})()`));
    }
    await shot('list-resolve-all');
    const { identifier } = await cdp('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(Navigator.prototype,'language',{get:()=>'es-AR'});Object.defineProperty(Navigator.prototype,'languages',{get:()=>['es-AR','es']})" });
    await reload();
    ok('Resolver todo', !!(await waitScreen('screen-list', 10000)) && !!(await waitFor(async () => (await textOf('resolve-all') || '').trim() === 'Resolver todo', 8000, 150)));
    await shot('es-list-resolve-all');
    ok('Ver todos opens the four', await openAll() && (await items()).length === 4 && (await textOf('review-title')) === '4 pedidos' && (await textOf('review-reject')).trim() === 'Rechazar todo', await textOf('screen-review'));
    await shot('es-review');
    await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    await reload(); ok('English again', !!(await waitScreen('screen-list', 10000)) && !!(await waitFor(async () => (await exists('resolve-all')), 8000, 150)));
    // One by one: the count in the middle, and no card says the time.
    await click('resolve-all'); await waitScreen('screen-focus', 5000);
    ok('one by one says where it is and offers all', (await textOf('focus-count')) === '1 of 4' && (await textOf('view-all')) === 'View all', await textOf('focus-count'));
    await shot('one-of-four');
    await sleep(700); await click('view-all');
    ok('View all shows every one, whole, the run with its command', !!(await waitScreen('screen-review', 5000)) && (await items()).length === 4 && (await count('[data-testid="review-item"] .cm code')) === 1);
    const late = await agent.signing.create('E2E Late');
    await sleep(2500);
    ok('a request that arrives later stays out of the list', (await items()).length === 4);
    // The run is left out: it stays waiting.
    await evaluate(`document.querySelector('[data-testid="review-item"][data-id="${run.id}"]').click()`);
    ok('an unticked row dims and is not counted', (await evaluate(`document.querySelector('[data-testid="review-item"][data-id="${run.id}"]').getAttribute('aria-checked')`)) === 'false');
    // Short enough for the four to need scrolling: at 568 they fit, and a list that fits is not held.
    await setViewport(320, 480); await sleep(1500);
    const off = () => evaluate(`document.querySelector('[data-testid="review-approve"]').disabled`);
    ok('Approve waits until the list was read to its end', (await off()) === true && !!(await visible('scroll-hint')) && (await textOf('review-approve')) === 'Read to the end', await textOf('review-approve'));
    await evaluate(`(()=>{const a=document.querySelector('[data-testid="review-approve"]');a.disabled=false;a.click();return true})()`); await sleep(1000);
    ok('a tap before the end does nothing', (await screen()) === 'screen-review' && made.every((m) => prompts().asked.get(m.id)?.state !== 'done'));
    await evaluate(`(()=>{const f=document.querySelector('[data-testid="request-scroll"]');f.scrollTop=f.scrollHeight;return true})()`); await sleep(500);
    ok('at its end Approve is enabled', (await off()) === false);
    await setViewport(390, 844); await sleep(800);
    ok('Approve 3 on the list', (await textOf('review-approve')).trim() === 'Approve 3', await textOf('review-approve'));
    if (SHOTS) holdApproval = async () => { await sleep(7000); };
    await evaluate(`(()=>{const f=document.querySelector('[data-testid="request-scroll"]');f.scrollTop=f.scrollHeight;return true})()`); await sleep(400);
    await click('review-approve');
    if (SHOTS) {
      ok('the button shows a spinner and Sending, and both are disabled', !!(await waitFor(() => evaluate(`(()=>{const a=document.querySelector('[data-testid="review-approve"]'),d=document.querySelector('[data-testid="review-reject"]');return !!a&&a.disabled&&d.disabled&&/Sending/.test(a.textContent)})()`), 8000, 100)));
      await shot('approving-all');
    }
    ok('the three signing keys are approved on the computer', !!(await waitFor(async () => made.every((m) => prompts().asked.get(m.id)?.state === 'done'), 25000, 200)), made.map((m) => prompts().asked.get(m.id)?.state).join());
    ok('the unticked run and the late key are left on the phone', !!(await waitScreen('screen-list', 10000)) && !!(await phoneRows(2)), JSON.stringify(await rowsOf()));
    ok('the run was not approved', (await status(run.id)) === 'pending' && prompts().asked.get(late.id)?.state !== 'done');
    ok('no failure is said', !(await exists('all-note')));
    // Reject all needs no passkey and turns down every one listed, ticked or not.
    ok('the two are listed', await openAll() && (await items()).length === 2);
    await evaluate(`document.querySelector('[data-testid="review-item"]').click()`);
    await sleep(700);
    await click('review-reject');
    ok('both are turned down on the computer', !!(await waitFor(async () => prompts().asked.get(late.id)?.state === 'cancelled' && (await status(run.id)) === 'rejected', 25000, 200)), `${prompts().asked.get(late.id)?.state} ${await status(run.id)}`);
    ok('the list is empty again', !!(await waitScreen('screen-list', 10000)) && !!(await phoneRows(0)));
  });

  await runCase('5g a request on the screen is still there after the app starts again', async () => {
    await toList();
    // The phone's storage is slow: each opening of it takes half a second more, until the page is loaded again.
    await evaluate(`(() => { const open = IDBFactory.prototype.open; IDBFactory.prototype.open = function (...given) { const real = open.apply(this, given), out = { get result() { return real.result; }, get error() { return real.error; } };
      real.onupgradeneeded = () => out.onupgradeneeded?.(); real.onerror = () => out.onerror?.(); real.onsuccess = () => setTimeout(() => out.onsuccess?.(), 500); return out; }; return true; })()`);
    const run = await submitRun();
    ok('the request is on the phone', !!(await waitFor(async () => (await phoneState())?.pending === 1, 20000, 20)));
    await reload();
    ok('and it is there after a reload, open by itself', !!(await waitScreen('screen-focus', 10000)) && !!(await phoneRows(1)) && (await rowsOf())[0].id === run.id);
    await ui.runs.reject(run.id); ok('the list is empty again', !!(await phoneRows(0)));
  });

  await runCase('6 pairing by code (SPAKE2)', async () => {
    // unpair the phone first, from its own settings
    await toList(); await tab('settings');
    await unpairAt(); await shot('unpair-sheet'); await click('unpair-confirm');
    ok('phone is unpaired', !!(await waitScreen('screen-pair', 10000)));
    const p = await ui.remote.pairStart();
    ok('there is no Pair button to press', !(await exists('code-pair')));
    await setCode(p.code.replace(/-/g, ''));
    ok('confirm screen after the code exchange', !!(await waitScreen('screen-confirm', 40000)));
    await click('confirm');
    ok('phone shows Paired', !!(await waitScreen('screen-paired', 25000)));
    const w = await waitFor(async () => { const r = await ui.remote.pairWait(p.id); return r.state === 'paired' ? r : null; }, 15000, 300);
    ok('the computer says paired', !!w);
    await click('paired-done');
    ok('list shown', !!(await waitScreen('screen-list', 8000)));
    const phones = await ui.remote.phones();
    ok('the old phone record was replaced or kept apart: at least one phone', phones.length >= 1, String(phones.length));
    // a request still travels after a code pairing
    const r = await submitRun();
    ok('a card reaches the phone after code pairing', !!(await phoneRows(1)));
    ok('opens', await openFirstRow());
    await click('deny');
    ok('Rejected', (await resultText()) === 'Rejected');
    await waitFor(async () => (await status(r.id)) === 'rejected', 15000, 250);
    await click('result-done');
  });

  await runCase('7 a wrong code does not pair', async () => {
    await toList(); await tab('settings');
    await unpairAt(); await click('unpair-confirm');
    await waitScreen('screen-pair', 10000);
    // The computer learns of an unpair from the phone on its next poll of the relay, so the count is read once it has.
    ok('the computer forgets the phone that unpaired itself', !!(await waitFor(async () => (await ui.remote.phones()).length === 0, 20000, 300)));
    const before = (await ui.remote.phones()).length;
    const p = await ui.remote.pairStart();
    const [a, b, c] = p.code.split('-');
    const bad = a + b + c.slice(0, 3) + (c[3] === '0' ? '1' : '0');
    // What the phone asks of the relay is counted, to see that a failed code is not sent again by itself.
    await evaluate(`(()=>{const real=window.fetch;window.__calls=0;window.fetch=(u,o)=>{if(String(u).includes('relay.php'))window.__calls++;return real(u,o)};return true})()`);
    await setCode(bad);
    ok('the phone stays on the pair screen with the not-valid note', !!(await waitFor(async () => (await screen()) === 'screen-pair' && /not valid/.test((await textOf('code-note')) || ''), 60000, 500)));
    ok('the three boxes are marked in error', await evaluate(`!!document.querySelector('.fields.bad') && document.querySelectorAll('.fields.bad .field').length === 3 && [...document.querySelectorAll('.fields.bad .field')].every((e) => getComputedStyle(e).borderTopColor === 'rgb(240, 150, 139)')`));
    ok('the first box has the focus, its text selected', await evaluate(`(()=>{const f=document.querySelector('[data-testid="code-1"]');return document.activeElement===f&&f.selectionStart===0&&f.selectionEnd===4})()`));
    await shot('error-code-invalid');
    const calls = () => evaluate('window.__calls');
    const sent = await calls();
    await evaluate(`document.querySelector('[data-testid="code-3"]').dispatchEvent(new Event('input',{bubbles:true}))`); await sleep(2000);
    ok('the same code is not sent again', sent > 0 && (await calls()) === sent, `${sent} ${await calls()}`);
    await evaluate(`(()=>{const f=document.querySelector('[data-testid="code-3"]');f.value=f.value.slice(0,3)+(f.value[3]==='2'?'3':'2');f.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
    ok('a changed character sends it again', !!(await waitFor(async () => (await calls()) > sent, 15000, 100)));
    await waitFor(async () => /not valid/.test((await textOf('code-note')) || ''), 60000, 500);
    const w = await waitFor(async () => { const r = await ui.remote.pairWait(p.id); return r.state !== 'pending' ? r : null; }, 30000, 300);
    ok('the computer burned the code', !!w && w.state === 'failed', w && w.state);
    ok('no phone was added', (await ui.remote.phones()).length === before);
  });

  await runCase('7b the phone in Spanish, and the shared look', async () => {
    // Theme colour: the page, the meta tag and the manifest say one value; the icon files are the sizes the manifest declares.
    await navigate(origin + '/'); await waitScreen('screen-pair', 10000);
    const bodyBg = await evaluate(`getComputedStyle(document.body).backgroundColor`);
    const meta = await evaluate(`document.querySelector('meta[name="theme-color"]').content`);
    const man = JSON.parse(await readFile(join(repo, 'remote/web/manifest.webmanifest'), 'utf8'));
    const hex = (c) => '#' + c.match(/\d+/g).slice(0, 3).map((n) => Number(n).toString(16).padStart(2, '0')).join('');
    ok('theme-color, manifest theme_color and background_color are the page background', meta === hex(bodyBg) && man.theme_color === meta && man.background_color === meta, `${meta} ${man.theme_color} ${man.background_color} ${bodyBg}`);
    const png = async (file) => { const b = await readFile(join(repo, 'remote/web', file)); return b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null; };
    for (const i of man.icons) { const [w, h] = i.sizes.split('x').map(Number); const got = await png(i.src); ok(`${i.src} is a ${i.sizes} PNG`, !!got && got[0] === w && got[1] === h, JSON.stringify(got)); }
    const apple = await png('apple-touch-icon.png');
    ok('apple-touch-icon.png is 180x180', !!apple && apple[0] === 180 && apple[1] === 180);
    ok('the page links the apple icon at 180x180', await evaluate(`document.querySelector('link[rel="apple-touch-icon"]').sizes.value === '180x180'`));

    // Spanish: the browser language (es-AR) picks the Spanish words; no word of the English dictionary is left on the screens.
    const EN_WORDS = /\b(Approve|Reject|Settings|Requests|History|Pair|Unpair|Cancel|Scan|Install|Confirm|Device|Asked|Done|Sign in|Retry|Today|Yesterday|pending|left|Paired|Security|Required|Local session|Active|Request|Back|Close|Allow|Deny|Account|Sign out|Notifications|Turn on|Turn off|Add a computer)\b/;
    const words = async (sel = '#app') => evaluate(`(()=>{const c=document.querySelector(${JSON.stringify(sel)}).cloneNode(true);c.querySelectorAll('.t,.s,.cmd,.mono,.gname,.ver').forEach((e)=>e.remove());return c.textContent.replace(/\\s+/g,' ').trim()})()`);
    const spoken = [];
    const noEnglish = async (label, sel) => { const w = await words(sel); spoken.push(w); const m = EN_WORDS.exec(w); ok(`${label}: no English left`, !m, m ? `"${m[0]}" in: ${w}` : ''); };
    const { identifier } = await cdp('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(Navigator.prototype,'language',{get:()=>'es-AR'});Object.defineProperty(Navigator.prototype,'languages',{get:()=>['es-AR','es']});" });
    await navigate(origin + '/'); await waitScreen('screen-pair', 10000);
    ok('the page language is es', (await evaluate('document.documentElement.lang')) === 'es');
    ok('the pair screen is in Spanish', /En Vault: Ajustes, Dispositivos\./.test(await words()) && /Escanear QR/.test(await words()) && /o escribir el código/.test(await words()), await words());
    ok('the code boxes are named in Spanish', (await evaluate(`document.querySelector('[data-testid="code-1"]').getAttribute('aria-label')`)) === 'Parte 1 del código');
    await noEnglish('pair', '#app'); await shot('es-pair');
    await evaluate(`localStorage.removeItem('vault-install-shown')`);
    const p = await ui.remote.pairStart();
    learn(p.link);
    await navigate('about:blank'); await navigate(p.link);
    ok('confirm screen', !!(await waitScreen('screen-confirm', 10000)));
    ok('the confirm screen is in Spanish', /Crear la clave de acceso que aprueba sus pedidos\./.test(await words()));
    await noEnglish('confirm', '#app'); await shot('es-confirm');
    await click('confirm');
    ok('phone shows Vinculado', !!(await waitScreen('screen-paired', 20000)) && (await textOf('paired-title')) === 'Desk PC vinculado', await textOf('paired-title'));
    await noEnglish('paired', '#app'); await shot('es-paired');
    await click('paired-done');
    ok('the list is in Spanish', !!(await waitScreen('screen-list', 8000)) && (await evaluate(`[...document.querySelectorAll('.dk span')].map((e)=>e.textContent).join()`)) === 'Pedidos,Historial,Ajustes');
    await noEnglish('list', '#app'); await shot('es-list-empty');
    const r = await submitRun();
    ok('a request arrives', !!(await phoneRows(1)));
    ok('the request title is built on the phone: Ejecutar 1 comando', (await rowsOf())[0].title === 'Ejecutar 1 comando', JSON.stringify(await rowsOf()));
    ok('the pending count is Spanish', (await textOf('pending-count')) === '1 pedido');
    await noEnglish('list with a request', '#app'); await shot('es-list-one');
    ok('opens', await openFirstRow());
    ok('the card says Carpeta', (await evaluate(`[...document.querySelectorAll('.ibf .fact .l')].map((e)=>e.textContent).join()`)) === 'Carpeta');
    ok('the card title is Ejecutar 1 comando', (await textOf('request-title')) === 'Ejecutar 1 comando', await textOf('request-title'));
    ok('the answers are Aprobar and Rechazar', (await textOf('approve')) === 'Aprobar' && (await textOf('deny')) === 'Rechazar');
    ok('the time left is Spanish', /^Quedan \d+:\d\d$/.test((await textOf('request-expiry')) || ''), await textOf('request-expiry'));
    await noEnglish('request', '#app'); await shot('es-request');
    await click('back'); await waitScreen('screen-list', 5000);
    await ui.runs.reject(r.id); await phoneRows(0);
    await tab('history'); await waitScreen('screen-history', 5000);
    ok('the filters are Todos, Aprobados, Rechazados, Fallidos, Vencidos', (await evaluate(`[...document.querySelectorAll('.fchip')].map((e)=>e.textContent).join()`)) === 'Todos,Aprobados,Rechazados,Fallidos,Vencidos');
    await noEnglish('history', '#app'); await shot('es-history');
    await tab('settings'); await waitScreen('screen-settings', 5000);
    ok('settings are in Spanish', /Ajustes/.test(await words()) && /Cuenta/.test(await words()) && /Dispositivos/.test(await words()));
    await noEnglish('settings', '#app'); await shot('es-settings');
    await unpairAt();
    ok('the unpair sheet is in Spanish', /Deja de aprobar sus pedidos/.test((await textOf('sheet-unpair')) || '') && (await textOf('unpair-confirm')) === 'Desvincular');
    await noEnglish('unpair sheet', '[data-testid="sheet-unpair"]'); await shot('es-unpair-sheet');
    await click('sheet-close'); await waitFor(async () => !(await exists('sheet-unpair')), 3000, 100);
    ok('the dates use the Spanish locale', await evaluate(`new Intl.DateTimeFormat(navigator.language,{month:'short'}).format(new Date(2026,11,1)).toLowerCase().startsWith('dic')`));
    // Impersonal Spanish, as the desktop and test/spanish.mjs: no voseo, no tuteo, no Rioplatense words in anything the pass showed.
    const everything = spoken.join(' ');
    const allowed = new Set(['está', 'esté', 'será', 'podrá', 'quedará', 'qué', 'sé', 'aquí', 'así', 'allí', 'ahí', 'sí', 'más', 'después', 'país']);
    const bad = [...(everything.match(/\b(vos|sos|tu|tus|te|ti|contigo|acá|vení|fijate|dale)\b/gi) ?? []), ...(everything.match(/\p{L}+(?:á|é|í|ás|és|ís)(?!\p{L})/gu) ?? []).filter((w) => !allowed.has(w.toLowerCase()))];
    ok('the Spanish screens have no voseo or tuteo forms', bad.length === 0, bad.join(','));
    // Back to English: the same paired phone, no Spanish left.
    await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    await navigate(origin + '/');
    ok('English again: tabs and page language', !!(await waitScreen('screen-list', 10000)) && (await evaluate(`[...document.querySelectorAll('.dk span')].map((e)=>e.textContent).join()`)) === 'Requests,History,Settings' && (await evaluate('document.documentElement.lang')) === 'en');
    // Leave the phone unpaired, as the cases before this one did.
    await tab('settings'); await waitScreen('screen-settings', 5000); await unpairAt(); await click('unpair-confirm');
    ok('unpaired again', !!(await waitScreen('screen-pair', 10000)));
  });

  await runCase('7c the camera reads the pairing QR, without a browser detector', async () => {
    await cdp('Browser.setPermission', { origin, permission: { name: 'camera' }, setting: 'granted' }, undefined);
    const { identifier } = await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `delete window.BarcodeDetector;
      const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.__tracks = [];
      navigator.mediaDevices.getUserMedia = async (c) => { const s = await real(c); window.__tracks.push(...s.getTracks()); return s; };` });
    await navigate(origin + '/'); await waitScreen('screen-pair', 10000);
    ok('the browser has no QR detector here', (await evaluate(`'BarcodeDetector' in window`)) === false);
    const p = await ui.remote.pairStart(); learn(p.link);
    await writeFile(CAM, qrVideo(p.link));
    const live = () => evaluate(`window.__tracks.filter((t) => t.readyState === 'live').length`);
    const start = async () => { await click('pair-scan'); return waitFor(() => evaluate(`document.querySelector('[data-testid="pair-scan"]')?.classList.contains('live')`), 8000, 50); };
    // Away from the screen or out of sight, the camera stops. These are read from a blank picture, so nothing is found meanwhile.
    const card = await readFile(CAM);
    await writeFile(CAM, qrVideo(''));
    ok('a tap opens the camera in the card', !!(await start()) && (await live()) === 1);
    ok('and says where to point', !!(await visible('scan-hint')) && (await textOf('scan-hint')) === 'Point at the QR');
    await shot('pair-camera');
    await click('pair-scan');
    ok('tapping again stops every track', !!(await waitFor(async () => (await live()) === 0, 3000, 100)));
    await start();
    await evaluate(`(Object.defineProperty(document, 'hidden', { get: () => true, configurable: true }), document.dispatchEvent(new Event('visibilitychange')), true)`);
    ok('a hidden page stops the camera', !!(await waitFor(async () => (await live()) === 0, 3000, 100)));
    await evaluate(`(delete document.hidden, document.dispatchEvent(new Event('visibilitychange')), true)`);
    await start();
    await click('pair-back'); await waitScreen('screen-settings', 5000);
    ok('leaving the screen stops the camera', (await live()) === 0);
    await click('settings-pair'); await waitScreen('screen-pair', 5000);
    await writeFile(CAM, card);
    await click('pair-scan');
    ok('the QR is read and leads to Confirm', !!(await waitScreen('screen-confirm', 20000)), `${await screen()} ${await textOf('scan-note')}`);
    ok('and the camera has stopped', (await live()) === 0);
    await click('confirm');
    ok('paired end to end through the camera', !!(await waitScreen('screen-paired', 20000)) && (await ui.remote.pairWait(p.id)).state === 'paired');
    await click('paired-done'); await waitScreen('screen-list', 8000);
    await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  });

  await runCase('7d typed and pasted codes send themselves', async () => {
    for (const how of ['typed', 'pasted']) {
      await toList(); await tab('settings'); await waitScreen('screen-settings', 5000); await unpairAt(); await click('unpair-confirm');
      await waitScreen('screen-pair', 10000);
      const p = await ui.remote.pairStart(); learn(p.link);
      const code = p.code.replace(/-/g, '');
      await evaluate(`document.querySelector('[data-testid="code-1"]').focus()`);
      if (how === 'typed') for (const ch of code) await cdp('Input.insertText', { text: ch });
      else await evaluate(`(()=>{const d=new DataTransfer();d.setData('text',${JSON.stringify(p.code)});document.querySelector('[data-testid="code-1"]').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}));return true})()`);
      ok(`a ${how} code sends itself`, !!(await waitScreen('screen-confirm', 40000)), `${await screen()} ${await textOf('code-note')}`);
      await click('confirm'); await waitScreen('screen-paired', 25000); await click('paired-done'); await waitScreen('screen-list', 8000);
    }
  });

  await runCase('7e one request opens by itself, a result closes, and early taps do nothing', async () => {
    await toList(); await pendingIs(0);
    // Waits in the page for a request screen and taps Reject the moment it is there, as a finger already on its way would.
    const tapAtOnce = () => evaluate(`new Promise((res) => { const go = () => { const b = document.querySelector('#screen-focus [data-testid="deny"]'); if (!b) return requestAnimationFrame(go); b.click(); res(true); }; go(); })`);
    const early = tapAtOnce();
    const a = await submitRun();
    await early;
    await sleep(1500);
    ok('a single request opens by itself on the empty list', (await screen()) === 'screen-focus', await screen());
    ok('a Reject tap within 600 ms of it does nothing', (await status(a.id)) === 'pending' && !(await evaluate(`/Sending/.test(document.querySelector('[data-testid="deny"]').textContent)`)));
    await click('back'); await waitScreen('screen-list', 5000); await sleep(2500);
    await evaluate(`(Object.defineProperty(document, 'hidden', { get: () => true, configurable: true }), document.dispatchEvent(new Event('visibilitychange')), delete document.hidden, document.dispatchEvent(new Event('visibilitychange')), true)`);
    await sleep(2500);
    ok('gone back from, it does not open again', (await screen()) === 'screen-list', await screen());
    const b = await submitRun();
    ok('two wait', !!(await phoneRows(2)));
    ok('two requests stay on the list', (await screen()) === 'screen-list');
    await evaluate(`document.querySelector('[data-testid="request-row"][data-id="${a.id}"]').click()`); await waitScreen('screen-focus', 5000);
    await click('approve');
    ok('phone shows Approved', (await resultText()) === 'Approved', await textOf('result'));
    ok('its button says the next request', (await textOf('result-done')) === 'Next request', await textOf('result-done'));
    const since = Date.now();
    const onNext = tapAtOnce();
    await onNext;
    ok('the result closes by itself and the next one is there', (await screen()) === 'screen-focus' && Date.now() - since >= 1500 && Date.now() - since < 6000, `${await screen()} ${Date.now() - since}`);
    await sleep(1000);
    ok('the Reject tap that met it did nothing', (await status(b.id)) === 'pending' && (await screen()) === 'screen-focus');
    await click('deny');
    ok('a later tap rejects', (await resultText()) === 'Rejected' && !!(await waitFor(async () => (await status(b.id)) === 'rejected', 15000, 250)));
    ok('the last result closes to the list', !!(await waitScreen('screen-list', 6000)));
    await waitFor(async () => (await status(a.id)) === 'done', 15000, 250);
  });

  await runCase('7f tablet: the list and the request side by side', async () => {
    await toList(); await pendingIs(0);
    await setViewport(1024, 768); await sleep(1200);
    ok('with nothing waiting, the list is alone', (await screen()) === 'screen-list');
    const a = await submitRun();
    await pendingIs(1); await sleep(300);
    const b = await submitRun();
    ok('both wait', !!(await pendingIs(2)));
    await sleep(800);
    const shown = () => evaluate(`(()=>{const sel=document.querySelector('.rq.sel');return sel&&document.querySelector('#screen-focus')&&document.querySelector('#screen-list')?sel.dataset.id:null})()`);
    ok('list and request side by side, the oldest chosen', (await screen()) === 'screen-tablet' && (await shown()) === a.id, `${await screen()} ${await shown()}`);
    ok('there is no back button', !(await visible('back')));
    await shotWide('split');
    await setViewport(1024, 768); await sleep(1200);
    await evaluate(`document.querySelector('[data-testid="request-row"][data-id="${b.id}"]').click()`); await sleep(400);
    ok('a tap on a row changes the right side', (await shown()) === b.id);
    await setViewport(768, 1024); await sleep(1200);
    ok('a turn keeps the chosen request', (await shown()) === b.id);
    await setViewport(390, 844); await sleep(1200);
    ok('at phone size it is the one request screen, with back', (await screen()) === 'screen-focus' && !!(await visible('back')));
    await setViewport(1024, 768); await sleep(1200);
    await click('deny');
    ok('answering on the right works', (await resultText()) === 'Rejected');
    ok('the result leads to the other one, beside the list', !!(await waitScreen('screen-tablet', 6000)) && (await shown()) === a.id);
    await ui.runs.reject(a.id);
    await waitFor(async () => (await screen()) === 'screen-result', 15000, 150);
    ok('and with none left, the list alone', !!(await waitScreen('screen-list', 8000)));
    await setViewport(390, 844); await sleep(800);
  });

  await runCase('7g pinch does not zoom, one finger scrolls', async () => {
    const touch = (type, points) => cdp('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await reload(); await sleep(1200);
    const scale = () => evaluate('Math.round(visualViewport.scale * 100) / 100');
    await touch('touchStart', [[195, 400], [195, 440]]);
    for (let i = 1; i <= 15; i++) { await touch('touchMove', [[195, 400 - i * 12], [195, 440 + i * 12]]); await sleep(16); }
    await touch('touchEnd', []); await sleep(500);
    ok('a pinch leaves the page at its size', (await scale()) === 1, String(await scale()));
    // On a real screen, Settings at a small height: a list put in by the test would be gone at the app's next redraw.
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 420, deviceScaleFactor: 2, mobile: true });
    await reload(); await waitScreen('screen-list', 10000); await tab('settings'); await waitScreen('screen-settings', 5000); await sleep(600);
    await touch('touchStart', [[195, 280]]);
    for (let i = 1; i <= 15; i++) { await touch('touchMove', [[195, 280 - i * 12]]); await sleep(16); }
    await touch('touchEnd', []); await sleep(600);
    const moved = await evaluate(`document.querySelector('#screen-settings .scroll').scrollTop`);
    ok('one finger scrolls', moved > 100, String(moved));
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: false });
    await setViewport(390, 844);
    await reload(); await waitScreen('screen-list', 10000);
    await tab('settings'); await waitScreen('screen-settings', 5000); await unpairAt(); await click('unpair-confirm');
    ok('unpaired for the cases after', !!(await waitScreen('screen-pair', 10000)));
  });

  await runCase('7h an iPhone in Safari installs before signing in', async () => {
    // Edge may offer to install by itself; kept from the page, it is a browser that cannot.
    const mute = await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `window.addEventListener('beforeinstallprompt', (e) => e.stopImmediatePropagation(), true);` });
    await navigate(origin + '/'); await waitScreen('screen-pair', 10000);
    ok('where nothing can be installed, Settings has no row for it', await (async () => { await click('pair-back'); await waitScreen('screen-settings', 5000); await sleep(1000); return !(await exists('install-row')); })());
    await click('signout'); await waitScreen('screen-welcome', 8000);
    const ua = await evaluate('navigator.userAgent');
    await cdp('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
    await evaluate(`localStorage.removeItem('vault-install-shown')`);
    await navigate(origin + '/'); await waitScreen('screen-welcome', 10000);
    const asked = quantum.seen.authorize.length;
    await click('signin');
    ok('the install sheet opens before signing in', !!(await waitFor(() => exists('sheet-install'), 5000, 100)) && (await screen()) === 'screen-welcome' && quantum.seen.authorize.length === asked);
    ok('with the steps for Safari and Before signing in', await evaluate(`(()=>{const s=document.querySelector('[data-testid="sheet-install"]').textContent;return /Before signing in/.test(s)&&/Add to Home Screen/.test(s)&&!!document.querySelector('[data-testid="install-ios"]')})()`));
    await shot('install-before');
    await click('install-skip');
    ok('Go on without installing signs in from that tap', !!(await waitScreen('screen-pair', 15000)) && quantum.seen.authorize.length === asked + 1);
    await click('pair-back'); await waitScreen('screen-settings', 5000);
    ok('Settings offers to install', await exists('install-row'));
    await click('install-row');
    ok('and opens the sheet again', !!(await waitFor(() => exists('sheet-install'), 3000, 100)));
    await click('sheet-close'); await waitFor(async () => !(await exists('sheet-install')), 3000, 100);
    ok('which closes', !(await exists('sheet-install')));
    await click('signout'); await waitScreen('screen-welcome', 8000);
    await click('signin');
    ok('it is asked only once per device', !!(await waitScreen('screen-pair', 15000)) && !(await exists('sheet-install')));
    await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: mute.identifier });
    await cdp('Emulation.setUserAgentOverride', { userAgent: ua });
    await navigate(origin + '/'); await waitScreen('screen-pair', 10000);
  });

  await runCase('10 two computers on one phone, and hidden characters', async () => {
    await navigate(origin + '/'); await waitScreen('screen-pair', 10000);
    const p = await ui.remote.pairStart(); learn(p.link);
    await navigate('about:blank'); await navigate(p.link); await waitScreen('screen-confirm', 10000); await click('confirm');
    ok('paired with the first computer', !!(await waitScreen('screen-paired', 20000)));
    await click('paired-done'); await waitScreen('screen-list', 8000);
    const home2 = join(scratch, 'home2');
    second = await startService({ home: home2, idleMs: 60 * 60000, presenceMs: 1e12, remote: { origin, pollMs: 250, pingMs: 3000, computer: 'Laptop', pushOrigins: [push.origin] } });
    const as2 = async (id, kind = 'cosmic') => { const api = await connect({ home: home2, app: { id, name: `E2E ${id}`, kind }, tokens: tokens() }); clients.push(api); return api; };
    const ui2 = await as2('vault-app'), cli2 = await as2('vault-cli'), agent2 = await as2('e2e-agent', 'agent');
    await ui2.create(password); await cli2.apps.allow('e2e-agent', { masterPassword: password });
    const env = newEntry('env'); env.title = 'e2e-project'; env.fields = [{ id: 'E2E_VALUE', name: '', value: 'synthetic', secret: true }]; await ui2.entries.save(env, 0);
    await tab('settings'); await waitScreen('screen-settings', 5000);
    ok('Settings offers Pair another', /Pair another/.test((await textOf('settings-pair')) || ''), await textOf('settings-pair'));
    await click('settings-pair'); await waitScreen('screen-pair', 5000);
    const p2 = await ui2.remote.pairStart();
    await setCode(p2.code.replace(/-/g, ''));
    ok('a code adds a second computer', !!(await waitScreen('screen-confirm', 40000)));
    await click('confirm');
    ok('paired with the second', !!(await waitScreen('screen-paired', 25000)));
    await click('paired-done'); await waitScreen('screen-list', 8000);
    await tab('settings'); await waitScreen('screen-settings', 5000);
    const offered = [];
    for (const i of [0, 1]) { await evaluate(`document.querySelectorAll('[data-testid="computer-options"]')[${i}].click()`); offered.push(await exists('unpair')); await click('sheet-close'); await waitFor(async () => !(await exists('sheet-device')), 3000, 100); }
    ok('both are listed with a state and Unpair', (await count('[data-testid="computer"]')) === 2 && offered.join() === 'true,true' && (await evaluate(`[...document.querySelectorAll('[data-testid="computer"] .s')].every((e) => e.textContent)`)));
    await sleep(3500); await tab('requests'); await waitScreen('screen-list', 5000); await tab('settings'); await waitScreen('screen-settings', 5000);
    await shot('settings-two');

    // Notifications, from the row in Settings: both computers get the subscription and each sends its own push.
    ok('notifications are off', (await evaluate(`document.querySelector('[data-testid="notify"]').dataset.state`)) === 'off');
    await click('notify-toggle');
    ok('and on after the tap', !!(await waitFor(async () => (await evaluate(`document.querySelector('[data-testid="notify"]').dataset.state`)) === 'on', 8000, 150)));
    ok('the computers keep the subscription', !!(await waitFor(() => service.remote.phonesList.some((ph) => ph.push) && second.remote.phonesList.some((ph) => ph.push), 10000, 150)));
    await tab('requests'); await waitScreen('screen-list', 5000);

    const submit2 = (commands = [[process.execPath, '-e', '']]) => agent2.runs.submit({ project: 'e2e-project', commands, cwd: scratch, env: {} });
    const hidden = 'safe\u202etxt.exe\u200b';
    const before = push.got.length;
    const one = await submitRun([[process.execPath, '-e', '', hidden]]), two = await submit2();
    ok('requests of both computers reach the phone', !!(await phoneRows(2)));
    ok('each is under its computer', JSON.stringify(await evaluate(`[...document.querySelectorAll('[data-testid="request-group"]')].map((g)=>[g.querySelector('.gname').textContent, g.querySelectorAll('[data-testid="request-row"]').length])`)) === JSON.stringify([['Desk PC', 1], ['Laptop', 1]]));
    ok('each computer sent a push', !!(await waitFor(() => push.got.length >= before + 2, 10000, 150)), String(push.got.length - before));
    const told = push.got.slice(before).map((g) => JSON.parse(phoneSub.decrypt(g.body).toString()));
    ok('a push names the computer and nothing of the request', told.map((x) => x.computer).sort().join() === 'Desk PC,Laptop' && told.every((x) => Object.keys(x).join() === 'v,computer,pair'));
    ok('it is signed with the key the phone subscribed with', readVapid(push.got[before].headers.authorization).k === Buffer.from(await evaluate(`localStorage.getItem('__sub')`), 'base64').toString('base64url'));
    await shot('list-two');
    if (SHOTS) {
      const { identifier } = await spanish();
      await reload(); await waitScreen('screen-list', 10000); await phoneRows(2); await sleep(1500);
      await shot('es-list-two');
      await evaluate(`document.querySelector('[data-testid="request-row"][data-id="${one.id}"]').click()`); await waitScreen('screen-focus', 5000);
      await shot('es-card-hidden');
      await click('request-back').catch(() => undefined); await reload(); await waitScreen('screen-list', 10000);
      await sleep(3500); await tab('settings'); await waitScreen('screen-settings', 5000); await shot('es-settings-two');
      await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier });
      await reload(); await waitScreen('screen-list', 10000); await phoneRows(2); await sleep(1500);
    }
    await evaluate(`document.querySelector('[data-testid="request-row"][data-id="${one.id}"]').click()`); await waitScreen('screen-focus', 5000);
    const text = await evaluate(`document.querySelector('[data-testid="commands"] .cmd').textContent`);
    ok('hidden and direction characters are shown as escapes', text.includes('safe\\u202etxt.exe\\u200b') && !/[\u202e\u200b]/.test(text), text.slice(-40));
    ok('nothing on the screen holds them', !(await evaluate(`/[\\u202e\\u200b]/.test(document.body.textContent)`)));
    await shot('card-hidden');
    await evaluate(`(()=>{const f=document.querySelector('[data-testid="request-scroll"]');f.scrollTop=f.scrollHeight;return true})()`); await sleep(400);
    await click('approve');
    ok('the first computer accepts its passkey, over the unchanged text', (await resultText()) === 'Approved', await textOf('result'));
    await click('result-done');
    await toList();
    await evaluate(`document.querySelector('[data-testid="request-row"][data-id="${two.id}"]').click()`); await waitScreen('screen-focus', 5000);
    await click('approve');
    ok('the second computer accepts its own', (await resultText()) === 'Approved', await textOf('result'));
    await click('result-done');
    await toList();

    // View all lists every computer's requests, each with its own button.
    const a = [await agent.signing.create('Desk one'), await agent.signing.create('Desk two')];
    const b = [await agent2.signing.create('Laptop one'), await agent2.signing.create('Laptop two')];
    ok('four requests, two per computer, under one button', !!(await phoneRows(4)) && (await count('[data-testid="resolve-all"]')) === 1);
    await shot('list-two-all');
    await evaluate(`document.querySelector('[data-testid="request-row"][data-id="${b[0].id}"]').click()`); await waitScreen('screen-focus', 5000);
    ok('with two computers the card names its own', /Laptop/.test((await textOf('screen-focus')) || ''));
    await sleep(700); await click('view-all'); await waitScreen('screen-review', 5000);
    ok('View all holds both computers, grouped, each with its own button', (await count('[data-testid="review-item"]')) === 4 && (await count('[data-testid="review-computer"]')) === 2 && (await count('[data-testid="review-approve-group"]')) === 2 && !(await exists('review-approve')));
    await evaluate(`(()=>{const f=document.querySelector('[data-testid="request-scroll"]');f.scrollTop=f.scrollHeight;return true})()`); await sleep(1000);
    ok('the button says whose it approves', /Approve 2 on Laptop/.test(await evaluate(`[...document.querySelectorAll('[data-testid="review-approve-group"]')].map((b)=>b.textContent).join('|')`)));
    await evaluate(`[...document.querySelectorAll('[data-testid="review-approve-group"]')].find((b)=>b.textContent.includes('Laptop')).click()`);
    ok('the laptop\'s two are approved', !!(await waitFor(() => b.every((m) => second.prompts.asked.get(m.id)?.state === 'done'), 25000, 200)));
    // The other computer's stay under View all, with their own button; going back, they are the rows of the list.
    ok('the desk\'s two still wait, still under View all', a.every((m) => service.prompts.asked.get(m.id)?.state !== 'done') && !!(await waitFor(async () => (await screen()) === 'screen-review' && (await count('[data-testid="review-item"]')) === 2, 10000, 100)));
    await sleep(700); await click('review-back');
    ok('and on the list', !!(await phoneRows(2)));

    // A sign file shows its label and SHA-256 in the review.
    for (const m of a) await ui.prompts.dismiss(m.id);
    await phoneRows(0);

    // The service worker shows what arrives, and a tap opens the list.
    await cdp('Browser.grantPermissions', { origin, permissions: ['notifications'] }, undefined);
    let registrationId = null;
    const seen = (m) => { if (m.method === 'ServiceWorker.workerRegistrationUpdated') registrationId = m.params.registrations.find((r) => !r.isDeleted)?.registrationId ?? registrationId; };
    listeners.add(seen);
    await cdp('ServiceWorker.enable');
    await waitFor(() => registrationId, 10000, 100);
    await cdp('ServiceWorker.deliverPushMessage', { origin, registrationId, data: JSON.stringify({ v: 1, computer: 'Desk PC' }) });
    const shown = await waitFor(() => evaluate(`navigator.serviceWorker.ready.then((r)=>r.getNotifications()).then((n)=>n.length ? [n[0].title, n[0].body] : null)`), 10000, 200);
    ok('the worker shows who waits', !!shown && shown[0] === 'Vault' && shown[1] === 'A request is waiting on Desk PC.', JSON.stringify(shown));
    listeners.delete(seen);
    await cdp('ServiceWorker.disable');

    // A computer that removes this phone takes only its own rows.
    const c = await submitRun(), d = await submit2();
    ok('one request from each', !!(await phoneRows(2)));
    const [laptopPhone] = await ui2.remote.phones();
    await ui2.remote.phoneRemove(laptopPhone.id);
    ok('only its request goes', !!(await phoneRows(1)) && (await rowsOf())[0].id === c.id && (await screen()) === 'screen-list', JSON.stringify(await rowsOf()));
    await tab('settings'); await waitScreen('screen-settings', 5000);
    ok('and it is listed as removed', (await evaluate(`[...document.querySelectorAll('[data-testid="computer"] .s')].map((e)=>e.textContent).join()`)).includes('Removed'));
    await shot('settings-removed');
    // Another open copy of the app paired one more computer meanwhile: what this copy writes keeps it.
    const kv = (change) => evaluate(`new Promise((res, rej) => { const o = indexedDB.open('vault-app', 1); o.onerror = () => rej(o.error); o.onsuccess = () => { const db = o.result, tx = db.transaction('kv', 'readwrite'), st = tx.objectStore('kv'), g = st.get('pairs'); let out; g.onsuccess = () => { out = (${change})(g.result); st.put(out, 'pairs'); }; tx.oncomplete = () => { db.close(); res(out.map((p) => p.pairId).join()); }; tx.onerror = () => rej(tx.error); }; })`);
    await kv(`(list) => [...list, { ...list[0], pairId: 'AAAAAAAAAAAAAAAAAAAAAA', name: 'Other copy' }]`);
    await unpairAt(1);
    await click('unpair-confirm');
    ok('unpaired here', !!(await waitFor(async () => (await count('[data-testid="computer"]')) === 1, 8000, 150)));
    await sleep(500);
    ok('and what another copy paired stays', (await kv('(list) => list')).split(',').length === 2 && (await kv('(list) => list')).endsWith('AAAAAAAAAAAAAAAAAAAAAA'));
    await kv(`(list) => list.filter((p) => p.pairId !== 'AAAAAAAAAAAAAAAAAAAAAA')`);
    await ui.runs.reject(c.id); await ui2.runs.reject(d.id);

    // Turned off: the computer drops the subscription.
    await click('notify-toggle');
    ok('turning notifications off reaches the computer', !!(await waitFor(() => service.remote.phonesList.every((ph) => !ph.push), 10000, 150)));

    // Spanish screens of the new parts.
    await click('notify-toggle'); await waitFor(() => service.remote.phonesList.some((ph) => ph.push), 10000, 150);
    const { identifier } = await spanish();
    await reload(); await waitScreen('screen-list', 10000);
    const e = [await agent.signing.create('Firma uno'), await agent.signing.sign('E2E Alpha', 'release-1.0.0-setup.exe', Buffer.from('bytes').toString('base64')).catch(() => null), await agent.signing.create('Firma dos')].filter(Boolean);
    await waitFor(async () => (await exists('resolve-all')), 15000, 200); await sleep(1500);
    await shot('es-list-all');
    await click('resolve-all'); await waitScreen('screen-focus', 5000); await sleep(700); await click('view-all'); await waitScreen('screen-review', 5000);
    ok('the list of all is in Spanish', /^3 pedidos$/.test((await textOf('review-title')) || '') && /Aprobar \d|Leer hasta el final/.test((await textOf('review-approve')) || ''), await textOf('screen-review'));
    await shot('es-sign-list');
    await click('review-back'); await waitScreen('screen-focus', 5000); await click('back'); await waitScreen('screen-list', 5000);
    for (const m of e) await ui.prompts.dismiss(m.id).catch(() => undefined);
    await phoneRows(0);
    await tab('settings'); await waitScreen('screen-settings', 5000); await shot('es-settings-signed');
    await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    await reload(); await waitScreen('screen-list', 10000);

    // The account refused at the daily check: back to sign-in, the pairing kept.
    quantum.control.refuse = true;
    await evaluate(`new Promise((res, rej) => { const o = indexedDB.open('vault-app', 1); o.onerror = () => rej(o.error); o.onsuccess = () => { const db = o.result, tx = db.transaction('kv', 'readwrite'), st = tx.objectStore('kv'), g = st.get('session'); g.onsuccess = () => st.put({ ...g.result, checkedAt: 0, accessUntil: 0 }, 'session'); tx.oncomplete = () => { db.close(); res(true); }; tx.onerror = () => rej(tx.error); }; })`);
    await reload();
    ok('a refused account goes back to sign-in', !!(await waitScreen('screen-welcome', 15000)), await screen());
    quantum.control.refuse = false;
    quantum.control.deviceLimit = true;
    await click('signin');
    ok('a full account says so', !!(await waitFor(async () => /device limit/.test((await textOf('signin-note')) || ''), 15000, 200)), await textOf('signin-note'));
    await shot('signin-device-limit');
    if (SHOTS) {
      const { identifier } = await spanish();
      await reload(); await waitScreen('screen-welcome', 10000); await shot('es-welcome');
      await click('signin'); await waitFor(async () => !!(await textOf('signin-note')), 15000, 200); await shot('es-signin-device-limit');
      await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier });
      await reload(); await waitScreen('screen-welcome', 10000);
    }
    quantum.control.deviceLimit = false;
    await click('signin');
    ok('signing in again finds the pairing kept', !!(await waitScreen('screen-list', 15000)), await screen());
    // Unpaired with no way to reach the relay: the phone forgets it at once, and the computer learns it when the connection is back.
    await evaluate(`(() => { const real = window.fetch; window.__back = () => { window.fetch = real; }; window.fetch = (u, o) => String(u).includes('op=close') ? Promise.reject(new TypeError('offline')) : real(u, o); })()`);
    await tab('settings'); await waitScreen('screen-settings', 5000); await unpairAt(); await click('unpair-confirm');
    ok('unpaired again', !!(await waitScreen('screen-pair', 10000)));
    await sleep(1500);
    ok('the computer still counts the phone', service.remote.phonesList.length === 1, String(service.remote.phonesList.length));
    await evaluate(`(window.__back(), window.dispatchEvent(new Event('online')))`);
    ok('and drops it once the phone is connected', !!(await waitFor(() => service.remote.phonesList.length === 0, 15000, 200)), String(service.remote.phonesList.length));
  });

  await runCase('8 console is clean', async () => {
    // The relay answers 401 for a slot that is gone or not open yet (a burnt code, an unpaired phone, the main slot right after a code pairing); the phone
    // handles it, and the browser still logs the response, so those network lines are listed and let through.
    const expected = (e) => e.kind === 'log' && (/status of 401/.test(e.text) && /\/api\/relay\.php\?/.test(e.url) || /status of (400|401|409)/.test(e.text) && e.url.startsWith(quantum.api));
    for (const e of consoleLog.filter(expected)) console.log(`  note  expected refusal on ${e.url.replace(/^.*[?&]op=(\w+).*$/, 'relay $1').replace(quantum.api, 'quantum')}`);
    const bad = consoleLog.filter((e) => !expected(e) && (e.level === 'error' || /Content Security Policy/i.test(e.text)));
    ok('no CSP violation or page error', bad.length === 0, bad.map((e) => `${e.text} ${e.url || ''}`).slice(0, 3).join(' | '));
  });

  // Last on purpose: the relay mock keeps its slots in memory, so once it is closed the phone cannot be brought back online.
  if (SHOTS) await runCase('9 the phone shows Offline when the relay goes away', async () => {
    const p = await ui.remote.pairStart();
    learn(p.link);
    await navigate('about:blank'); await navigate(p.link);
    ok('confirm screen', !!(await waitScreen('screen-confirm', 10000)), `${await screen()} ${await evaluate('location.pathname + location.hash.slice(0, 3)')}`);
    await click('confirm');
    ok('phone shows Paired', !!(await waitScreen('screen-paired', 20000)));
    await click('paired-done');
    ok('list', !!(await waitScreen('screen-list', 8000)));
    await relay.close();
    ok('the phone shows Offline', !!(await waitFor(async () => (await screen()) === 'screen-state' && /Offline/.test((await textOf('state')) || ''), 30000, 300)), await screen());
    await shot('offline');
  });
}

try { await main(); }
catch (e) { if (process.env.E2E_DEBUG) console.error(e && e.stack); ok('e2e: no exception', false, e && e.message ? e.message : e); }
finally {
  globalThis.fetch = realFetch;
  for (const c of clients) { try { await c.close(); } catch { /* */ } }
  try { await service?.shutdown(); } catch { /* */ }
  try { await second?.shutdown(); } catch { /* */ }
  try { await quantum?.close(); } catch { /* */ }
  try { await push?.close(); } catch { /* */ }
  await closeBrowser();
  try { await relay?.close(); } catch { /* */ }
  try { await rm(scratch, { recursive: true, force: true }); } catch { /* */ }
  log(`\n${res.passed} passed, ${res.failed} failed${res.failed ? ': ' + res.failures.join('; ') : ''}`);
  process.exit(res.failed ? 1 : 0);
}
