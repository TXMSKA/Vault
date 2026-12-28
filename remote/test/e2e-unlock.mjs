// End to end: unlocking a locked Vault from the phone app. The real Vault service (in-process, temporary home) + the relay mock + the phone app in headless
// Chrome or Edge, with a virtual authenticator whose passkeys give a key (PRF) and then one whose passkeys do not. Needs a built tree for packages/client/dist.
// Usage: node remote/test/e2e-unlock.mjs (E2E_SHOTS=<folder> also saves the new screens at 390x844 and 320x568, in English and in Spanish)
import '../../test/guard.mjs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { newEntry } from 'vault-core';
import {
  ROOT, log, sleep, waitFor, ok, runCase, res, b64u, unb64u, secrets, launchChrome, closeBrowser, hasBrowser, navigate, evaluate,
  click, exists, textOf, count, screen, waitScreen, consoleLog, cdp, setViewport, reload, useAuthenticator,
} from './harness.mjs';
import { startQuantum } from './quantum-fake.mjs';

const SHOTS = process.env.E2E_SHOTS;
let tongue = 'en';
async function shot(name) {
  if (!SHOTS) return;
  await sleep(400);
  for (const [width, height] of [[390, 844], [320, 568]]) {
    await setViewport(width, height); await sleep(1200);
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(SHOTS, `phone-unlock-${name}-${tongue}-${width}x${height}.png`), Buffer.from(data, 'base64'));
  }
  await setViewport(390, 844); await sleep(600);
}

const repo = join(ROOT, '..');
const imp = (p) => import(pathToFileURL(join(repo, p)).href);
const { startRelay } = await imp('remote/relay/mock.mjs');
const { deriveKeys, seal, sealUnlock } = await imp('remote/protocol/envelope.js');
const { unlockKeyBytes, importUnlockKey } = await imp('remote/protocol/unlock.js');
const { startService } = await imp('packages/service/src/server.ts');
const { connect } = await imp('packages/client/dist/index.js');

const password = randomBytes(30).toString('base64');
const scratch = await mkdtemp(join(resolve(tmpdir()), 'remote-unlock-e2e-'));
const home = join(scratch, 'home');
const clients = [];
let relay, service, quantum, ui, cli, agent, S = null, pairId = null;
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (id, kind = 'cosmic') => { const api = await connect({ home, app: { id, name: `E2E ${id}`, kind }, tokens: tokens() }); clients.push(api); return api; };

