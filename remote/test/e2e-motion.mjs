// The phone app's motion, stepped frame by frame: the animations are paused and set to the time wanted, never waited for by the clock.
// Frame 0 is the state right after the change, then 16 ms, the middle, a millisecond before the end, and rest. Each motion also runs once in real time.
// Usage: node remote/test/e2e-motion.mjs (MOTION_SHOTS=<folder> saves a strip of the five frames of each; MOTION_ONLY=again runs only the section tapped again)
import '../../test/guard.mjs';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { newEntry } from 'vault-core';
import {
  ROOT, log, sleep, waitFor, ok, runCase, res, launchChrome, closeBrowser, hasBrowser, navigate, evaluate,
  click, exists, screen, waitScreen, setCode, consoleLog, cdp, setViewport,
} from './harness.mjs';
import { startQuantum } from './quantum-fake.mjs';

const imp = (p) => import(pathToFileURL(join(ROOT, '..', p)).href);
const { startRelay } = await imp('remote/relay/mock.mjs');
const { startService } = await imp('packages/service/src/server.ts');
const { connect } = await imp('packages/client/dist/index.js');
const password = randomBytes(30).toString('base64');
const scratch = await mkdtemp(join(resolve(tmpdir()), 'remote-motion-e2e-'));
const home = join(scratch, 'home');
const clients = [];
let relay, service, quantum, ui, agent;
const SHOTS = process.env.MOTION_SHOTS;
const strips = [], lines = [];
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (id, kind = 'cosmic') => { const api = await connect({ home, app: { id, name: `E2E ${id}`, kind }, tokens: tokens() }); clients.push(api); return api; };

// What is drawn now: the screen that comes, the one that leaves, and where the named parts are.
const PROBE = `(() => {
  const seen = (e) => { if (!e) return null; const s = getComputedStyle(e), r = e.getBoundingClientRect(); return { id: e.dataset.testid || '', o: Number(s.opacity), x: r.x, y: r.y, w: r.width, h: r.height, t: s.transform }; };
  // A leaving copy of the two panes is not where the screen that comes is.
  const side = [...document.querySelectorAll('.pane.r')].find((e) => !e.closest('[aria-hidden="true"]'));
  const host = side || document.getElementById('root');
  const screens = [...host.children].filter((e) => e.classList.contains('screen') || e.classList.contains('tab2'));
  const now = screens.find((e) => e.getAttribute('aria-hidden') !== 'true'), gone = screens.find((e) => e.getAttribute('aria-hidden') === 'true');
  return { now: seen(now), gone: seen(gone), ghosts: document.querySelectorAll('#root [aria-hidden="true"].screen, #root [aria-hidden="true"].rq, #layer [data-leaving]').length,
    parts: [...(now?.querySelectorAll('h1, .btn, .rq, .dk, .bar b') || [])].map(seen), focus: document.activeElement?.dataset?.testid || document.activeElement?.tagName };
})()`;
const FINITE = `document.getAnimations().filter((a) => !(a instanceof CSSTransition) && a.effect.getComputedTiming().endTime !== Infinity && !a.effect.target?.closest?.('.auto, .spin'))`;
const probe = () => evaluate(PROBE);
/** Does `action` and, before any time passes, pauses everything it started; returns what they animate and for how long. */
const freeze = (action) => evaluate(`(() => { ${action}; const all = ${FINITE}; for (const a of all) { a.pause(); a.currentTime = 0; }
  window.__frozen = all; return all.map((a) => ({ end: a.effect.getComputedTiming().endTime, keys: [...new Set(a.effect.getKeyframes().flatMap((k) => Object.keys(k)))].filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)) })); })()`);
const at = (ms) => evaluate(`(window.__frozen.forEach((a) => { a.currentTime = Math.min(${ms}, a.effect.getComputedTiming().endTime); }), true)`);
const rest = async () => { await evaluate(`(window.__frozen.forEach((a) => a.finish()), true)`); await sleep(120); };
const grab = async () => (await cdp('Page.captureScreenshot', { format: 'png' })).data;
const near = (a, b) => !!a && !!b && ['x', 'y', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) < 0.5) && Math.abs(a.o - b.o) < 0.06;

