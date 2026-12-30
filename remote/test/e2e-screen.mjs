// End to end: what the phone's screens do under a finger, a keyboard, a screen reader and a small size. The real Vault service (in-process, temporary
// home) + the relay mock + the phone app in headless Chrome or Edge. Needs a built tree for packages/client/dist (npm run build).
// Usage: node remote/test/e2e-screen.mjs
import '../../test/guard.mjs';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { newEntry } from 'vault-core';
import {
  ROOT, log, sleep, waitFor, ok, runCase, res, secrets, launchChrome, closeBrowser, hasBrowser, navigate, evaluate,
  click, exists, visible, textOf, count, screen, waitScreen, setCode, consoleLog, cdp, setViewport, reload, phoneState,
} from './harness.mjs';
import { startQuantum } from './quantum-fake.mjs';

const imp = (p) => import(pathToFileURL(join(ROOT, '..', p)).href);
const { startRelay } = await imp('remote/relay/mock.mjs');
const { startService } = await imp('packages/service/src/server.ts');
const { connect } = await imp('packages/client/dist/index.js');

// A long name, as Windows gives them, on every screen of this suite.
const COMPUTER = 'DESKTOP-OFFICE-MAIN-FLOOR-3-LEFT-ROOM';
const password = randomBytes(30).toString('base64');
const scratch = await mkdtemp(join(resolve(tmpdir()), 'remote-screen-e2e-'));
const home = join(scratch, 'home');
const clients = [];
let relay, service, quantum, ui, agent, origin;
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (id, kind = 'cosmic') => { const api = await connect({ home, app: { id, name: `E2E ${id}`, kind }, tokens: tokens() }); clients.push(api); return api; };

const tab = (name) => evaluate(`document.querySelector('[data-testid="tab-${name}"]').click()`);
const pendingIs = (n) => waitFor(async () => (await phoneState())?.pending === n, 20000, 100);
const rows = () => count('[data-testid="request-row"]');
const submitRun = (commands = [[process.execPath, '-e', '']]) => agent.runs.submit({ project: 'e2e-project', commands, cwd: scratch, env: {} });
const signing = (name) => agent.signing.create(name);
const asked = (id) => service.prompts.asked.get(id)?.state;
const status = async (id) => (await agent.runs.get(id)).status;
const press = async (key, code, keyCode) => { for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: keyCode, ...type === 'keyDown' && key === 'Enter' ? { text: '\r' } : {} }); };
const focusedOn = () => evaluate(`document.activeElement?.dataset?.testid ?? document.activeElement?.tagName`);
async function toList() {
  for (let i = 0; i < 60; i++) {
    const s = await screen();
    if (s === 'screen-list') return true;
    if (s === 'screen-focus') await click('back'); else if (s === 'screen-result') await click('result-done'); else if (s === 'screen-paired') await click('paired-done');
    else if (s === 'screen-pair') await click('pair-back'); else if (s === 'screen-settings' || s === 'screen-history') await tab('requests');
    await sleep(250);
  }
  return false;
}
async function empty() {
  await toList();
  for (const row of await evaluate(`[...document.querySelectorAll('[data-testid="request-row"]')].map((e)=>e.dataset.id)`)) { await ui.prompts.dismiss(row).catch(() => undefined); await ui.runs.reject(row).catch(() => undefined); }
  await pendingIs(0); await toList();
}
// Taps the first element of a selector in the same frame it is drawn or changes, as a finger already on its way would; `when` is a condition in the page.
const tapWhen = (id, when = 'true') => evaluate(`new Promise((res) => { const end = performance.now() + 20000; const go = () => { const b = document.querySelector('[data-testid="${id}"]'); if (b && !b.disabled && (${when})) { b.click(); res(true); } else if (performance.now() > end) res(false); else requestAnimationFrame(go); }; go(); })`);
// The relay as the page sees it: how many codes it sent, and, while it is mute, a computer that never answers the code. The main slot is left alone.
const RELAY = `(() => { const real = window.fetch; window.__pakes = 0; window.fetch = async (u, o) => {
  const pake = String(u).includes('op=send') && /"type":"pake"/.test(String(o && o.body)); if (pake) window.__pakes++;
  if (window.__mute && (pake || String(u).includes('op=recv'))) return new Response(pake ? '{"ok":true}' : '{"messages":[]}', { status: 200, headers: { 'content-type': 'application/json' } });
  return real(u, o); }; })()`;
const fake = () => Array.from(randomBytes(12), (b) => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[b % 32]).join('');