const tab = (name) => evaluate(`document.querySelector('[data-testid="tab-${name}"]').click()`);
const rowsOf = () => evaluate(`[...document.querySelectorAll('[data-testid="request-row"]')].map(e=>({id:e.dataset.id,kind:e.dataset.kind}))`);
const openKind = async (kind) => {
  if (!(await waitFor(async () => (await rowsOf()).some((r) => r.kind === kind), 20000, 200))) return false;
  await evaluate(`document.querySelector('[data-testid="request-row"][data-kind="${kind}"]').click()`);
  return !!(await waitScreen('screen-focus', 5000));
};
const resultText = () => waitFor(async () => (await screen()) === 'screen-result' && (await textOf('result')), 30000, 150);
const factOf = (label) => evaluate(`[...document.querySelectorAll('.ibf .fact')].find((e)=>e.querySelector('.l').textContent===${JSON.stringify(label)})?.querySelector('.v').textContent ?? null`);
const facts = () => evaluate(`[...document.querySelectorAll('.ibf .fact .l')].map((e)=>e.textContent).join()`);
const phones = () => ui.remote.phones();
const stateBecomes = (state) => waitFor(async () => (await phones())[0]?.unlock === state, 20000, 200);
const rowState = () => evaluate(`document.querySelector('[data-testid="unlock-row"]')?.dataset.state ?? null`);
const rowBecomes = (state) => waitFor(async () => (await rowState()) === state, 20000, 200);
const settings = async () => { await tab('settings'); await waitScreen('screen-settings', 8000); };
const list = async () => { await tab('requests'); await waitScreen('screen-list', 8000); };
const unlocked = async () => (await cli.status()).unlocked;
const submitRun = () => agent.runs.submit({ project: 'e2e-project', commands: [[process.execPath, '-e', '']], cwd: scratch, env: {} });
/** A message to the phone as the service seals it, under either key, to stand for a message the Vault never sends. */
async function toPhone(msg, under) {
  const keys = await deriveKeys(S), ctx = { pairId, encKey: keys.encKey, unlockKey: await importUnlockKey(await unlockKeyBytes(S)) };
  const body = await (under === 'U' ? sealUnlock : seal)(ctx, 'phone', msg);
  return (await fetch(`${relay.url}/api/relay.php?op=send`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Relay-Token': keys.accessToken }, body: JSON.stringify({ pairId, to: 'phone', body }) })).status;
}
const stored = () => evaluate(`new Promise((res) => { const o = indexedDB.open('vault-app', 1); o.onsuccess = () => { const g = o.result.transaction('kv').objectStore('kv').get('pairs'); g.onsuccess = () => { o.result.close(); const p = (g.result || [])[0] || {}; res({ keys: Object.keys(p).sort().join(), extractable: p.unlockKey?.extractable ?? null, noPrf: !!p.noPrf }); }; }; })`);
const forget = () => evaluate(`new Promise((res) => { const o = indexedDB.open('vault-app', 1); o.onsuccess = () => { const tx = o.result.transaction('kv', 'readwrite'), kv = tx.objectStore('kv'), g = kv.get('pairs'); g.onsuccess = () => kv.put(g.result.map(({ unlockKey, unlock, ...p }) => p), 'pairs'); tx.oncomplete = () => { o.result.close(); res(true); }; }; })`);

/** Pairs through the link and stops on the Paired screen. */
async function pair() {
  const p = await ui.remote.pairStart(), [id, secret] = new URL(p.link).hash.slice(3).split('.');
  pairId = id; S = unb64u(secret); secrets.add(secret);
  await navigate('about:blank');
  await navigate(p.link);
  if ((await waitFor(async () => ['screen-welcome', 'screen-confirm'].includes(await screen()) && screen(), 10000)) === 'screen-welcome') await click('signin');
  await waitScreen('screen-confirm', 15000);
  await click('confirm');
  ok('paired', !!(await waitScreen('screen-paired', 20000)));
  await click('paired-done');
}
async function unpair() {
  await settings(); await click('unpair'); await click('unpair-confirm');
  await waitFor(async () => !(await phones()).length, 20000, 250);
}

async function main() {
  if (!hasBrowser()) { log('No Chrome or Edge found; set CHROME to a browser path.'); res.failed++; res.failures.push('no browser'); return; }
  quantum = await startQuantum();
  relay = await startRelay({ port: 0, quantum: { api: quantum.api, site: quantum.site }, limits: { rateMax: 5000 } });
  const origin = relay.url;
  quantum.serves(origin);
  process.env.VAULT_REMOTE_ORIGIN = origin;
  service = await startService({ home, idleMs: 60 * 60000, presenceMs: 1e12, remote: { origin, pollMs: 250, pingMs: 1500, computer: 'Desk PC' } });
  ui = await as('vault-app'); cli = await as('vault-cli'); agent = await as('e2e-agent', 'agent');
  await ui.create(password);
  await cli.apps.allow('e2e-agent', { masterPassword: password });
  const env = newEntry('env'); env.title = 'e2e-project'; env.fields = [{ id: 'E2E_VALUE', name: '', value: 'synthetic', secret: true }]; await ui.entries.save(env, 0);
  await launchChrome({ prf: true });

  await runCase('1 the offer after pairing, and turning it on', async () => {
    await pair();
    ok('the install sheet first', !!(await waitFor(() => exists('sheet-install'), 5000, 100)));
    await click('sheet-close');
    ok('then Unlock Vault is offered, before notifications', !!(await waitFor(() => exists('sheet-unlock'), 5000, 100)) && !(await exists('sheet-notify')));
    const words = await evaluate(`document.querySelector('[data-testid="sheet-unlock"]').textContent`);
    ok('it names the computer and says where it is confirmed', words.includes('Use this phone to unlock Vault on Desk PC.') && words.includes('It is confirmed on the computer with the master password.'), words);
    await shot('sheet');
    ok('the computer has nothing yet', (await phones())[0].unlock === 'off');
    await click('unlock-activate');
    ok('the sheet closes once the phone has done its half', !!(await waitFor(async () => !(await exists('sheet-unlock')), 15000, 100)), await textOf('unlock-note'));
    ok('the computer holds the share and waits to be told', !!(await stateBecomes('ready')));
    const kept = await stored();
    ok('the phone keeps the unlock key where it cannot be read, and no share', kept.extractable === false && !/share/.test(kept.keys), JSON.stringify(kept));
    await waitFor(() => exists('sheet-notify'), 5000, 100);
    await click('notify-later');
    await waitFor(async () => !(await exists('sheet-notify')), 5000, 100);
    await settings();
    ok('Settings says it waits for the computer', !!(await rowBecomes('ready')), await textOf('unlock-row'));
    await shot('settings-ready');
    await ui.remote.phoneUnlock((await phones())[0].id, password);
    ok('and then that it is on', !!(await rowBecomes('on')), await textOf('unlock-row'));
    await shot('settings-on');
    await list();
  });

  await runCase('2 a locked Vault is unlocked from the phone, and the run goes on', async () => {
    await ui.lock();
    const run = await submitRun();
    ok('the unlock card arrives', await openKind('unlock'), JSON.stringify(await rowsOf()));
    ok('primary Unlock, secondary Reject', (await textOf('approve')) === 'Unlock' && (await textOf('deny')) === 'Reject');
    ok('its facts say what waits', (await facts()) === 'App,Waiting,Computer,Asked' && (await factOf('Waiting')) === 'Run 1 command · e2e-project', `${await facts()} ${await factOf('Waiting')}`);
    await shot('card');
    await click('approve');
    ok('Vault unlocked', (await resultText()) === 'Vault unlocked', `${await textOf('result')} ${await textOf('result-reason')}`);
    await shot('result');
    ok('the computer is unlocked', await unlocked());
    await click('result-done');
    ok('the run now asks for its own answer', await openKind('run'), JSON.stringify(await rowsOf()));
    await click('approve');
    ok('approved', (await resultText()) === 'Approved', await textOf('result'));
    ok('and it runs', !!(await waitFor(async () => (await agent.runs.get(run.id)).status === 'done', 15000, 250)));
    await click('result-done');
  });

  await runCase('3 the unlock comes first, for the oldest waiting, and can be rejected', async () => {
    await list();
    const run = await submitRun();
    await waitFor(async () => (await rowsOf()).length === 1, 20000, 200);
    await ui.lock();
    const asked = await cli.prompts.unlock('vault keys');
    ok('the unlock is listed before the request that waited', !!(await waitFor(async () => (await rowsOf()).map((r) => r.kind).join() === 'unlock,run', 20000, 200)), JSON.stringify(await rowsOf()));
    ok('no Approve all', !(await exists('approve-all')));
    await shot('list');
    await openKind('unlock');
    ok('the first is for the run that waited, and says so', (await facts()) === 'App,Waiting,Computer,Asked' && (await factOf('Waiting')) === 'Run 1 command · e2e-project' && /e2e-agent · e2e-project/.test(await evaluate(`document.querySelector('[data-testid="screen-focus"]').textContent`)), await facts());
    await click('deny');
    ok('Rejected', (await resultText()) === 'Rejected', await textOf('result'));
    ok('which turns that run down, with Vault still locked', !(await unlocked()));
    await click('result-done');
    ok('then the next one waiting is asked for', !!(await waitFor(async () => (await rowsOf()).some((r) => r.kind === 'unlock'), 20000, 200)), JSON.stringify(await rowsOf()));
    await openKind('unlock');
    ok('its facts carry the reason', (await facts()) === 'App,Reason,Computer,Asked', await facts());
    await shot('card-reason');
    await click('deny');
    ok('Rejected again', (await resultText()) === 'Rejected', await textOf('result'));
    ok('the prompt ends', !!(await waitFor(async () => (await cli.prompts.wait(asked.id)).state === 'cancelled', 10000, 200)));
    await click('result-done');
    await ui.unlock(password);
    ok('the run is rejected', (await ui.runs.get(run.id)).status === 'rejected', (await ui.runs.get(run.id)).status);
    ok('and nothing is left on the phone', !!(await waitFor(async () => (await count('[data-testid="request-row"]')) === 0, 30000, 250)), JSON.stringify(await rowsOf()));
  });

  await runCase('3b a request the phone already had is approved after it unlocks Vault', async () => {
    await list();
    const run = await submitRun();
    await waitFor(async () => (await rowsOf()).length === 1, 20000, 200);
    await ui.lock();
    ok('the unlock card', await openKind('unlock'), JSON.stringify(await rowsOf()));
    await click('approve');
    ok('Vault unlocked', (await resultText()) === 'Vault unlocked', `${await textOf('result')} ${await textOf('result-reason')}`);
    await click('result-done');
    ok('the same request is still there, once', await openKind('run') && await evaluate(`document.querySelector('[data-testid="focus-count"]') === null`), JSON.stringify(await rowsOf()));
    await click('approve');
    ok('Approved', (await resultText()) === 'Approved', `${await textOf('result')} ${await textOf('result-reason')}`);
    ok('and it runs', !!(await waitFor(async () => (await agent.runs.get(run.id)).status === 'done', 15000, 250)));
    await click('result-done');
  });

  await runCase('4 unlocked on the computer while the phone shows the card', async () => {
    await ui.lock();
    await cli.prompts.unlock('vault keys');
    ok('the card arrives', await openKind('unlock'));
    await ui.unlock(password);
    ok('the phone says Vault was unlocked', (await resultText()) === 'Vault unlocked', await textOf('result'));
    await click('result-done');
  });

  await runCase('5 each key brings only its own messages', async () => {
    await list();
    const at = Date.now(), req = (id, kind) => JSON.stringify({ id, kind, action: 'Synthetic', detail: 'x', fields: { app: 'x', epk: 'x' }, createdAt: at, expiresAt: at + 60000, nonce: id });
    ok('sent', (await toPhone({ type: 'request', req: req('10000000-0000-4000-8000-000000000001', 'unlock') }, 'main')) === 200 && (await toPhone({ type: 'request', req: req('10000000-0000-4000-8000-000000000002', 'key') }, 'U')) === 200);
    await sleep(4000);
    ok('neither shows', (await count('[data-testid="request-row"]')) === 0, JSON.stringify(await rowsOf()));
  });

  await runCase('6 turned off and on from the phone, and a pairing of an earlier build', async () => {
    await settings();
    await click('unlock-toggle');
    ok('off on the phone and on the computer', !!(await rowBecomes('off')) && !!(await stateBecomes('off')));
    await shot('settings-off');
    await click('unlock-toggle');
    ok('turned on again waits for the computer', !!(await rowBecomes('ready')) && !!(await stateBecomes('ready')));
    await forget(); await reload(); await settings();
    ok('a pair with no unlock key says to pair again', !!(await rowBecomes('repair')) && !(await exists('unlock-toggle')), await textOf('unlock-row'));
    await shot('settings-repair');
    await unpair();
  });

  await runCase('7 in Spanish', async () => {
    tongue = 'es';
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(Navigator.prototype,'language',{get:()=>'es-AR'});Object.defineProperty(Navigator.prototype,'languages',{get:()=>['es-AR','es']});" });
    await pair();
    ok('the sheet', !!(await waitFor(() => exists('sheet-unlock'), 8000, 100)));
    const words = await evaluate(`document.querySelector('[data-testid="sheet-unlock"]').textContent`);
    ok('its words', words.includes('Desbloquear Vault') && words.includes('Usar este teléfono para desbloquear Vault en Desk PC.') && words.includes('Se confirma en el dispositivo con la contraseña maestra.'), words);
    await shot('sheet');
    await click('unlock-activate');
    await waitFor(async () => !(await exists('sheet-unlock')), 15000, 100);
    if (await waitFor(() => exists('sheet-notify'), 3000, 100)) await click('notify-later');
    await settings();
    ok('Falta confirmar', !!(await rowBecomes('ready')));
    await shot('settings-ready');
    await ui.remote.phoneUnlock((await phones())[0].id, password);
    ok('Activado', !!(await rowBecomes('on')));
    await shot('settings-on');
    await list();
    await ui.lock();
    await cli.prompts.unlock('vault keys');
    ok('the card', await openKind('unlock'));
    ok('Desbloquear', (await textOf('approve')) === 'Desbloquear' && (await facts()) === 'App,Motivo,Dispositivo,Hora', await facts());
    await shot('card');
    await click('approve');
    ok('Vault desbloqueado', (await resultText()) === 'Vault desbloqueado', await textOf('result'));
    await shot('result');
    await click('result-done');
    await ui.lock();
    await submitRun();
    ok('a run that waits is named', await openKind('unlock') && (await facts()) === 'App,En espera,Dispositivo,Hora' && (await factOf('En espera')) === 'Ejecutar 1 comando · e2e-project', `${await facts()} ${await factOf('En espera')}`);
    await shot('card-waits');
    await click('deny');
    ok('Rechazado', (await resultText()) === 'Rechazado', await textOf('result'));
    await click('result-done');
    await ui.unlock(password);
    const waiting = ['OpenSSH', 'Git'].map((name) => service.prompts.ssh({ id: 'synthetic-' + name, name }, { entry: '', label: '' }));
    ok('two connections that name no key are not answered together', !!(await waitFor(async () => (await count('[data-testid="request-row"][data-kind="ssh"]')) === 2, 20000, 200)) && !(await exists('approve-all')));
    ok('and each says the app that connects', await openKind('ssh') && (await factOf('App')) !== '' && !(await facts()).includes('Destino'), await facts());
    await click('back');
    await ui.prompts.dismiss(waiting[1].id); await waitFor(async () => (await count('[data-testid="request-row"]')) === 1, 20000, 200);
    await ui.lock();
    ok('so is an SSH connection', await openKind('unlock') && (await factOf('En espera')) === 'Conectar por SSH', await factOf('En espera'));
    await click('approve');
    ok('one answer unlocks and connects', (await resultText()) === 'Vault desbloqueado' && service.prompts.pending().length === 0, await textOf('result'));
    await click('result-done');
    await unpair();
  });

  await runCase('8 a phone whose passkey gives no key', async () => {
    tongue = 'es';
    await useAuthenticator({ prf: false });
    await pair();
    await sleep(1500);
    ok('nothing about unlocking is offered', !(await exists('sheet-unlock')));
    if (await exists('sheet-notify')) await click('notify-later');
    await settings();
    ok('Settings says it plainly', !!(await rowBecomes('none')) && /no puede desbloquear Vault/.test((await textOf('unlock-note')) || ''), await textOf('unlock-note'));
    await shot('settings-unsupported');
    ok('and the computer holds nothing', (await phones())[0].unlock === 'off' && (await stored()).noPrf === true);
    await unpair();
  });

  await runCase('9 console is clean', async () => {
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