/** The five frames of what `action` sets moving, with what every motion has to keep. */
async function frames(name, action, { longest = 240, moves = true } = {}) {
  const made = await freeze(action);
  const duration = Math.max(0, ...made.map((a) => a.end));
  const wrong = [];
  if (moves && !made.length) wrong.push('nothing moves');
  for (const a of made) for (const k of a.keys) if (!['transform', 'opacity'].includes(k)) wrong.push(`animates ${k}`);
  if (duration > longest + 1) wrong.push(`lasts ${duration} ms`);
  const shots = [], seen = [];
  for (const t of [0, 16, duration / 2, Math.max(0, duration - 1)]) { await at(t); seen.push(await probe()); shots.push(await grab()); }
  await rest(); seen.push(await probe()); shots.push(await grab());
  const [first, , , last, end] = seen;
  if (moves && shots[0] === shots[4]) wrong.push('frame 0 is already the end');
  seen.forEach((f, i) => { if (!((f.now && f.now.o > 0.05) || (f.gone && f.gone.o > 0.05))) wrong.push(`frame ${i} is empty`); });
  if (end.ghosts) wrong.push(`${end.ghosts} copies left in the page`);
  if (first.parts.length && last.parts.length === end.parts.length && !last.parts.every((p, i) => near(p, end.parts[i]))) wrong.push('it jumps from the last frame to rest');
  strips.push({ name, shots });
  lines.push(`${name}: ${made.length} animations, ${Math.round(duration)} ms${wrong.length ? `, ${wrong.join(', ')}` : ''}`);
  ok(name, !wrong.length, wrong.join('; '));
  return { duration, first, end };
}
/** The same in real time: what each painted frame showed, the first one included. */
async function live(name, action) {
  // An answer changes the screen only once the computer replies, so the frames are read until 420 ms after the screen changed, however long the reply takes.
  const from = (await probe()).now?.id;
  const got = await evaluate(`new Promise((res) => { ${action}; const out = []; const t0 = performance.now(); let turned = 0; const tick = () => { const f = (${PROBE}); out.push(f); if (!turned && f.now && f.now.id !== ${JSON.stringify(from)}) turned = performance.now(); if (turned ? performance.now() - turned < 420 : performance.now() - t0 < 10000) requestAnimationFrame(tick); else res(out); }; requestAnimationFrame(tick); })`);
  const end = got[got.length - 1], wrong = [];
  if (got.some((f) => !((f.now && f.now.o > 0.02) || (f.gone && f.gone.o > 0.02)))) wrong.push('an empty frame');
  if (end.ghosts) wrong.push('a copy left in the page');
  // What has to move is the first frame that shows the other screen.
  const changed = got.findIndex((f) => f.now && f.now.id !== from), first = got[Math.max(0, changed)];
  if (changed < 0) wrong.push('the screen never changed');
  else if (end.now && JSON.stringify(first.now) === JSON.stringify(end.now) && !first.gone) wrong.push('the first painted frame is the end');
  ok(`${name}, in real time (${got.length} frames)`, !wrong.length, wrong.join('; '));
}
const press = (id) => `document.querySelector('[data-testid="${id}"]').click()`;
const settle = () => sleep(1000);
const SIZES = [[390, 844, 'phone'], [844, 390, 'low'], [744, 1133, 'small tablet upright'], [1180, 820, 'tablet'], [1440, 900, 'computer']];
/** What is drawn, element by element: where it is, how opaque it is and what it says, without the time a request has left, which goes on counting. */
const DRAWN = `(() => [...document.querySelectorAll('#root *')].filter((e) => !e.closest('[data-exp]')).map((e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return [e.tagName, r.x, r.y, r.width, r.height, s.opacity, s.transform, s.color, s.visibility, e.children.length ? '' : e.textContent].join(' '); }))()`;
/** A section tapped while it is already on screen: nothing moves, and the first frame is the one that was there. */
async function again(name, tab, n = 0) {
  await click(tab); await settle();
  const ready = await evaluate(`document.querySelector('.dk.on')?.dataset.testid === '${tab}' && window.__vaultTest.state.pending === ${n}`);
  const list = tab !== 'tab-requests' || await evaluate(n ? `document.querySelectorAll('[data-testid="request-row"]').length === ${n}` : `!!document.querySelector('#screen-list .emptyin')`);
  if (!ready || !list) throw new Error(`${name}: expected ${tab} with ${n} requests`);
  const before = await evaluate(DRAWN), made = await freeze(press(tab)), after = await evaluate(DRAWN);
  await rest(); await settle();
  const other = before.length === after.length ? before.findIndex((line, i) => line !== after[i]) : 0;
  ok(`${name}: ${tab} tapped again moves nothing`, !made.length && other < 0, `${made.length} animations${other < 0 ? '' : `; ${before[other]} -> ${after[other]}`}`);
}