/** What is wrong with the size and the place of what is on the screen now. */
const layout = () => evaluate(`(() => {
  const out = [], top = document.querySelector('#layer .sheet') ? '#layer ' : '#root ', W = innerWidth, H = innerHeight;
  for (const e of document.querySelectorAll(top + 'button, ' + top + 'input')) {
    if (!e.getClientRects().length) continue;
    const id = e.dataset.testid || e.className, r = e.getBoundingClientRect(), a = getComputedStyle(e, '::after');
    let { width, height } = r;
    if (a.content !== 'none' && a.position === 'absolute') { width -= 2 * parseFloat(a.left) || 0; height -= 2 * parseFloat(a.top) || 0; }
    if (width < 43.9 || height < 43.9) out.push(id + ' is ' + Math.round(width) + 'x' + Math.round(height));
    if (!(e.getAttribute('aria-label') || e.innerText || '').trim()) out.push(id + ' has no name');
    if (e.tagName === 'INPUT' && parseFloat(getComputedStyle(e).fontSize) < 16) out.push(id + ' would zoom');
    if (!e.closest('.chips') && (r.left < -0.5 || r.right > W + 0.5)) out.push(id + ' leaves the screen');
    if (e.classList.contains('btn') && e.scrollWidth > e.clientWidth + 1) out.push(id + ' cuts its words');
  }
  if (document.documentElement.scrollWidth > W) out.push('the page is wider than the screen');
  for (const e of document.querySelectorAll(top + '.scroll,' + top + '.fx,' + top + '.bd')) if (e.scrollWidth > e.clientWidth + 1) out.push(e.className + ' scrolls sideways');
  for (const e of document.querySelectorAll(top + '.top2 h1')) if (e.getClientRects().length && e.getBoundingClientRect().height > 1.5 * parseFloat(getComputedStyle(e).lineHeight)) out.push('the title wraps');
  // A fact is its label over its value, both at the left, and nothing of it is cut.
  for (const e of document.querySelectorAll(top + '.fact')) {
    const l = e.querySelector('.l').getBoundingClientRect(), v = e.querySelector('.v'), r = v.getBoundingClientRect();
    if (Math.abs(l.left - r.left) > 1 || r.top < l.bottom) out.push('a fact is not under its label: ' + l.width);
    if (v.scrollWidth > v.clientWidth + 1 || r.right > e.getBoundingClientRect().right) out.push('a fact is cut');
    if (e.classList.contains('half') && ![e.previousElementSibling, e.nextElementSibling].some((o) => o && o.classList.contains('half') && Math.abs(o.getBoundingClientRect().top - e.getBoundingClientRect().top) < 1)) out.push('half a line is empty');
  }
  for (const e of document.querySelectorAll(top + '.pairbtn')) { const p = e.parentElement, s = getComputedStyle(p), r = p.getBoundingClientRect(); if (e.lastElementChild.getBoundingClientRect().right > r.right - parseFloat(s.paddingRight) + 0.5) out.push('the two buttons are wider than their place'); }
  const lead = document.querySelector('#screen-pair .head p');
  if (lead && lead.getBoundingClientRect().height > 1.5 * parseFloat(getComputedStyle(lead).lineHeight)) out.push('where to pair takes two lines');
  // What is centred is reached whole by scrolling.
  for (const e of document.querySelectorAll(top + '.emptyin')) if (e.getBoundingClientRect().top + e.parentElement.scrollTop < e.parentElement.getBoundingClientRect().top - 1) out.push('the middle is out of reach');
  // The letters of a sheet's header stay between the top and the bottom of its icon, a line each.
  for (const h of document.querySelectorAll('#layer .hd .hdr')) {
    const ico = h.querySelector('.ico').getBoundingClientRect(), pen = document.createElement('canvas').getContext('2d');
    const ink = (e) => { const s = getComputedStyle(e), b = e.getBoundingClientRect(), line = parseFloat(s.lineHeight); pen.font = s.font; const m = pen.measureText(e.textContent), base = b.top + (line - m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2 + m.fontBoundingBoxAscent; return { top: base - m.actualBoundingBoxAscent, bottom: base + m.actualBoundingBoxDescent, lines: Math.round(b.height / line) }; };
    const t = ink(h.querySelector('.t')), s = ink(h.querySelector('.s'));
    if (t.top < ico.top - 0.5 || s.bottom > ico.bottom + 0.5) out.push('the header leaves its icon');
    if (t.lines !== 1 || s.lines !== 1) out.push('the header wraps');
  }
  return out;
})()`);
const SIZES = [[320, 568], [360, 640], [390, 844], [430, 932], [390, 420], [568, 320], [667, 375], [844, 390], [932, 430], [744, 1133], [768, 1024], [820, 1180], [1024, 768], [1024, 1366], [1133, 744], [1180, 820], [1366, 1024]];
async function fits(name) {
  const wrong = [];
  for (const [w, h] of SIZES) { await setViewport(w, h, 1); await sleep(500); for (const p of await layout()) wrong.push(`${w}x${h} ${p}`); }
  await setViewport(390, 844); await sleep(400);
  ok(`${name} fits every size`, !wrong.length, wrong.slice(0, 5).join('; '));
}
const fades = (sel) => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}),s=getComputedStyle(e);return {up:e.classList.contains('up'),down:e.classList.contains('down'),mask:(s.maskImage||s.webkitMaskImage)!=='none',more:e.scrollHeight-e.clientHeight}})()`);
async function fadesAt(name, sel) {
  await setViewport(320, 420); await sleep(700);
  const top = await fades(sel);
  await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.scrollTop=Math.round((e.scrollHeight-e.clientHeight)/2);return true})()`); await sleep(200);
  const mid = await fades(sel);
  await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.scrollTop=e.scrollHeight;return true})()`); await sleep(200);
  const end = await fades(sel);
  ok(`${name} fades only where more of it waits`, top.more > 4 && !top.up && top.down && top.mask && mid.up && mid.down && mid.mask && end.up && !end.down && end.mask, JSON.stringify([top, mid, end]));
  await setViewport(390, 844); await sleep(600);
}

async function main() {
  if (process.env.WIDE_SHOTS) await mkdir(process.env.WIDE_SHOTS, { recursive: true });
  if (!hasBrowser()) { log('No Chrome or Edge found; set CHROME to a browser path.'); res.failed++; res.failures.push('no browser'); return; }
  quantum = await startQuantum();
  relay = await startRelay({ port: 0, quantum: { api: quantum.api, site: quantum.site }, limits: { rateMax: 1000 } });
  origin = relay.url; quantum.serves(origin); process.env.VAULT_REMOTE_ORIGIN = origin;
  service = await startService({ home, idleMs: 60 * 60000, presenceMs: 1e12, remote: { origin, pollMs: 250, pingMs: 3000, computer: COMPUTER } });
  ui = await as('vault-app'); const cli = await as('vault-cli'); agent = await as('e2e-agent', 'agent');
  await ui.create(password); await cli.apps.allow('e2e-agent', { masterPassword: password });
  const env = newEntry('env'); env.title = 'e2e-project'; env.fields = [{ id: 'E2E_VALUE', name: '', value: 'synthetic', secret: true }]; await ui.entries.save(env, 0);
  await launchChrome({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: RELAY });
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `window.addEventListener('beforeinstallprompt', (e) => { if (!e.__test) e.stopImmediatePropagation(); }, true);` });

  await runCase('1 the code, checked again after the screen was left', async () => {
    await navigate(origin + '/'); await waitScreen('screen-welcome', 10000); await fits('Welcome');
    await click('signin'); await waitScreen('screen-pair', 15000); await fits('Pair');
    const note = () => textOf('code-note'), boxes = () => evaluate(`[...document.querySelectorAll('.field')].every((f)=>!f.readOnly)`);
    // A computer that never answers, then the screen is left and opened again with the right code.
    await evaluate('window.__mute = true');
    await setCode(fake());
    ok('a full code is being checked', !!(await waitFor(async () => /Checking/.test((await note()) || ''), 3000, 50)), await note());
    ok('and its boxes wait', !(await boxes()));
    await click('pair-back'); await waitScreen('screen-settings', 5000);
    await click('settings-pair'); await waitScreen('screen-pair', 5000);
    ok('the screen opened again is clean and takes a code', (await boxes()) && !(await visible('code-note')));
    await evaluate('window.__mute = false');
    const first = await ui.remote.pairStart();
    let sent = await evaluate('window.__pakes');
    await setCode(first.code.replace(/-/g, ''));
    ok('the new code is sent and gets its own answer', !!(await waitScreen('screen-confirm', 20000)), `${await screen()} ${await note()}`);
    ok('once', (await evaluate('window.__pakes')) === sent + 1);
    await fits('Confirm');
    await click('confirm-back').catch(() => undefined); await reload(); await waitScreen('screen-pair', 10000);
    // A wrong one: said once, not sent again by Enter; it takes a change of the code.
    const second = await ui.remote.pairStart(), right = second.code.replace(/-/g, '');
    const wrong = right.slice(0, 11) + (right[11] === '0' ? '1' : '0');
    await setCode(wrong);
    ok('a wrong code says so', !!(await waitFor(async () => /not valid|expired|wrong/i.test((await note()) || ''), 30000, 100)), await note());
    sent = await evaluate('window.__pakes');
    await evaluate(`document.querySelector('[data-testid="code-3"]').focus()`); await press('Enter', 'Enter', 13); await sleep(1200);
    ok('and is not sent again', (await evaluate('window.__pakes')) === sent && !/Checking/.test((await note()) || ''));
    // A new code typed over it: its first box is never sent with the rest of the old one, which would make the computer drop the new code.
    const next = (await ui.remote.pairStart()).code.replace(/-/g, '');
    await evaluate(`(()=>{const f=document.querySelector('[data-testid="code-1"]');f.focus();f.select();return true})()`);
    for (const ch of next) await cdp('Input.insertText', { text: ch });
    ok('a new code typed over a refused one is sent whole, once, and is right', !!(await waitScreen('screen-confirm', 20000)) && (await evaluate('window.__pakes')) === sent + 1, `${await screen()} ${(await evaluate('window.__pakes')) - sent}`);
    await reload(); await waitScreen('screen-pair', 10000);
    // The same code typed again while its first check still runs waits for that one, as the computer takes a code once.
    const third = (await ui.remote.pairStart()).code.replace(/-/g, '');
    await evaluate('window.__mute = true'); sent = await evaluate('window.__pakes');
    await setCode(third); await sleep(600);
    await click('pair-back'); await waitScreen('screen-settings', 5000); await click('settings-pair'); await waitScreen('screen-pair', 5000);
    await setCode(third); await sleep(800);
    ok('a code typed again is not sent twice', (await evaluate('window.__pakes')) === sent + 1 && /Checking/.test((await note()) || ''), await note());
    // A link opened meanwhile leads to Confirm, which works.
    const last = await ui.remote.pairStart(); secrets.add(new URL(last.link).hash.slice(3).split('.')[1]);
    await evaluate(`location.hash = ${JSON.stringify(new URL(last.link).hash)}`);
    ok('a link opened while a code is checked leads to Confirm', !!(await waitScreen('screen-confirm', 5000)));
    ok('whose button can be pressed', !(await evaluate(`document.querySelector('[data-testid="confirm"]').disabled`)));
    await evaluate('window.__mute = false');
    await click('confirm');
    ok('and pairs', !!(await waitScreen('screen-paired', 20000)));
  });

  await runCase('2 the paired screen and Settings', async () => {
    await sleep(1500);
    ok('a phone that cannot unlock is told so once, in short', (await evaluate(`document.querySelector('[data-testid="unlock-row"]').dataset.state`)) === 'none' && !/passkey gives no key/.test(await textOf('screen-paired')) && /Not supported/.test(await textOf('unlock-row')));
    await fits('Paired'); await fadesAt('Paired', '#screen-paired .scroll');
    await click('paired-done'); await waitScreen('screen-list', 8000); await tab('settings'); await waitScreen('screen-settings', 5000);
    ok('Settings too', !/passkey gives no key/.test(await textOf('screen-settings')) && /Not supported/.test(await textOf('screen-settings')));
    await fits('Settings'); await fadesAt('Settings', '#screen-settings .scroll');
    await evaluate(`(document.querySelector('[data-testid="computer-options"]').focus(), document.querySelector('[data-testid="computer-options"]').click(), true)`); await waitFor(() => exists('sheet-device'), 3000, 50); await sleep(400);
    ok('the computer says why', /passkey gives no key/.test(await textOf('sheet-device')));
    ok('what is under a sheet takes no focus', await evaluate(`document.getElementById('root').inert && document.querySelector('#layer').contains(document.activeElement)`));
    await fits('The computer\'s sheet');
    // The screen under it is drawn again (at another width) and the way back is still found.
    await press('Escape', 'Escape', 27); await waitFor(async () => !(await exists('sheet-device')), 3000, 50);
    ok('Escape closes it and gives the focus back to its button', (await focusedOn()) === 'computer-options', await focusedOn());
    // The browser offers to install: its row, and its sheet, drawn again with the focus where it was.
    const offer = `(() => { const e = new Event('beforeinstallprompt', { cancelable: true }); e.__test = true; window.dispatchEvent(e); return true; })()`;
    await evaluate(offer); await waitFor(() => exists('install-row'), 3000, 50); await click('install-row'); await waitFor(() => exists('sheet-install'), 3000, 50);
    await fits('The install sheet');
    await evaluate(`document.querySelector('[data-testid="sheet-close"]').focus()`); await evaluate(offer);
    ok('a sheet drawn again keeps the focus', (await focusedOn()) === 'sheet-close', await focusedOn());
    await press('Escape', 'Escape', 27); await waitFor(async () => !(await exists('sheet-install')), 3000, 50);
    // Notifications refused by the person: said, with no switch that does nothing.
    const { identifier } = await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(Notification,'permission',{get:()=>'denied',configurable:true})` });
    await reload(); await waitScreen('screen-list', 10000); await tab('settings'); await waitScreen('screen-settings', 5000);
    ok('refused notifications are said, with no switch', (await evaluate(`document.querySelector('[data-testid="notify"]').dataset.state`)) === 'blocked' && !(await exists('notify-toggle')) && /Blocked/i.test(await textOf('notify')), await textOf('notify'));
    await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    await reload(); await waitScreen('screen-list', 10000);
  });

  await runCase('3 a tap on its way when the list of all changes', async () => {
    await fits('The empty list'); await toList();
    const run = await submitRun(); await pendingIs(1); await toList();
    const a = await signing('Alpha'), b = await signing('Beta'), c = await signing('Gamma'); await pendingIs(4); await toList();
    await fits('The list'); await toList();
    await click('resolve-all'); await waitScreen('screen-focus', 5000); await fits('One of four'); await sleep(700);
    await click('view-all');
    ok('View all opens', !!(await waitScreen('screen-review', 3000)));
    await fits('The list of all');
    // A request that ends elsewhere moves the rows under Reject all: a tap right then is not meant for what is left.
    const tap = tapWhen('review-reject', 'document.querySelectorAll(\'[data-testid="review-item"]\').length === 3');
    await ui.prompts.dismiss(a.id);
    ok('Reject all was tapped the moment one left', await tap);
    await sleep(1500);
    ok('and nothing was rejected', [b, c].every((m) => asked(m.id) !== 'cancelled') && (await status(run.id)) === 'pending', `${asked(b.id)} ${await status(run.id)}`);
    await click('review-reject');
    ok('and a later Reject all rejects every one', !!(await waitFor(async () => [b, c].every((m) => asked(m.id) === 'cancelled') && (await status(run.id)) === 'rejected', 20000, 200)));
    await pendingIs(0);
  });

  await runCase('4 the keyboard and the screen reader', async () => {
    await empty();
    const said = () => evaluate(`document.getElementById('say').textContent`);
    const a = await submitRun(); await waitScreen('screen-focus', 20000);
    ok('a request that opens by itself is announced', /Run/.test(await said()), await said());
    await click('back'); await waitScreen('screen-list', 5000);
    await evaluate(`document.querySelector('[data-testid="request-row"]').focus()`);
    const b = await submitRun(); await pendingIs(2); await sleep(500);
    ok('a row keeps the focus when another request arrives', await evaluate(`document.activeElement?.dataset?.id === ${JSON.stringify(a.id)}`), await focusedOn());
    await tab('history'); await waitScreen('screen-history', 5000); await fits('History');
    await evaluate(`document.querySelector('[data-testid="filter-all"]').focus()`); await press('Enter', 'Enter', 13); await sleep(300);
    ok('so does a filter that was pressed', (await focusedOn()) === 'filter-all', await focusedOn());
    await tab('requests'); await waitScreen('screen-list', 5000);
    await evaluate(`document.querySelector('[data-testid="request-row"][data-id="${a.id}"]').click()`); await waitScreen('screen-focus', 5000); await fits('A request'); ok('it is still the same one', await evaluate(`document.querySelector('[data-testid="request-title"]') !== null`) && (await screen()) === 'screen-focus');
    // The last size measured redrew the page: a tap right after a turn is not an answer.
    await sleep(700);
    await click('deny'); await waitScreen('screen-result', 20000);
    ok('a result is announced', /^Rejected/.test(await said()), await said());
    // The time is up on the phone, and its once-a-moment look has not come yet: a tap in between does not answer.
    await waitScreen('screen-focus', 8000); await sleep(900);
    await evaluate(`(() => { const real = Date.now; Date.now = () => real() + 16 * 60000; document.querySelector('[data-testid="deny"]').click(); return true; })()`);
    ok('an expired request says so', !!(await waitFor(async () => /Expired/.test((await textOf('result')) || ''), 3000, 50)), await textOf('result'));
    await sleep(1200);
    ok('and was not answered', (await status(b.id)) === 'pending', await status(b.id));
    await ui.runs.reject(b.id); await reload(); await waitScreen('screen-list', 10000); await pendingIs(0);
    await setViewport(1024, 768); await sleep(800);
    await evaluate('document.activeElement?.blur?.()'); await press('Tab', 'Tab', 9);
    ok('on a tablet the sections come first', (await focusedOn()) === 'tab-requests', await focusedOn());
    await setViewport(390, 844); await sleep(600);
  });

  // The sizes of tablets and of phones on their side: two columns, a rail, and nothing left as a phone column in the middle.
  const WIDE = [[744, 1133], [820, 1180], [1024, 1366], [1133, 744], [1180, 820], [1366, 1024]], LOW = [[667, 375], [844, 390], [932, 430]];
  const SHOTS = process.env.WIDE_SHOTS;
  const snap = async (name) => { if (!SHOTS) return; const { data } = await cdp('Page.captureScreenshot', { format: 'png' }); await writeFile(join(SHOTS, name + '.png'), Buffer.from(data, 'base64')); };
  const geometry = () => evaluate(`(()=>{const W=innerWidth,H=innerHeight,b=document.body.classList,rail=document.querySelector('.dock'),rr=rail?.getBoundingClientRect();
    const app=document.getElementById('app').getBoundingClientRect(),screen=document.querySelector('#root>.screen, #root>.tab2').getBoundingClientRect();
    const seen=(id)=>{const e=document.querySelector('#root [data-testid="'+id+'"]');if(!e)return null;const r=e.getBoundingClientRect();return r.top>=-0.5&&r.bottom<=H+0.5&&r.left>=-0.5&&r.right<=W+0.5};
    const first=document.querySelector('#root button');
    return {wide:b.contains('wide'),low:b.contains('low'),app:Math.round(app.width),screen:Math.round(screen.width),W,rail:rr?Math.round(rr.width):0,left:rr?Math.round(rr.left):-1,tabsFirst:!rail||first.closest('.dock')!==null,
      split:!!document.querySelector('.tab2'),approve:seen('approve')??seen('review-approve'),deny:seen('deny')??seen('review-reject'),resolve:!!document.querySelector('[data-testid="resolve-all"]'),two:getComputedStyle(document.querySelector('.cols')||document.body).columnCount}})()`);
  // Lying down: the time sits inside the large ring without touching it, what is asked is at its right, and the buttons are 60 px high.
  async function clock(bad, what) {
    const c = await evaluate(`(()=>{const q=(s)=>document.querySelector('#screen-focus '+s);const ring=q('.hero .ring').getBoundingClientRect(),tmr=q('.hero .tmr');const range=document.createRange();range.selectNodeContents([...tmr.childNodes].find((n)=>n.nodeType===3));const t=range.getBoundingClientRect();
      return {ring:ring.width,right:ring.right,title:q('h1').getBoundingClientRect().x,dx:Math.abs(t.x+t.width/2-ring.x-ring.width/2),dy:Math.abs(t.y+t.height/2-ring.y-ring.height/2),corner:Math.hypot(t.width/2,t.height*.36),text:tmr.textContent,buttons:[...document.querySelectorAll('#screen-focus .fb2 .btn')].map((b)=>Math.round(b.getBoundingClientRect().height))}})()`);
    // the stroke ends about 6/88 of the ring inside its box
    bad(c.ring >= 160 && c.title >= c.right && c.dx < 4 && c.dy < 6 && c.corner < c.ring * (1 / 2 - 6 / 88) && c.buttons.every((h) => h === 60), `${what} clock ${JSON.stringify(c)}`);
  }
  async function wideAt(lang) {
    const es = lang === 'es';
    const { identifier } = es ? await cdp('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(Navigator.prototype,'language',{get:()=>'es-AR'});Object.defineProperty(Navigator.prototype,'languages',{get:()=>['es-AR','es']})" }) : {};
    await empty(); await setViewport(390, 844); await reload(); await waitScreen('screen-list', 10000);
    const run = await submitRun([[process.execPath, '-e', ''], [process.execPath, '-e', '0']]), made = [await signing('Wide one'), await signing('Wide two')];
    await pendingIs(3); await toList();
    const wrong = [];
    for (const [w, h] of [...WIDE, ...LOW]) {
      const low = h <= 480, tag = `${lang} ${w}x${h}`;
      // A tablet is a touch screen; a computer's window of the same size is another thing, two columns only from 768 wide.
      await cdp('Emulation.setTouchEmulationEnabled', low ? { enabled: false } : { enabled: true, maxTouchPoints: 5 });
      await setViewport(w, h, 1, [w, h]); await sleep(900);
      const bad = (cond, what) => { if (!cond) wrong.push(tag + ' ' + what); };
      const look = async (name) => { for (const p of await layout()) wrong.push(`${tag} ${name}: ${p}`); await snap(`${name}-${w}x${h}-${lang}`); const g = await geometry(); bad(g.wide === !low && g.low === low, name + ' layout ' + JSON.stringify(g)); bad(g.app === w, name + ' is a column in the middle'); if (g.rail) { bad(g.left === 0 && g.tabsFirst, name + ' rail'); bad(g.screen >= w - g.rail - 2, name + ' does not use the width ' + g.screen); } return g; };
      if (low) {
        await toList(); let g = await look('list'); bad(g.rail > 0 && !g.split, 'no rail or split on a low screen'); bad(g.resolve, 'no Resolve all');
        await click('resolve-all'); await waitScreen('screen-focus', 5000); await sleep(800); g = await look('request'); bad(g.approve === true && g.deny === true, 'the buttons of a request are not all seen');
        await clock(bad, '');
        // An hour or more is longer and still stays inside the ring.
        const until = await evaluate(`(()=>{const e=document.querySelector('[data-testid="request-expiry"]'),was=e.dataset.left;e.dataset.left=Date.now()+3872000;return was})()`);
        await sleep(1200); await clock(bad, 'an hour'); await snap(`request-hour-${w}x${h}-${lang}`);
        await evaluate(`(()=>{document.querySelector('[data-testid="request-expiry"]').dataset.left='${until}';return true})()`);
        await click('view-all'); await waitScreen('screen-review', 5000); await sleep(700); g = await look('review'); bad(g.approve === true && g.deny === true, 'the buttons of the list are not all seen');
        await click('review-back'); await toList();
      } else {
        let g = await look('split'); bad(g.split && !g.resolve, 'list and request side by side, no Resolve all'); bad(g.approve === true && g.deny === true, 'the buttons of a request are not all seen');
        await sleep(700); await click('view-all'); await waitScreen('screen-review', 5000); await sleep(700); g = await look('review');
        bad(g.split && (await exists('review-back')), 'View all does not keep the list at the left with a way back'); bad(g.approve === true && g.deny === true, 'the buttons of the list are not all seen');
        await click('review-back'); await sleep(700);
      }
      for (const [name, id] of [['history', 'history'], ['settings', 'settings']]) {
        await tab(name); await waitScreen('screen-' + id, 5000); await sleep(600);
        const g = await look(name); if (!low) bad(g.two === (w >= 1000 ? '2' : 'auto') || (name === 'history' && g.two === 'auto'), name + ' columns ' + g.two);
      }
      await tab('requests'); await sleep(500);
    }
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: false }); await setViewport(390, 844); await sleep(600);
    ok(`tablets and phones on their side (${lang})`, !wrong.length, wrong.slice(0, 8).join('; '));
    for (const m of made) await ui.prompts.dismiss(m.id).catch(() => undefined);
    await ui.runs.reject(run.id).catch(() => undefined); await pendingIs(0); await toList();
    if (es) { await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier }); await reload(); await waitScreen('screen-list', 10000); }
  }
  await runCase('4b tablets and phones on their side', async () => { await wideAt('en'); await wideAt('es'); });

  await runCase('4c turned in the middle of something', async () => {
    await empty();
    // A code half typed.
    await tab('settings'); await waitScreen('screen-settings', 5000); await click('settings-pair'); await waitScreen('screen-pair', 5000);
    await evaluate(`document.querySelector('[data-testid="code-1"]').focus()`);
    for (const ch of 'AB12CD') await cdp('Input.insertText', { text: ch });
    const code = () => evaluate(`[...document.querySelectorAll('.field')].map((f)=>f.value).join('')`);
    for (const [w, h] of [[844, 390], [1180, 820], [390, 844]]) { await setViewport(w, h); await sleep(700); ok(`the code typed is still there at ${w}x${h}`, (await code()) === 'AB12CD', await code()); }
    await click('pair-back'); await waitScreen('screen-settings', 5000);
    // A sheet open.
    await click('computer-options'); await waitFor(() => exists('sheet-device'), 3000, 50);
    for (const [w, h] of [[844, 390], [1180, 820], [390, 844]]) { await setViewport(w, h); await sleep(700); ok(`the sheet stays open at ${w}x${h}`, await exists('sheet-device')); }
    await click('sheet-close'); await tab('requests'); await waitScreen('screen-list', 5000);
    // A request half read: turning it starts the reading again from the top and approves nothing.
    // Ten commands is the most a run takes: each is long enough for the card not to fit any of the sizes below.
    const long = await submitRun(Array.from({ length: 10 }, (_, i) => [process.execPath, '-e', '', `${i} ${'long argument '.repeat(40)}`]));
    await waitScreen('screen-focus', 20000); await sleep(900);
    await evaluate(`(()=>{const f=document.querySelector('[data-testid="request-scroll"]');f.scrollTop=120;return true})()`);
    for (const [w, h] of [[1180, 820], [844, 390], [390, 844]]) {
      await setViewport(w, h); await sleep(900);
      // On a tablet the request is the right pane of the two, so the screen is the pair of them.
      ok(`the same request at ${w}x${h}, not approvable before its end`, (await screen()) === (w === 1180 ? 'screen-tablet' : 'screen-focus') && (await exists('screen-focus')) && (await evaluate(`document.querySelector('[data-testid="approve"]').disabled`)) === true, await screen());
    }
    // An approval on its way.
    await evaluate(`(()=>{const f=document.querySelector('[data-testid="request-scroll"]');f.scrollTop=f.scrollHeight;return true})()`); await sleep(900);
    await click('approve'); await setViewport(1180, 820); await sleep(300); await setViewport(844, 390);
    ok('an approval on its way ends the same after turns', !!(await waitFor(async () => (await status(long.id)) !== 'pending', 20000, 200)), await status(long.id));
    await setViewport(390, 844); await sleep(600); await empty();
    // A keyboard on a tablet takes height from the window and changes nothing.
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await setViewport(820, 1180, 2, [820, 1180]); await sleep(700);
    await setViewport(820, 420, 2, [820, 1180]); await sleep(700);
    ok('a tablet with its keyboard up is laid out as a tablet', await evaluate(`document.body.classList.contains('wide') && !document.body.classList.contains('low')`));
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: false }); await setViewport(390, 844); await sleep(600);
  });

  await runCase('4d installed is the same page, and the icons are opaque', async () => {
    const man = await evaluate(`fetch('/manifest.webmanifest').then((r)=>r.json())`);
    ok('the installed app is not held upright', man.orientation === 'any', man.orientation);
    await setViewport(1180, 820); await sleep(700);
    const shape = () => evaluate(`JSON.stringify([document.body.className, document.getElementById('app').getBoundingClientRect().width, !!document.querySelector('.tab2')])`);
    const browser = await shape();
    // The browser cannot be told to emulate `display-mode`: the page is told instead, from its start, as an installed one is.
    const installed = await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {} } : real(q)); })()` });
    await reload(); await waitScreen('screen-list', 10000); await sleep(800);
    const emulated = await evaluate(`matchMedia('(display-mode: standalone)').matches && ![...document.styleSheets].some((s) => [...s.cssRules].some((r) => String(r.conditionText).includes('display-mode')))`);
    ok('standalone lays out as the browser does', emulated && (await shape()) === browser, `${emulated} ${await shape()} ${browser}`);
    await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: installed.identifier });
    // Safe areas: a notch at either side is left free. Skipped, and said, where the browser cannot emulate it.
    try {
      await cdp('Emulation.setSafeAreaInsetsOverride', { insets: { left: 47, right: 47, bottom: 21, top: 0 } });
      await setViewport(844, 390); await reload(); await waitScreen('screen-list', 10000); await sleep(800);
      const at = await evaluate(`(()=>{const d=document.querySelector('.dk').getBoundingClientRect(),h=document.querySelector('.top2 h1').getBoundingClientRect(),r=document.querySelector('.dv')?.getBoundingClientRect();return {dock:d.left,title:h.left,right:r?innerWidth-r.right:47}})()`);
      ok('the notch is left free at both sides', at.dock >= 47 && at.title >= 47 && at.right >= 47, JSON.stringify(at));
      await cdp('Emulation.setSafeAreaInsetsOverride', { insets: {} });
    } catch (e) { log(`safe areas NOT tested: ${e.message}`); }
    await setViewport(390, 844); await reload(); await waitScreen('screen-list', 10000);
    const clear = await evaluate(`(async()=>{const links=[...document.querySelectorAll('link[rel*="icon"]')].map((l)=>l.getAttribute('href')).concat('/favicon.ico');const out=[];
      for(const href of links){const r=await fetch(href);if(!r.ok){out.push(href+' '+r.status);continue}const img=await createImageBitmap(await r.blob());const c=new OffscreenCanvas(img.width,img.height),x=c.getContext('2d');x.drawImage(img,0,0);const d=x.getImageData(0,0,img.width,img.height).data;let n=0;for(let i=3;i<d.length;i+=4)if(d[i]<255)n++;if(n)out.push(href+' has '+n+' pixels that are not opaque')}return {links,out}})()`);
    ok('every icon the page links is opaque, favicon.ico included', clear.out.length === 0 && clear.links.length === 3, JSON.stringify(clear));
  });

  await runCase('5 double tap', async () => {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await reload(); await waitScreen('screen-list', 10000); await sleep(800);
    for (let i = 0; i < 2; i++) { await cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: 400 }] }); await sleep(30); await cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(70); }
    await sleep(700);
    ok('does not zoom', (await evaluate('visualViewport.scale')) === 1, String(await evaluate('visualViewport.scale')));
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: false }); await setViewport(390, 844); await reload(); await waitScreen('screen-list', 10000);
  });

  await runCase('6 the camera taken away', async () => {
    await tab('settings'); await waitScreen('screen-settings', 5000); await click('settings-pair'); await waitScreen('screen-pair', 5000);
    await click('pair-scan');
    ok('the camera opens', !!(await waitFor(() => evaluate(`!!document.querySelector('[data-testid="scan-video"]').srcObject`), 8000, 100)));
    const track = `window.__track`;
    await evaluate(`(${track} = document.querySelector('[data-testid="scan-video"]').srcObject.getTracks()[0], ${track}.dispatchEvent(new Event('ended')), true)`); await sleep(200);
    ok('the card says it is unavailable, to a screen reader too', (await textOf('scan-note')) === 'Camera unavailable' && (await evaluate(`document.querySelector('[data-testid="pair-scan"]').getAttribute('aria-label')`)) === 'Camera unavailable');
    ok('and nothing is left open', (await evaluate(`${track}.readyState`)) === 'ended' && (await evaluate(`document.querySelector('[data-testid="scan-video"]').srcObject`)) === null);
  });

  await runCase('7 console is clean', async () => {
    const bad = consoleLog.filter((e) => e.level === 'error' && !/Failed to load resource/.test(e.text));
    ok('no errors or CSP violations', bad.length === 0, JSON.stringify(bad.slice(0, 4)));
  });
}

try { await main(); }
catch (error) { log(`fatal: ${error?.message ?? error}`); res.failed++; res.failures.push('fatal'); }
finally {
  await closeBrowser();
  for (const api of clients) await api.close().catch(() => undefined);
  await service?.shutdown().catch(() => undefined);
  await relay?.close(); await quantum?.close?.();
  await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
}
log(`\n${res.passed} passed, ${res.failed} failed`);
if (res.failures.length) log(res.failures.join('\n'));
process.exit(res.failed ? 1 : 0);
