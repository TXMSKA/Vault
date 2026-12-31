// The phone's screens as text, without a browser: what each says, that nothing a request holds becomes markup, and that one version of the site is whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const classes = new Set();
globalThis.document = { body: { classList: { contains: (name) => classes.has(name) } }, documentElement: {} };
Object.defineProperty(globalThis, 'navigator', { value: { language: 'en-US', languages: ['en-US'] }, configurable: true });
const ui = await import('../web/ui.js?v=16');
const { EN, ES } = await import('../web/i18n.js?v=16');
const { parseRequest } = await import('../web/core.js');

const read = (name) => readFileSync(new URL(`../web/${name}`, import.meta.url), 'utf8');
const at = Date.now();
const request = (kind, fields = {}, rest = {}) => ({ ...parseRequest(JSON.stringify({ id: 'r1', kind, action: 'Synthetic', detail: 'app · thing', fields, createdAt: at, expiresAt: at + 300000, nonce: 'n', ...rest }), 'Desk PC'), pairId: 'p', key: 'p:r1' });
const plain = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const computer = (more = {}) => ({ pairId: 'p', name: 'Desk PC', state: 'Connected', dot: '', pairedOn: '1 Dec', unlock: 'none', unlockNote: '', unlockBusy: false, ...more });
const settings = (more = {}) => ui.settings({ email: 'person@example.test', computers: [computer(), computer({ pairId: 'q', name: 'Laptop' })], notify: 'off', install: true, version: 'Vault', tabN: 0, ...more });

test('why a phone cannot unlock is said only in the computer\'s sheet', () => {
  const why = EN.uNoPrf, unsupported = EN.uNone;
  for (const unlockNote of ['', 'uNoPrf']) {
    const lists = [settings({ computers: [computer({ unlockNote })] }), ui.paired('Desk PC', { ...computer({ unlockNote }), notify: 'off' })];
    for (const html of lists) { assert.ok(!html.includes(why)); assert.ok(html.includes(unsupported)); }
    assert.equal(ui.sheetDevice(computer({ unlockNote })).split(why).length, 2);
  }
  assert.ok(settings({ computers: [computer({ unlock: 'off', unlockNote: 'uFailed' })] }).includes(EN.uFailed), 'any other note stays');
});

test('SSH unlocks never offer advance approval, even behind a lock', () => {
  assert.equal(ui.choosable(request('ssh', { app: 'Git' })), null);
  assert.equal(ui.choosable(request('unlock', { epk: 'x', whole: '1', waits: 'ssh', app: 'Git' })), null);
  assert.ok(ui.choosable(request('ssh', { target: 'host' })));
  assert.equal(ui.choosable(request('unlock', { epk: 'x', whole: '1', waits: 'key', once: '1', key: 'Test' })), null);
});

test('an approved request can still warn that the rule was lost', () => {
  const reason = ui.reasonText('not_saved');
  assert.ok(reason.includes('save the rule'));
  assert.ok(ui.result('approved', request('key'), { reason }).includes(reason));
  assert.ok(ES.reasons.not_saved.includes('guardar la regla'));
});

test('custom approval times keep the selected value and reject invalid fields', () => {
  for (const pair of [['0', '0'], ['24', '1'], ['0', '60'], ['-1', '0'], ['', '1'], ['1.5', '0']]) assert.equal(ui.customMinutes(...pair), null);
  assert.equal(ui.customMinutes('0', '1'), 1);
  assert.equal(ui.customMinutes('24', '0'), 1440);
  const options = { title: 'Run', value: 'all:97', always: true, minutes: 480 };
  assert.match(ui.sheetAllow(options), /aria-checked="true" data-act="allow-custom"/);
  assert.match(ui.sheetAllow({ ...options, custom: true }), /value="1" data-testid="allow-hours".*value="37" data-testid="allow-minutes"/);
});

test('the paired screen counts no settings', () => {
  for (const text of [EN.pairedLead, ES.pairedLead]) assert.doesNotMatch(text, /\b(two|three|dos|tres|\d)\b/i);
});