async function main() {
  if (!hasBrowser()) { log('No Chrome or Edge found.'); res.failed++; return; }
  if (SHOTS) await mkdir(SHOTS, { recursive: true });
  quantum = await startQuantum();
  relay = await startRelay({ port: 0, quantum: { api: quantum.api, site: quantum.site }, limits: { rateMax: 1000 } });
  const origin = relay.url; quantum.serves(origin); process.env.VAULT_REMOTE_ORIGIN = origin;
  service = await startService({ home, idleMs: 60 * 60000, presenceMs: 1e12, remote: { origin, pollMs: 250, pingMs: 3000, computer: 'Studio' } });
  ui = await as('vault-app'); const cli = await as('vault-cli'); agent = await as('e2e-agent', 'agent');
  await ui.create(password); await cli.apps.allow('e2e-agent', { masterPassword: password });
  const env = newEntry('env'); env.title = 'shop'; env.fields = [{ id: 'E2E_VALUE', name: '', value: 'synthetic', secret: true }]; await ui.entries.save(env, 0);
  await launchChrome();
  await navigate(origin + '/'); await waitScreen('screen-welcome', 10000); await click('signin'); await waitScreen('screen-pair', 15000);
  await setCode((await ui.remote.pairStart()).code.replace(/-/g, '')); await waitScreen('screen-confirm', 20000); await click('confirm'); await waitScreen('screen-paired', 20000);
  await click('paired-done'); await waitScreen('screen-list', 8000);
  const run = () => agent.runs.submit({ project: 'shop', commands: [[process.execPath, '-e', '']], cwd: scratch, env: {} });
  const pending = (n) => waitFor(() => evaluate(`window.__vaultTest.state.pending === ${n}`), 20000, 100);

  await runCase('a section tapped again, with no requests', async () => {
    for (const [width, height, size] of SIZES) { await setViewport(width, height); await sleep(900); for (const tab of ['tab-requests', 'tab-history', 'tab-settings']) await again(size, tab); await click('tab-requests'); await settle(); }
  });
  await runCase('a section tapped again, with two requests', async () => {
    const made = [await agent.signing.create('Again one'), await agent.signing.create('Again two')];
    if (!await pending(2)) throw new Error('Two requests never arrived');
    await settle();
    // End on the phone so the last request leaves the list without an open detail screen.
    for (const [width, height, size] of [...SIZES].reverse()) {
      await setViewport(width, height); await sleep(900);
      if (await screen() === 'screen-focus' && await exists('back')) { await click('back'); await settle(); }
      for (const tab of ['tab-history', 'tab-settings', 'tab-requests']) await again(size, tab, 2);
    }
    await evaluate(`(() => {
      const root = document.getElementById('root');
      window.__emptyFade = false;
      const observer = new MutationObserver(() => {
        const empty = root.querySelector('#screen-list .emptyin');
        if (!empty) return;
        observer.disconnect();
        window.__emptyFade = empty.getAnimations().some((a) => {
          const frames = a.effect.getKeyframes();
          return frames[0]?.opacity === '0' && frames.at(-1)?.opacity === '1';
        });
      });
      observer.observe(root, { childList: true });
    })()`);
    for (const p of made) await ui.prompts.dismiss(p.id);
    ok('the empty message fades in after the last request', await pending(0) && await evaluate('window.__emptyFade'));
    await settle();
  });
  if (process.env.MOTION_ONLY === 'again') return;
  for (const [width, height, size] of [[390, 844, 'phone'], [1180, 820, 'tablet'], [844, 390, 'low']]) {
    await runCase(`motion at ${width}x${height}`, async () => {
      await setViewport(width, height); await sleep(900);
      await agent.signing.create(`One ${size}`); await agent.signing.create(`Two ${size}`);
      const wide = size === 'tablet';
      await waitFor(async () => (await exists(wide ? 'screen-focus' : 'screen-list')), 10000, 100); await sleep(1500);
      if (!wide) {
        // Both requests have to be on the list: an empty one is a list too, and an idle phone asks for news only now and then.
        await waitFor(async () => { if (await screen() === 'screen-focus') { await click('back'); return false; } return exists('resolve-all'); }, 30000, 300);
        await settle();
        await frames(`${size}-list-to-request`, press('resolve-all')); await settle();
      }
      await frames(`${size}-view-all`, press('view-all')); await settle();
      await live(`${size}-view-all-back`, press('review-back')); await settle();
      await frames(`${size}-view-all-again`, press('view-all')); await settle();
      // A tick: the mark grows, nothing else moves.
      await evaluate(`${press('review-item')}`); await settle();
      await frames(`${size}-tick`, press('review-item'), { longest: 160 }); await settle();
      await frames(`${size}-view-all-close`, press('review-back')); await settle();
      // Interrupted: back again in the middle of opening. The list leaves from where it was.
      await freeze(press('view-all')); await at(120); const middle = await probe(); await settle();
      await freeze(press('review-back')); const turned = await probe();
      ok(`${size}: reversed in the middle, it goes on from there`, !!middle.now && !!turned.gone && Math.abs(middle.now.x - turned.gone.x) < 1.5, JSON.stringify([middle.now, turned.gone]));
      await rest(); await settle();
      // Reduced motion: short fades only.
      await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      const quiet = await freeze(press('view-all'));
      ok(`${size}: reduced motion keeps only a short fade`, quiet.every((a) => a.keys.every((k) => k === 'opacity') && a.end <= 160), JSON.stringify(quiet));
      await rest(); await click('review-back'); await settle();
      await cdp('Emulation.setEmulatedMedia', { features: [] });
      // The sections: the marker slides, and the dock does not blink.
      if (!wide && await screen() === 'screen-focus') { await click('back'); await settle(); }
      await frames(`${size}-to-history`, press('tab-history')); await settle();
      await live(`${size}-to-settings`, press('tab-settings')); await settle();
      await frames(`${size}-menu-sheet`, press('computer-options')); await settle();
      await frames(`${size}-sheet-close`, press('sheet-close'), { longest: 200, moves: true }); await settle();
      await click('tab-requests'); await settle();
      // A turn animates nothing.
      const turning = async () => { await setViewport(height, width); await sleep(60); const n = await evaluate(`${FINITE}.length`); await setViewport(width, height); await sleep(900); return n; };
      const turned2 = await turning();
      ok(`${size}: a turn animates nothing`, turned2 === 0, String(turned2));
      // A request that arrives, and one that ends.
      const before = await evaluate(`document.querySelectorAll('[data-testid="request-row"]').length`);
      const extra = await agent.signing.create(`Three ${size}`);
      await waitFor(async () => (await evaluate(`document.querySelectorAll('[data-testid="request-row"]').length`)) > before, 10000, 16);
      await settle();
      await ui.prompts.dismiss(extra.id); await settle();
      // Answering: the answered one gives way to the next.
      if (!wide) { await click('resolve-all'); await settle(); }
      await live(`${size}-answer`, press('deny')); await waitScreen('screen-result', 20000); await settle();
      await frames(`${size}-next-request`, press('result-done'), { longest: 240 }); await settle();
      for (const p of await ui.prompts.list()) await ui.prompts.dismiss(p.id).catch(() => undefined);
      await sleep(2500);
      if (await screen() === 'screen-result') { await click('result-done'); await settle(); }
    });
  }
  await runCase('console is clean', async () => {
    const bad = consoleLog.filter((e) => e.level === 'error' && !/Failed to load resource/.test(e.text));
    ok('no errors or CSP violations', bad.length === 0, JSON.stringify(bad.slice(0, 4)));
  });
  // The strips are put together in a page of their own, once nothing else is left to drive.
  if (SHOTS) {
    const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' }, null);
    const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true }, null);
    for (const { name, shots } of strips) {
      const { result } = await cdp('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: `(async () => { const imgs = await Promise.all(${JSON.stringify(shots)}.map(async (d) => createImageBitmap(await (await fetch('data:image/png;base64,' + d)).blob())));
        const k = Math.min(1, 360 / imgs[0].width), w = Math.round(imgs[0].width * k), h = Math.round(imgs[0].height * k), c = new OffscreenCanvas(5 * w + 32, h), x = c.getContext('2d'); x.fillStyle = '#e04a8a'; x.fillRect(0, 0, c.width, h); imgs.forEach((i, n) => x.drawImage(i, n * (w + 8), 0, w, h));
        const b = new Uint8Array(await (await c.convertToBlob()).arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(s); })()` }, sessionId);
      await writeFile(join(SHOTS, `${name}.png`), Buffer.from(result.value, 'base64'));
    }
  }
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
for (const line of lines) log(line);
log(`\n${res.passed} passed, ${res.failed} failed`);
if (res.failures.length) log(res.failures.join('\n'));
process.exit(res.failed ? 1 : 0);