test('after an unlock only the computer is named under the title', () => {
  const r = request('unlock', { app: 'Git', epk: 'x' });
  for (const [kind, how] of [['unlocked', ''], ['answered', 'accepted']]) assert.match(plain(ui.result(kind, r, { how })), /^Vault unlocked Desk PC Done$/);
  assert.match(plain(ui.result('rejected', r)), /^Rejected Synthetic · Desk PC Done$/);
});

test('a reason ends in one full stop', () => {
  const line = (code) => plain(ui.result('vault', request('key'), { reason: ui.reasonText(code) }));
  assert.match(line('share'), /on again\. Back/);
  assert.match(line('signature'), /Invalid signature\. Back/);
});

test('installing is needed for notifications only where it is', () => {
  assert.ok(settings({ notify: 'home' }).includes(EN.installSub));
  assert.ok(!settings({ notify: 'off' }).includes(EN.installSub));
});

test('two or more requests have one button under them, and one alone none', () => {
  const group = { pairId: 'p', name: 'Desk PC', state: 'Connected', dot: '', note: '' };
  const two = ui.list([request('key'), request('run', { commands: ['x'] })], [group], at, 2);
  assert.match(plain(two), /Resolve all/);
  assert.ok(!two.includes('approve-all') && !two.includes('reject-all'));
  assert.ok(!ui.list([request('key')], [group], at, 1).includes('resolve-all'));
});

test('one request has no count and no way to all; one of several has both, and All only when two can go together', () => {
  const alone = ui.focus(request('key'), { n: 1, idx: 0, all: false });
  assert.ok(!alone.includes('focus-count') && !alone.includes('view-all'));
  const among = ui.focus(request('key'), { n: 3, idx: 1, all: true });
  assert.match(plain(among), /^2 of 3 View all/);
  assert.ok(!ui.focus(request('passkey'), { n: 2, idx: 0, all: false }).includes('view-all'));
});

test('view all shows each request whole, all ticked, grouped by who asks only past five', () => {
  const run = request('run', { agent: 'Claude Code', folder: 'C:\\shop', commands: ['npm ci', 'npm run build'] }, { detail: 'Claude Code · shop', id: 'a' });
  const key = request('key', { app: 'Codex', caller: 'Codex', key: 'Stripe' }, { detail: 'Codex · panel', id: 'b' });
  const sign = request('sign', { caller: 'Claude Code', key: 'Android', label: 'app.aab', sha256: 'f'.repeat(64) }, { id: 'c' });
  const few = ui.review([run, key, sign], {});
  for (const text of ['npm ci', 'npm run build', 'Stripe', 'Android', 'app.aab', 'f'.repeat(64), 'Claude Code · shop', 'Codex']) assert.ok(few.replace(/<wbr>/g, '').includes(text), text);
  assert.equal(few.match(/aria-checked="true"/g).length, 3);
  assert.match(plain(few), /3 requests .* Reject all Approve 3$/);
  assert.ok(!few.includes('review-group'));
  const many = ui.review([run, run, run, run, run, key], {});
  assert.equal(many.match(/data-testid="review-group"/g).length, 2);
  assert.equal(many.split('Claude Code · shop').length, 2, 'a name is said once, over its rows');
});

test('an unticked row dims and is left out of the count; none ticked, or not read to the end, and Approve waits', () => {
  const a = request('key', { key: 'A' }, { id: 'a' }), b = request('key', { key: 'B' }, { id: 'b' }), off = new Set([b.id]);
  const approve = (html) => html.match(/data-testid="review-approve"[^>]*>(.*?)<\/button>/)[0];
  const one = ui.review([a, b], { off: new Set(['p:r1']) });
  assert.match(approve(one), /disabled/);
  assert.match(plain(ui.reviewInner(1, false, false)), /Approve 1$/);
  assert.match(plain(ui.reviewInner(0, false, false)), /^Approve$/);
  assert.equal(plain(ui.reviewInner(2, false, true)), 'Read to the end');
  assert.match(approve(ui.review([a, b], { gate: true })), /disabled/);
  assert.ok(ui.review([a, b], { off }).includes('aria-checked'));
});

test('the summary of a passkey stays whole when its rows do not say all of it', () => {
  const passkey = (detail) => ui.who(request('passkey', { site: 'example.com', account: 'person' }, { detail }));
  assert.equal(passkey('example.com · person'), 'example.com');
  assert.equal(passkey('example.com · someone else'), 'example.com · someone else');
  assert.equal(passkey('Example Shop · person'), 'Example Shop · person');
});

const facts = (html) => [...html.matchAll(/<div class="fact( half)?"><span class="l">([^<]*)<\/span><b class="[^"]*">(.*?)<\/b><\/div>/g)].map(([, half, l, v]) => [l, plain(v), !!half]);
const card = (r) => facts(ui.focus(r, { n: 1, idx: 0 }));

test('a request\'s facts are cells: two short ones share a line, a long or mono one has its own', () => {
  const sha = 'ab12'.repeat(16);
  assert.deepEqual(card(request('sign', { caller: 'panel', key: 'Release', label: 'app.zip', sha256: sha }, { detail: 'panel · Release' })).map(([l, , half]) => [l, half]),
    [['Key', true], ['Label', true], ['SHA-256', false]]);
  assert.deepEqual(card(request('passkey', { site: 'example.com', account: 'someone.long@example.test' }, { detail: 'x' })).map(([l, , half]) => [l, half]),
    [['Site', false], ['Account', false]]);
  assert.deepEqual(card(request('run', { agent: 'app', folder: 'C:\\a', commands: ['x'] })).map(([l, , half]) => [l, half]), [['Folder', false]]);
  assert.deepEqual(card(request('mk', { caller: 'app', label: 'Release' })).map(([l, , half]) => [l, half]), [['Key', false]]);
  // The computer is named only when there is more than one, and no time of day is.
  const many = facts(ui.focus(request('mk', { caller: 'app', label: 'Release' }), { n: 1, idx: 0, many: true })).map(([l]) => l);
  assert.deepEqual(many, ['Key', 'Device']);
  // Never half a line with nothing beside it.
  for (const kind of ['run', 'ssh', 'key', 'perm', 'unlock', 'mk', 'sign', 'passkey', 'other']) assert.equal(card(request(kind, { app: 'a', key: 'k', label: 'l', site: 's', account: 'c', reason: 'r', epk: 'x', commands: ['x'] })).filter((f) => f[2]).length % 2, 0, kind);
});

test('no fact is lost: the app has its cell unless the line under the title names it whole', () => {
  const app = 'panel', long = 'n'.repeat(300);
  for (const [kind, field] of [['key', 'app'], ['perm', 'app'], ['mk', 'caller'], ['sign', 'caller'], ['run', 'agent'], ['ssh', 'app']]) {
    const said = request(kind, { [field]: app, key: 'k', label: 'l' }, { detail: kind === 'perm' ? app : `${app} · thing` }), not = request(kind, { [field]: app, key: 'k', label: 'l' }, { detail: 'pan… · thing' });
    assert.ok(!card(said).some(([l]) => l === 'App'), kind);
    assert.deepEqual(card(not).find(([l]) => l === 'App')?.slice(0, 2), ['App', app], kind);
  }
  assert.equal(card(request('ssh', { app, target: 'root@host' })).find(([l]) => l === 'App')[1], app);
  // Whole, however long; and the list of all shows the same.
  const r = request('sign', { caller: long, key: long, label: long, sha256: 'f'.repeat(64) }, { detail: 'n…' });
  assert.deepEqual(card(r).slice(0, 4).map(([, v]) => v.length), [300, 300, 300, 64]);
  const listed = ui.review([r, r], {}).replace(/<wbr>/g, '');
  for (const value of [long, 'f'.repeat(64)]) assert.ok(listed.includes(value));
});

test('nothing a request or a computer says becomes markup or hides characters', () => {
  const bad = '<img src=x onerror=1>"\'&\u202e\u200b', names = ['agent', 'project', 'folder', 'target', 'app', 'key', 'caller', 'label', 'sha256', 'site', 'account', 'reason', 'waits', 'action', 'what', 'epk'];
  const fields = { ...Object.fromEntries(names.map((n) => [n, bad])), commands: [bad, bad] };
  const screens = [];
  for (const kind of ['run', 'ssh', 'key', 'perm', 'unlock', 'mk', 'sign', 'passkey', 'other']) {
    const r = { ...request(kind, fields, { action: bad, detail: bad, id: bad }), comp: bad, pairId: bad };
    const group = { pairId: bad, name: bad, state: 'Connected', dot: '', note: bad };
    screens.push(ui.focus(r, { n: 2, idx: 0 }), ui.review([r, r], { name: bad }), ui.list([r], [group], at, 1), ui.list([r], [group, group], at, 1), ui.history([{ ...r, outcome: bad, at, cmd: bad, title: bad, sub: bad }], 'all', at, 0));
    for (const result of ['approved', 'answered', 'vault', 'expired', 'unlocked']) screens.push(ui.result(result, r, { reason: bad }));
  }
  screens.push(settings({ email: bad, version: bad, computers: [computer({ name: bad, pairId: bad })] }), ui.sheetDevice(computer({ name: bad, pairId: bad })), ui.sheetUnpair(bad), ui.paired(bad, { ...computer(), notify: 'off' }), ui.confirm({ name: bad, note: bad }), ui.stateScreen('unreachable', { name: bad, lastSeen: at, tabN: 0 }));
  for (const html of screens) {
    assert.ok(!/<img src=x/.test(html), html.slice(0, 200));
    assert.ok(!/[\u202e\u200b]/.test(html), html.slice(0, 200));
    assert.ok(!html.includes('onerror=1>"'), html.slice(0, 200));
  }
});

test('on a tablet the sections come first in the page too', () => {
  const order = (html) => html.indexOf('class="dock"') < html.indexOf('class="top2"');
  const screens = () => [settings(), ui.history([], 'all', at, 0), ui.list([], [{ pairId: 'p', name: 'Desk PC', state: '', dot: '', batch: 0 }], at, 0), ui.stateScreen('offline', { name: 'Desk PC', tabN: 0 })];
  assert.deepEqual(screens().map(order), [false, false, false, false]);
  classes.add('wide');
  assert.deepEqual(screens().map(order), [true, true, true, true]);
  classes.delete('wide');
});

test('Spanish is impersonal and has no em dash, in both languages', () => {
  const all = (o) => Object.values(o).flatMap((v) => (typeof v === 'function' ? [v(1, 2), v(2, 3)] : Array.isArray(v) ? v : typeof v === 'object' ? Object.values(v) : [v])).map(String);
  assert.deepEqual(all(EN).concat(all(ES)).filter((s) => s.includes('\u2014')), []);
  const personal = /(?<!\p{L})(vos|sos|tu|tus|te|ti|tú|usted|su cuenta|tocá|tocar\u0301|escaneá|abrí|elegí|revisá|intentá|toca|escanea|abre|elige|revisa|intenta|escribe|pide un|podés|puedes|tenés|tienes)(?!\p{L})/iu;
  assert.deepEqual(all(ES).filter((s) => personal.test(s)), []);
});

// A phone with the version before still holds its files. The ones that changed together carry one version in their address, so an old one is never
// taken for a new one, from any cache.
test('the files that change together carry one version everywhere', () => {
  const version = /app\.js\?v=(\d+)/.exec(read('index.html'))[1], index = read('index.html'), worker = read('sw.js');
  assert.match(index, new RegExp(`/style\\.css\\?v=${version}"`));
  for (const name of ['app.js', 'style.css', 'ui.js', 'i18n.js']) assert.ok(worker.includes(`'/${name}?v=${version}'`), `sw.js keeps ${name}?v=${version}`);
  for (const name of ['app.js', 'ui.js', 'sw.js', 'push.js', 'store.js', 'text.js', 'core.js', 'auth.js']) {
    for (const [, from, v] of read(name).matchAll(/from '\.\/(ui|i18n)\.js(?:\?v=(\d+))?'/g)) assert.equal(v, version, `${name} imports ${from}.js`);
  }
});

const whole = (waits, more = {}) => request('unlock', { app: 'Claude Code', waits, action: 'Run 2 commands', about: 'Claude Code · shop', whole: '1', epk: 'x', agent: 'Claude Code', project: 'shop', folder: 'C:\\shop', commands: ['npm ci', 'npm test'], ...more });

test('a request sent whole behind the lock is drawn as itself, with one button that says both things', () => {
  const card = ui.focus(whole('run'), { n: 1, idx: 0, now: at });
  assert.match(card, /data-kind="run" data-locked="1"/);
  for (const text of ['npm ci', 'npm test', 'C:', 'Vault is locked', 'Unlock and approve']) assert.ok(card.includes(text), text);
  assert.match(plain(ui.approveInner(whole('ssh', { commands: undefined }))), /Unlock and connect$/);
  assert.match(plain(ui.approveInner(whole('sign', { commands: undefined }))), /Unlock and sign$/);
  assert.match(plain(ui.approveInner(whole('key', { commands: undefined }))), /Unlock and approve$/);
});

test('a request to unlock that was not sent whole says only that, and answers nothing else', () => {
  for (const r of [whole('run', { whole: undefined }), whole('run', { commands: undefined }), whole('passkey'), whole('ask')]) {
    assert.equal(ui.behindLock(r), null);
    const card = ui.focus(r, { n: 1, idx: 0, now: at });
    assert.ok(!card.includes('data-locked') && !card.includes('Vault is locked') && !card.includes('Unlock and'));
  }
});

test('the reason an app gave stands on the card behind the lock', () => {
  const card = ui.focus(whole('key', { commands: undefined, key: 'Stripe', reason: 'Publish the shop' }), { n: 1, idx: 0, now: at });
  assert.ok(card.includes('Publish the shop') && card.includes('Stripe'));
});

test('a time of an hour or more is said with its hours, and the large clock can show the time alone', () => {
  assert.deepEqual([ui.mmss(0), ui.mmss(272), ui.mmss(3599), ui.mmss(3600), ui.mmss(3872)], ['0:00', '4:32', '59:59', '1:00:00', '1:04:32']);
  const long = ui.focus(request('ssh', { target: 'srv' }, { expiresAt: at + 3872000 }), { n: 1, idx: 0, now: at });
  assert.match(long, /class="tmr hrs"[^>]*>1:04:32<i> left<\/i>/);
  assert.equal(ui.leftHtml(272), '4:32<i> left</i>');
});

test('a new app says what it may do once allowed, and takes its glyph from what it is', () => {
  const name = 'A'.repeat(120), detail = 'first-app · ' + name;
  const long = request('app', { app: name, reads: 'app' }, { action: 'Allow A…', detail });
  assert.equal(ui.titleOf(long), 'Allow ' + name);
  assert.ok(ui.review([long], {}).includes('first-app'));
  for (const [reads, icon, title] of [['agent', 'bot', 'appAgent'], ['browser', 'globe', 'appBrowser'], ['app', 'layers', 'appAll'], [undefined, 'layers', 'appAll']]) {
    const r = request('app', { app: 'Synthetic', reads, computer: 'PC' }, { action: 'Allow Synthetic', detail: 'Synthetic' });
    assert.deepEqual(ui.answers(r), ['Allow', 'Deny']);
    const cells = card(r);
    assert.equal(cells.length, 1, String(reads));
    assert.deepEqual(cells[0].slice(0, 2).sort(), [EN[title], EN[title + 'Note']].sort());
    assert.ok(ui.focus(r, { n: 1, idx: 0 }).includes(ui.ic(icon, 32, 1.8)));
    assert.equal(ui.choosable(r), null);
    assert.equal(ui.inBatch(r), true);
    assert.ok(ui.focus(r, { n: 1, idx: 0 }).includes('Synthetic'));
  }
});
