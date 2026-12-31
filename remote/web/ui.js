// Vault phone app: screen templates. Pure functions returning HTML strings.
// No inline style or script anywhere (the CSP forbids both): layout lives in style.css, sizes are set by app.js through the CSSOM.
import { ICONS } from './icons.js';
import { t, tn, dateText, titleOf } from './i18n.js?v=16';
import { shown, cmdShort } from './text.js';
export { cmdShort, titleOf };

// Every text that reaches the screen goes through here, so hidden and direction characters of a request show as escapes (text.js).
export const esc = (s) => shown(String(s)).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const ic = (n, s = 20, w = 2) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n] || ''}</svg>`;
const two = (n) => String(n).padStart(2, '0');
export const mmss = (s) => (s < 3600 ? Math.floor(s / 60) : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}`) + ':' + two(s % 60);
// The time left, with its words marked apart: inside the large clock of a phone on its side only the time is seen.
export const leftHtml = (s) => { const [before, after] = t('left', '|').split('|').map((w) => (w ? `<i>${w}</i>` : '')); return `${before}${mmss(s)}${after}`; };
const p2 = (n) => String(n).padStart(2, '0');
export const hhmm = (ms) => { const d = new Date(ms); return p2(d.getHours()) + ':' + p2(d.getMinutes()); };
export const secsLeft = (r, now) => Math.max(0, Math.ceil((r.expiresAt - now) / 1000));
export const URGENT_S = 60;
const urg = (s) => (s < URGENT_S ? 'urg' : '');
/** How much of the ring is gone: the part of the request's own life that has passed. */
export const ringOffset = (left, total) => 100 - Math.max(0, Math.min(100, Math.round((left / total) * 100)));

// kind -> glyph and the two answers (primary, secondary)
export const KINDS = {
  run: { icon: 'squareTerminal', a: ['Approve', 'Reject'] },
  ssh: { icon: 'server', a: ['Approve', 'Reject'] },
  key: { icon: 'keyRound', a: ['Allow', 'Deny'] },
  perm: { icon: 'download', a: ['Allow', 'Deny'] },
  unlock: { icon: 'lock', a: ['Unlock', 'Reject'] },
  mk: { icon: 'passkey', a: ['Approve', 'Reject'] },
  sign: { icon: 'signature', a: ['Approve', 'Reject'] },
  passkey: { icon: 'passkey', a: ['Approve', 'Reject'] },
  app: { icon: 'layers', a: ['Allow', 'Deny'] },
  generic: { icon: 'shield', a: ['Approve', 'Reject'] },
};
// A new app's glyph says what it is: an agent, a browser or a program. A history row keeps what it reads on itself.
const iconOf = (r) => {
  const reads = r.kind === 'app' && ((r.fields && r.fields.reads) || r.reads);
  return reads === 'agent' ? 'bot' : reads === 'browser' ? 'globe' : (KINDS[r.kind] || KINDS.generic).icon;
};
// What a new app gets once allowed, in the words of the computer's card: [what stands under it, what it is].
const APP_READS = { agent: ['appAgentNote', 'appAgent'], browser: ['appBrowserNote', 'appBrowser'], app: ['appAllNote', 'appAll'] };
const readsWords = (r) => APP_READS[r.fields.reads] || APP_READS.app;
// The canonical (English) answers drive the logic; answerLabel is what the person reads.
export const answers = (r) => KINDS[r.kind].a;
const ANSWER_KEY = { Approve: 'approve', Reject: 'reject', Allow: 'allow', Deny: 'deny', Unlock: 'unlock' };
export const answerLabel = (r, i) => t(ANSWER_KEY[KINDS[r.kind].a[i]]);

// ---------- parts ----------
export function hdr({ icon = 'squareTerminal', cls = '', title, sub, mono, end = '', whole = false }) {
  return `<div class="hdr${whole ? ' whole' : ''}"><div class="ico ${cls}">${ic(icon, 20)}</div><div class="tx"><div class="t" title="${esc(title)}">${esc(title)}</div>${sub != null && sub !== '' ? `<div class="s ${mono ? 'mono' : ''}" title="${esc(sub)}">${esc(sub)}</div>` : ''}</div>${end ? `<div class="end">${end}</div>` : ''}</div>`;
}
// Under 360 px the subtitle of a row is the agent only ("agent · project" becomes "agent").
const narrow = () => document.body.classList.contains('narrow');
export const subShort = (sub) => (narrow() && typeof sub === 'string' && sub.includes(' · ') ? sub.split(' · ')[0] : sub);
const chevron = () => `<span class="chev">${ic('chevronRight', 18)}</span>`;
const bar = (act, tid, right = '') => `<div class="bar"><button class="rnd" type="button" data-act="${act}" data-testid="${tid}" aria-label="${esc(t('back'))}">${ic('arrowLeft', 22)}</button>${right}</div>`;
const sw = ({ on, label, act, tid, pair = '', off = false }) => `<button class="sw ${on ? 'on' : ''}" type="button" role="switch" aria-checked="${on ? 'true' : 'false'}" aria-label="${esc(label)}" data-act="${act}" data-testid="${tid}"${pair ? ` data-pair="${esc(pair)}"` : ''}${off ? ' aria-disabled="true"' : ''}><i></i></button>`;
// The dot of a computer: its state is said in words for a screen reader, whether or not words stand beside it.
const dot = (cls, label) => `<i class="dot ${cls}"${label ? ` role="img" aria-label="${esc(label)}"` : ''}></i>`;
const dev = (name, cls, state, tid = '') => `<span class="dv"${tid ? ` data-testid="${tid}"` : ''}>${dot(cls, state)}<span class="gname">${esc(name)}</span></span>`;
const head = (title, text, { center = false, tid = '', textTid = '' } = {}) => `<div class="head ${center ? 'c' : ''}"><h1${tid ? ` data-testid="${tid}"` : ''}>${title}</h1>${text ? `<p${textTid ? ` data-testid="${textTid}"` : ''}>${text}</p>` : ''}</div>`;
// A path value (p) is escaped first, then may break only after a backslash or a slash.
const wrapPath = (v) => esc(v).replace(/([\\/])/g, '$1<wbr>');
// Each fact is a cell, its label over its value. Short ones that follow each other share a line two by two, the last ones first;
// a mono value, a long one and one with no pair take the whole width. What counts as short follows the width of the screen, and a value that does not fit in its line goes on in the next.
const shortFact = ([, v, mono]) => !mono && String(v).length <= (narrow() ? 13 : document.body.classList.contains('small') ? 15 : 18);
function kv(rows) {
  if (!rows.length) return '';
  const half = rows.map(() => false);
  for (let i = rows.length - 1; i > 0; i--) if (shortFact(rows[i]) && shortFact(rows[i - 1])) { half[i] = half[i - 1] = true; i--; }
  return `<div class="kv ibf">${rows.map(([l, v, m, p], i) => `<div class="fact${half[i] ? ' half' : ''}"><span class="l">${l}</span><b class="v ${m ? 'm' : ''} ${p ? 'path' : ''}">${p ? wrapPath(v) : esc(v)}</b></div>`).join('')}</div>`;
}

// ---------- facts ----------
// Lists of [label, value, mono, path]: what the request card shows. The computer is named only when more than one is linked.
// What waits behind a request to unlock: the request that goes on once Vault opens, and the one Reject turns down.
const waitsText = (f) => [f.waits === 'ssh' ? t('tConnect') : f.waits === 'ask' ? t('tAsk') : titleOf({ kind: f.waits, title: f.action || '', fields: f }), f.what].filter(Boolean).join(' · ');
// The sentence under "Unlock Vault" says the app and, for SSH and for details, what waits: the Waiting row then only adds what it names.
const unlockSentence = (r) => t(r.fields.waits === 'ssh' ? 'uSsh' : r.fields.waits === 'ask' ? 'uAsk' : 'uOpen', r.fields.app || r.sub);
function unlockRows(f) {
  const said = f.waits === 'ssh' || f.waits === 'ask';
  const waiting = said || !f.waits ? f.what : waitsText(f);
  return [...(f.reason ? [[t('fReason'), f.reason]] : []), ...(waiting ? [[t('fWaits'), waiting]] : [])];
}
// The app is a fact of its own unless the line under the title names it, whole.
const appRow = (r, app) => (app && !who(r).split(' · ').includes(app) ? [[t('fApp'), app]] : []);
// The kinds a request to unlock may carry whole, to be granted by the same answer (the service's GRANTED_KINDS, by the phone's names).
const GRANTED = ['run', 'ssh', 'key', 'perm', 'mk', 'sign'];
/**
 * The request a locked Vault waits with, when the computer sent it whole: it is drawn as itself and one answer unlocks Vault and grants it.
 * Anything else stays the plain request to unlock, and grants nothing.
 */
export function behindLock(r) {
  const f = r.fields;
  if (r.kind !== 'unlock' || f.whole !== '1' || !GRANTED.includes(f.waits) || (f.waits === 'run' && !(f.commands && f.commands.length))) return null;
  return { ...r, kind: f.waits, title: f.action || '', sub: f.about || f.app || '', locked: true };
}
export function focusList(r, many = false) {
  const reason = r.locked && r.fields.reason ? [[t('fReason'), r.fields.reason]] : [];
  return [...reason, ...factsOf(r), ...(many ? [[t('fComputer'), r.comp]] : [])];
}
function factsOf(r) {
  const f = r.fields;
  switch (r.kind) {
    case 'run': return [...appRow(r, f.agent), ...(f.folder ? [[t('fFolder'), f.folder, 1, 1]] : [])];
    // The target is the line under the title.
    case 'ssh': return appRow(r, f.app || r.sub);
    case 'key': return [...appRow(r, f.app || f.caller), [t('fKey'), f.key || '']];
    case 'mk': return [...appRow(r, f.caller), [t('fKey'), f.label || '']];
    case 'sign': return [...appRow(r, f.caller), ...(f.key ? [[t('fKey'), f.key]] : []), [t('fLabel'), f.label || ''], [t('fSha'), f.sha256 || '', 1]];
    case 'passkey': return [[t('fSite'), f.site || ''], [t('fAccount'), f.account || '']];
    case 'perm': return appRow(r, f.app);
    case 'app': return [[t(readsWords(r)[0]), t(readsWords(r)[1])]];
    case 'unlock': return unlockRows(f);
    default: return [];
  }
}
// The line under the title of a request. A passkey's own summary stays when it says more than the site and the account, which have their rows.
export function who(r) {
  const f = r.fields;
  if (r.kind === 'ssh') return f.target || r.sub;
  if (r.kind === 'unlock') return unlockSentence(r);
  if (r.kind === 'passkey' && f.site && (r.sub === f.site || r.sub === f.site + ' · ' + f.account)) return f.site;
  return r.sub;
}

// ---------- tabs ----------
// The sections are at the foot of a phone's screen and at the head of a tablet's: in the page they go where they are seen, so the keyboard follows.
const wide = () => document.body.classList.contains('wide');
// The sections are a rail at the left on a tablet, a window and a phone on its side, and come first in the page there.
const railed = () => wide() || document.body.classList.contains('low');
const withTabs = (inner, on, n) => (railed() ? tabs(on, n) + inner : inner + tabs(on, n));
export function tabs(on, n) {
  const T = [['requests', t('requests'), 'inbox'], ['history', t('history'), 'history'], ['settings', t('settings'), 'settings2']];
  return `<nav class="dock" aria-label="${esc(t('sections'))}"><div class="dockin">${T.map(([k, l, i]) => `<button class="dk ${on === k ? 'on' : ''}" type="button" data-act="tab" data-tab="${k}" data-testid="tab-${k}" ${on === k ? 'aria-current="page"' : ''}>${ic(i, 22, 2)}<span>${l}</span>${k === 'requests' && n ? `<b class="badge" data-testid="badge-count">${n}</b>` : ''}</button>`).join('')}</div></nav>`;
}

// ---------- entry and pairing ----------
export function welcome({ note = '', busy = false } = {}) {
  return `<section class="screen glow" id="screen-welcome" data-testid="screen-welcome"><div class="center wl"><img class="wl-ico" src="/assets/vault-icon.svg" width="96" height="96" alt=""><div class="display wl-title">Vault</div><p class="wl-sub">${t('welcomeSub')}</p></div><div class="wl-foot">${note ? `<div class="alert" role="status" data-testid="signin-note">${ic('circleAlert', 18)}<span>${t(note)}</span></div>` : ''}<button class="btn cosmic" type="button" data-act="signin" data-testid="signin" ${busy ? 'disabled' : ''}>${busy ? `<span class="spin" aria-hidden="true"></span>${t('signingIn')}` : `<img src="/assets/cosmic-mark-small.svg" width="24" height="24" alt="">${t('signIn')}`}</button></div></section>`;
}
// One screen: the camera card and the code. Its parts change in place (app.js), so the typed code and the video are never drawn again.
export function pair() {
  const fields = [1, 2, 3].map((i) => `<input class="field" data-testid="code-${i}" data-i="${i}" maxlength="4" placeholder="····" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" inputmode="text" enterkeyhint="${i === 3 ? 'go' : 'next'}" aria-label="${esc(t('codePart', i))}">`).join('<span class="dash"></span>');
  const camera = `<button class="camcard" type="button" data-act="pair-scan" data-testid="pair-scan" aria-pressed="false"><video class="cam" data-testid="scan-video" playsinline muted hidden></video><i class="c1"></i><i class="c2"></i><i class="c3"></i><i class="c4"></i><span class="camin">${ic('scan', 32, 1.6)}<b data-testid="scan-note">${t('scanQr')}</b></span><span class="camhint" data-testid="scan-hint" hidden>${t('scanHint')}</span></button>`;
  return `<section class="screen" id="screen-pair" data-testid="screen-pair">${bar('pair-home', 'pair-back')}<div class="scroll col pairw">${head(t('pairTitle'), t('pairLead'))}${camera}<div class="or"><span>${t('orCode')}</span></div><div class="fields">${fields}</div><p class="codemsg" role="status" data-testid="code-note" hidden></p></div></section>`;
}
// The code note: a key ('checking', 'invalid', 'offline') or nothing.
export function codeNoteHtml(key) {
  if (key === 'checking') return `<span class="spin" aria-hidden="true"></span>${t('codeChecking')}`;
  if (key === 'invalid') return t('codeInvalid');
  if (key === 'offline') return t('codeOffline');
  return '';
}
const duo = (done) => `<div class="duo" aria-hidden="true"><span>${ic('smartphone', 32, 1.6)}</span><i class="${done ? 'ok' : ''}">${ic(done ? 'check' : 'keyRound', 16, 2.4)}</i><span>${ic('monitor', 32, 1.6)}</span></div>`;
export function confirm({ name = 'Vault', note = '', busy = false } = {}) {
  return `<section class="screen" id="screen-confirm" data-testid="screen-confirm">${bar('pair-back', 'confirm-back')}<div class="scroll col"><div class="center mid">${duo(false)}${head(esc(name), t('confirmLead'), { center: true })}</div></div><div class="foot col"><div class="alert" role="status" data-testid="confirm-note" ${note ? '' : 'hidden'}>${ic('circleAlert', 18)}<span>${esc(tn(note))}</span></div><button class="btn pri big" type="button" data-act="confirm" data-testid="confirm" ${busy ? 'disabled' : ''}>${ic('fingerprint', 22)}${busy ? t('pairing') : t('confirm')}</button></div></section>`;
}
// What a row says in place of its switch, or under it.
const NOTIFY_TEXT = { blocked: 'nBlocked', unsupported: 'nUnsupported', home: 'nHome' };
const UNLOCK_TEXT = { ready: 'uReady', none: 'uNone', repair: 'uRepair' };
const hasSwitch = (state) => state === 'off' || state === 'on' || state === 'ready';
const rowNote = (note, tid) => (note ? `<p class="rnote" role="status" data-testid="${tid}">${t(note)}</p>` : '');
const notifySwitch = (state) => (state === 'on' || state === 'off' ? sw({ on: state === 'on', label: t('notifications'), act: state === 'on' ? 'notify-off' : 'notify-on', tid: 'notify-toggle' }) : '');
const unlockSwitch = (c, tid = 'unlock-toggle') => (hasSwitch(c.unlock) ? sw({ on: c.unlock !== 'off', label: `${t('unlockTitle')} · ${c.name}`, act: c.unlock === 'off' ? 'unlock-on' : 'unlock-off', tid, pair: c.pairId, off: !!c.unlockBusy }) : '');
// Why a phone cannot unlock is said once, in the computer's own sheet; the lists only say that it is not supported.
const unlockNote = (c, whole = false) => rowNote(c.unlock === 'none' ? (whole ? 'uNoPrf' : '') : c.unlockNote, 'unlock-note');
/** After a pairing: notifications, unlocking and, where the browser can, installing; each acts on the spot, from its own tap. */
export function paired(name, { pairId = '', notify, notifyNote = '', unlock = '', unlockBusy = false, unlockNote: note = '', canInstall = false } = {}) {
  const c = { pairId, name, unlock, unlockBusy, unlockNote: note };
  const rows = [
    `<div class="row" data-testid="notify" data-state="${notify}">${hdr({ icon: 'bell', title: t('notifications'), sub: t(NOTIFY_TEXT[notify] || 'pairedNotify'), whole: true, end: notifySwitch(notify) })}${rowNote(notifyNote, 'notify-note')}</div>`,
    unlock ? `<div class="row" data-testid="unlock-row" data-pair="${esc(pairId)}" data-state="${unlock}">${hdr({ icon: 'lock', title: t('unlockTitle'), sub: t(UNLOCK_TEXT[unlock] || 'fromDevice'), whole: true, end: unlockSwitch(c) })}${unlockNote(c)}</div>` : '',
    canInstall ? `<button class="row nav" type="button" data-act="install-go" data-testid="paired-install">${hdr({ icon: 'download', title: t('installVault'), sub: t('addHome'), end: chevron() })}</button>` : '',
  ].join('');
  return `<section class="screen" id="screen-paired" data-testid="screen-paired"><div class="scroll col pairw top48"><div class="center">${duo(true)}</div>${head(esc(t('pairedName', name)), t('pairedLead'), { center: true, tid: 'paired-title' })}<div class="list">${rows}</div></div><div class="foot"><button class="btn pri big" type="button" data-act="paired-done" data-testid="paired-done">${t('done')}</button></div></section>`;
}

// ---------- requests ----------
// The requests one assertion can approve together on the phone: a run's commands are on that list in full, and a passkey is the site's own choice.
const BATCH_KINDS = ['run', 'key', 'perm', 'ssh', 'mk', 'sign', 'app'];
/** An ssh connection that names no key yet and a run that cannot start are answered on their own, as the Vault asks. */
export const inBatch = (r) => BATCH_KINDS.includes(r.kind) && !(r.kind === 'ssh' && !r.fields.target) && !(r.kind === 'run' && (r.fields.apart === '1' || !(r.fields.commands && r.fields.commands.length)));
const rowSub = (r) => (r.kind === 'run' && r.fields.commands && r.fields.commands.length ? cmdShort(r.fields.commands[0]) : r.kind === 'ssh' && r.fields.target ? r.fields.target : subShort(r.sub));
function row(r, now, selected) {
  // An unlock sent with its request is listed with the same words as its card.
  const s = secsLeft(r, now), sel = r.key === selected, card = behindLock(r) || r;
  return `<button class="rq ${urg(s)}${sel ? ' sel' : ''}" type="button" data-act="open" data-id="${esc(r.id)}" data-pair="${esc(r.pairId)}" data-testid="request-row" data-kind="${r.kind}"${sel ? ' aria-current="true"' : ''}>${hdr({ icon: iconOf(card), title: titleOf(card), sub: rowSub(card), mono: card.kind === 'run', end: `<span class="tm ${urg(s)}" data-exp="${r.expiresAt}">${mmss(s)}</span>` })}</button>`;
}
// The one button under a list of two or more: the requests are answered one by one from the first.
const resolveAll = '<div class="bulkbar"><button class="btn pri big" type="button" data-act="resolve-all" data-testid="resolve-all">';
const notice = (note) => (note ? `<div class="allnote" role="status" data-testid="all-note">${esc(tn(note))}</div>` : '');
/**
 * `items` are all the pending requests; `groups` is one entry per paired computer: { pairId, name, state, dot, note }, `note` being what did not go through there.
 * With one computer the list is one; with several, each computer's requests sit under its name. `selected` is the request shown beside the list on a tablet.
 */
/** "Everything" standing on a computer: said on the list, with the way to stop it. */
const allLines = (groups) => groups.filter((g) => g.all).map((g) => `<div class="allline" role="status" data-testid="approve-all-line" data-pair="${esc(g.pairId)}"><span>${groups.length > 1 ? `${esc(g.name)} · ` : ''}${g.all.until === null ? t('allUntilRestart') : t('allUntil', hhmm(g.all.until))}</span><button class="lnk" type="button" data-act="allow-stop" data-pair="${esc(g.pairId)}" data-testid="approve-all-stop">${t('allStop')}</button></div>`).join('');
export function list(items, groups, now, tabN, selected = '') {
  const n = items.length, many = groups.length > 1;
  const only = !many && groups[0];
  const top = `<div class="top2"><h1 ${n ? 'data-testid="pending-count"' : ''}>${n ? t('nRequests', n) : t('requests')}</h1>${only ? dev(only.name, only.dot, only.state, 'chip') : ''}</div>`;
  let body;
  if (!n) body = `<div class="scroll empty"><div class="center emptyin"><div class="calm">${ic('check', 32, 2)}</div>${head(t('nothing'), t('nothingSub'), { center: true })}</div></div>`;
  else if (!many) body = `<div class="scroll"><div class="rqs" data-testid="request-list">${items.map((r) => row(r, now, selected)).join('')}</div></div>`;
  else {
    // In the order given: a computer whose request arrived after another's rows is named again under them.
    const runs = [];
    for (const r of items) { const last = runs[runs.length - 1]; if (last && last.pairId === r.pairId) last.rows.push(r); else runs.push({ pairId: r.pairId, rows: [r] }); }
    for (const g of groups) if (g.note && !runs.some((run) => run.pairId === g.pairId)) runs.push({ pairId: g.pairId, rows: [] });
    body = `<div class="scroll">${runs.map((run, i) => {
      const g = groups.find((one) => one.pairId === run.pairId);
      if (!g) return '';
      const last = !runs.slice(i + 1).some((other) => other.pairId === run.pairId);
      return `<div class="grp" data-testid="request-group" data-pair="${esc(g.pairId)}"><div class="gh">${dev(g.name, g.dot, g.state)}</div><div class="rqs">${run.rows.map((r) => row(r, now, selected)).join('')}</div>${last ? notice(g.note) : ''}</div>`;
    }).join('')}</div>`;
  }
  const note = only ? notice(only.note) : '';
  // Beside the list there is always one request open, so there is nothing for the button to open.
  const button = n >= 2 && !wide() ? `${resolveAll}${t('resolveAll')}</button>${note}</div>` : note ? `<div class="bulkbar">${note}</div>` : '';
  return `<section class="screen" id="screen-list" data-testid="screen-list">${withTabs(top + allLines(groups) + body + button, 'requests', tabN)}</section>`;
}

// "View all": every request one approval can answer, each with what it asks for in full, all ticked. The ones that cannot go together are not here.
const askedBy = (r) => (r.kind === 'run' || r.kind === 'app' ? r.sub : r.fields.app || r.fields.caller || r.sub);
// What a row asks for, whole: nothing that is approved is left off it. The app and the project stand above, in the row or over its group.
const asks = (r) => {
  const f = r.fields, line = (v) => (v ? `<span class="ln">${esc(v)}</span>` : ''), path = (v) => (v ? `<span class="ln m">${wrapPath(v)}</span>` : '');
  switch (r.kind) {
    case 'run': return `<span class="cm">${f.commands.map((c) => `<code>${esc(c)}</code>`).join('')}</span>${path(f.folder)}`;
    case 'key': return line(f.key);
    case 'ssh': return line(f.target);
    case 'mk': return line(f.label);
    case 'sign': return `${line(f.label)}${line(f.key)}${path(f.sha256)}`;
    case 'app': return line(t(readsWords(r)[1]));
    default: return '';
  }
};
const tick = (on) => `<span class="ck${on ? ' on' : ''}">${on ? ic('check', 16, 3) : ''}</span>`;
const reviewRow = (r, on, named) => `<button class="rl${on ? '' : ' off'}" type="button" role="checkbox" aria-checked="${on}" data-act="tick" data-key="${esc(r.key)}" data-testid="review-item" data-id="${esc(r.id)}" data-kind="${r.kind}"><span class="ico">${ic(iconOf(r), 20)}</span><span class="rt"><b>${esc(titleOf(r))}</b>${named ? `<span class="ln">${esc(askedBy(r))}</span>` : ''}${asks(r)}</span>${tick(on)}</button>`;
// Past this many, the rows stand under who asks, and no name is said twice.
const GROUP_PAST = 5;
function reviewBody(items, off) {
  const rows = (mine, named) => `<div class="gl">${mine.map((r) => reviewRow(r, !off.has(r.key), named)).join('')}</div>`;
  if (items.length <= GROUP_PAST) return rows(items, true);
  const groups = new Map();
  for (const r of items) groups.set(askedBy(r), [...(groups.get(askedBy(r)) || []), r]);
  return [...groups].map(([name, mine]) => `<div class="gp2" data-testid="review-group"><div class="gh2"><b>${esc(name)}</b><span>${mine.length}</span></div>${rows(mine, false)}</div>`).join('');
}
export const tickInner = tick;
/**
 * `off`: the keys left unticked. `name`: the computer of them all, said when more than one is linked. `computers`: when the requests are of several, one
 * entry per computer { pairId, name, items, gate, standing }, each with its own button, since each computer takes its own confirmation.
 */
export function review(items, { name = '', computers = [], off = new Set(), note = '', busy = false, sending = '', sendingPair = '', gate = false, standing = false }) {
  const ticked = items.filter((r) => !off.has(r.key)).length;
  const byComputer = computers.map((c) => {
    const n = c.items.filter((r) => !off.has(r.key)).length;
    return `<div class="gc" data-testid="review-computer" data-group="${esc(c.pairId)}"><p class="rvlead">${esc(c.name)}</p>${reviewBody(c.items, off)}<div class="gbulk"><button class="btn pri big" type="button" data-act="review-approve" data-pair="${esc(c.pairId)}" data-testid="review-approve-group" ${busy || c.gate || !n ? 'disabled' : ''}>${reviewInner(n, sending === 'approve' && sendingPair === c.pairId, c.gate, { standing: c.standing, name: c.name })}</button></div></div>`;
  }).join('');
  return `<section class="screen" id="screen-review" data-testid="screen-review">${bar('review-back', 'review-back', `<b class="of" data-testid="review-title">${t('nRequests', items.length)}</b><i></i>`)}<div class="fx" data-testid="request-scroll"><div class="rvlist">${computers.length ? byComputer : `${name ? `<p class="rvlead" data-testid="review-lead">${esc(name)}</p>` : ''}${reviewBody(items, off)}`}</div>${note ? `<div data-testid="review-note" role="status">${noteHtml(note)}</div>` : ''}</div><div class="fb2"><div class="rdhint" data-testid="scroll-hint" hidden>${t('scrollHint')}</div><div class="pairbtn"><button class="btn sec big" type="button" data-act="reject-all" data-testid="review-reject" ${busy ? 'disabled' : ''}>${sending === 'deny' ? sendingHtml() : t('rejectAll')}</button>${computers.length ? '' : `<button class="btn pri big" type="button" data-act="review-approve" data-testid="review-approve" ${busy || gate || !ticked ? 'disabled' : ''}>${reviewInner(ticked, sending === 'approve', gate, { standing })}</button>`}</div></div></section>`;
}
// Until the list was scrolled to its end the button says so.
// The fingerprint is drawn on a button only when tapping it asks for one.
const print = (standing) => (standing ? '' : ic('fingerprint', 22));
export const reviewInner = (n, sending, gate, { standing = false, name = '' } = {}) => (sending ? sendingHtml() : gate ? t('readAll') : n ? `${print(standing)}${name ? esc(t('approveOn', n, name)) : t('approveN', n)}` : t('approve'));

// The notice above the actions: a key ('timeout', 'offline') gives what happened and what to do, anything else a plain line.
const NOTICES = { timeout: 'noticeTimeout', offline: 'noticeOffline', lockedTimeout: 'noticeLockedTimeout', unlockTimeout: 'noticeUnlockTimeout' };
export const isNotice = (key) => Object.prototype.hasOwnProperty.call(NOTICES, key);
export function noteHtml(key) {
  if (!key) return '';
  let text = esc(tn(key));
  if (isNotice(key)) { const [nt, ns] = t(NOTICES[key]); text = `<b>${nt}</b> ${ns}`; }
  return `<div class="alert soft">${ic('circleAlert', 18)}<span>${text}</span></div>`;
}

const sendingHtml = () => `<span class="spin" aria-hidden="true"></span>${t('Sending')}`;
// The inside of the Approve button: the answer, or a spinner and "Sending" while the approval travels.
export function approveInner(r, { sending = false, retry = false, standing = false, allow = 'once' } = {}) {
  // A choice beyond "once" always takes the fingerprint.
  return sending ? sendingHtml() : `${print(standing && r.kind !== 'unlock' && allow === 'once')}${retry ? t('retry') : allow.startsWith('all:') ? t('approveEverything') : approveWords(r)}`;
}
// Behind a lock the button says both things it does.
const approveWords = (r) => {
  const card = behindLock(r);
  return card ? t(card.kind === 'ssh' ? 'unlockConnect' : card.kind === 'sign' ? 'unlockSign' : 'unlockApprove') : answerLabel(r, 0);
};
// The inside of the Reject button: the answer, or a spinner and "Sending" while the rejection travels.
export const denyInner = (r, { sending = false } = {}) => (sending ? sendingHtml() : answerLabel(behindLock(r) || r, 1));
const ring = (left, total, icon) => `<div class="ring"><svg viewBox="0 0 88 88" width="88" height="88" aria-hidden="true"><circle cx="44" cy="44" r="42" class="r0"/><circle cx="44" cy="44" r="42" class="r1" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${ringOffset(left, total)}" data-total="${total}" transform="rotate(-90 44 44)"/></svg><span class="ringin">${ic(icon, 32, 1.8)}</span></div>`;
// The commands of a run, whole, numbered when there are several.
const term = (r) => {
  const cm = r.kind === 'run' && r.fields.commands ? r.fields.commands : [];
  return cm.length ? `<div class="term" data-testid="commands">${cm.map((c, i) => `<div>${cm.length > 1 ? `<i>${i + 1}</i>` : ''}<code class="cmd">${esc(c)}</code></div>`).join('')}</div>` : '';
};
/** How long, in words: whole hours, minutes, or both. */
export const lengthText = (m) => (m % 60 === 0 ? t('nHours', m / 60) : m < 60 ? t('nMinutes', m) : `${t('nHours', Math.floor(m / 60))} ${t('nMinutes', m % 60)}`);
/** The words of a choice as the request carries it. */
export const allowWords = (value) => (value === 'once' ? t('allowOnce') : value === 'always' ? t('allowAlways') : value === 'all:restart' ? t('allowRestart') : t('allowFor', lengthText(+value.slice(4))));
/** The request a choice can be made on: the card itself, or the one behind a lock. Null where there is no choice. */
export const choosable = (r) => { const card = behindLock(r) || r; return card.fields.once !== '1' && GRANTED.includes(card.kind) && !(card.kind === 'ssh' && !card.fields.target) ? card : null; };
const allowRow = (r, allow, busy) => (choosable(r) ? `<button class="allowrow" type="button" data-act="allow-open" data-testid="allow" data-value="${esc(allow)}" ${busy ? 'disabled' : ''}><span>${t('choiceLabel')}</span><b>${esc(allowWords(allow))}</b>${ic('chevronDown', 16)}</button>${allow.startsWith('all:') ? `<div class="warnline" role="status" data-testid="allow-warning">${ic('triangleAlert', 18)}<span>${t('allowWarn')}</span></div>` : ''}` : '');
export function focus(r, { n, idx, note = '', busy = false, retry = false, act = 'approve', now = Date.now(), many = false, all = false, standing = false, allow = 'once' }) {
  const s = secsLeft(r, now), total = Math.max(1, Math.round((r.expiresAt - r.createdAt) / 1000));
  const card = behindLock(r) || r;
  const hero = `<div class="hero ${urg(s)}">${ring(s, total, iconOf(card))}<h1 data-testid="request-title">${esc(titleOf(card))}</h1><p data-testid="request-sub">${esc(who(card))}</p><span class="tmr${s < 3600 ? '' : ' hrs'}" data-left="${r.expiresAt}" data-testid="request-expiry">${leftHtml(s)}</span></div>`;
  // The place among the ones that wait, and the way to all of them: neither for a request that is alone.
  const nav = n > 1 ? `<b class="of" data-testid="focus-count">${t('ofN', idx + 1, n)}</b>${all ? `<button class="vt" type="button" data-act="view-all" data-testid="view-all">${t('viewAll')}</button>` : '<i></i>'}` : '';
  const sending = busy && note === 'Sending' ? act : '';
  return `<section class="screen" id="screen-focus" data-testid="screen-focus" data-kind="${card.kind}"${card === r ? '' : ' data-locked="1"'}>${bar('back', 'back', nav)}<div class="fx" data-testid="request-scroll"><div class="ib">${hero}${term(card)}${kv(focusList(card, many))}</div><div class="reqnote" role="status" data-testid="request-note" ${note && note !== 'Sending' ? '' : 'hidden'}>${noteHtml(note)}</div></div><div class="fb2"><div class="rdhint" data-testid="scroll-hint" hidden>${t('scrollHint')}</div>${card === r ? '' : `<div class="rdhint" data-testid="locked-note">${t('lockedNote')}</div>`}${allowRow(r, allow, busy)}<div class="pairbtn${card === r ? '' : ' lk'}"><button class="btn sec big" type="button" data-act="deny" data-testid="deny" ${busy ? 'disabled' : ''}>${denyInner(r, { sending: sending === 'deny' })}</button><button class="btn pri big" type="button" data-act="approve" data-testid="approve" ${busy ? 'disabled' : ''}>${approveInner(r, { sending: sending === 'approve', retry, standing, allow })}</button></div></div></section>`;
}
// Tablet: the list stays on the left, the request on the right.
export const tablet = (left, right) => `<div class="tab2" data-testid="screen-tablet"><div class="pane">${left}</div><div class="pane r">${right}</div></div>`;

// ---------- sheets ----------
function sheetFrame({ id, icon, cls = '', title, sub, body, foot }) {
  const x = `<button class="x" type="button" data-act="sheet-close" data-testid="sheet-close" aria-label="${esc(t('close'))}">${ic('x', 16)}</button>`;
  return `<div class="sheetwrap" data-act="sheet-bg" data-testid="${id}-wrap"><div class="sheet m" role="dialog" aria-modal="true" tabindex="-1" aria-label="${esc(title)}" data-testid="${id}"><div class="handle"></div><div class="hd">${hdr({ icon, cls, title, sub, end: x })}</div><div class="bd">${body}</div>${foot ? `<div class="ft row2">${foot}</div>` : ''}</div></div>`;
}
/** Custom approval times must fit in a day. Never silently widen or round a choice. */
export function customMinutes(hours, minutes) {
  if (!/^\d{1,2}$/.test(hours) || !/^\d{1,2}$/.test(minutes) || +minutes > 59) return null;
  const total = +hours * 60 + +minutes;
  return total >= 1 && total <= 1440 ? total : null;
}
/** The choices of a request. `custom` draws the hours and minutes in their place. */
export function sheetAllow({ title, value, always, minutes, custom = false }) {
  if (custom) {
    if (/^all:\d+$/.test(value)) minutes = +value.slice(4);
    const field = (id, label, n, max) => `<label class="numf"><span>${label}</span><input class="num" type="number" inputmode="numeric" min="0" max="${max}" value="${n}" data-testid="allow-${id}" id="allow-${id}"></label>`;
    return sheetFrame({
      id: 'sheet-allow', icon: 'fingerprint', title: t('allowCustom'), sub: title,
      body: `<div class="nums">${field('hours', t('hoursLabel'), Math.floor(minutes / 60), 24)}${field('minutes', t('minutesLabel'), minutes % 60, 59)}</div>`,
      foot: `<button class="btn sec big" type="button" data-act="sheet-close" data-testid="allow-cancel">${t('cancel')}</button><button class="btn pri big" type="button" data-act="allow-custom-done" data-testid="allow-accept">${t('accept')}</button>`,
    });
  }
  const option = (v, words, tid) => {
    const on = v ? v === value : typed;
    return `<button class="row opt${on ? ' on' : ''}" type="button" role="radio" aria-checked="${on}" data-act="${v ? 'allow-pick' : 'allow-custom'}"${v ? ` data-value="${esc(v)}"` : ''} data-testid="${tid}"><span>${esc(words)}</span>${on ? ic('check', 20) : ''}</button>`;
  };
  const length = `all:${minutes}`, typed = value.startsWith('all:') && value !== 'all:restart' && value !== length;
  return sheetFrame({
    id: 'sheet-allow', icon: 'fingerprint', title: t('choiceLabel'), sub: title,
    body: `<div class="list flat" role="radiogroup">${option('once', t('allowOnce'), 'allow-once')}${always ? option('always', t('allowAlways'), 'allow-always') : ''}${option(length, allowWords(length), 'allow-all')}${option('all:restart', t('allowRestart'), 'allow-restart')}${option('', typed ? allowWords(value) : t('allowCustom'), 'allow-other')}</div>`,
    foot: '',
  });
}
/** One paired computer: { pairId, name, state, pairedOn, unlock, unlockNote, unlockBusy }. */
export function sheetDevice(c) {
  const unlock = c.unlock ? `<div class="list flat"><div class="row" data-testid="sheet-unlock-row" data-state="${c.unlock}">${hdr({ icon: 'lock', title: t('unlockTitle'), sub: t(UNLOCK_TEXT[c.unlock] || 'fromDevice'), whole: true, end: unlockSwitch(c, 'sheet-unlock-toggle') })}${unlockNote(c, true)}</div></div>` : '';
  return sheetFrame({
    id: 'sheet-device', icon: 'monitor', title: c.name, sub: [c.state, c.pairedOn ? t('pairedSub', c.pairedOn) : ''].filter(Boolean).join(' · '), body: unlock,
    foot: `<button class="btn dngo big" type="button" data-act="unpair" data-pair="${esc(c.pairId)}" data-testid="unpair">${ic('unplug', 18)}${t('unpair')}</button>`,
  });
}
export function sheetUnpair(name) {
  return sheetFrame({
    id: 'sheet-unpair', icon: 'unplug', cls: 'err', title: t('unpairTitle', name), sub: t('unpairSub'),
    body: `<p class="body">${t('unpairBody')}</p>`,
    foot: `<button class="btn sec big" type="button" data-act="sheet-close" data-testid="unpair-cancel">${t('cancel')}</button><button class="btn dng big" type="button" data-act="unpair-confirm" data-testid="unpair-confirm">${t('unpair')}</button>`,
  });
}
/** platform: 'ios' | 'android' | '' (unknown: both sets of steps). `before` is the iPhone's sheet before signing in. */
export function sheetInstall({ canPrompt = false, platform = '', before = false } = {}) {
  const ios = platform === 'android' ? [] : [['install-ios', t('installStep1')], ['', t('installStep2')], ['', t('installStep3')]];
  const android = platform === 'ios' ? [] : [['install-android', t('installAndroid')]];
  const steps = `<ol class="steps">${[...ios, ...android].map(([tid, text], i) => `<li${tid ? ` data-testid="${tid}"` : ''}><b>${i + 1}</b><span>${text}</span></li>`).join('')}</ol>`;
  const foot = before
    ? `<button class="btn sec big" type="button" data-act="install-skip" data-testid="install-skip">${t('installSkip')}</button>`
    : canPrompt
      ? `<button class="btn sec big" type="button" data-act="sheet-close" data-testid="install-cancel">${t('cancel')}</button><button class="btn pri big" type="button" data-act="install-go" data-testid="install-go">${t('install')}</button>`
      : `<button class="btn sec big" type="button" data-act="sheet-close" data-testid="install-done">${t('done')}</button>`;
  return sheetFrame({ id: 'sheet-install', icon: 'download', title: t('installVault'), sub: t(before ? 'installBefore' : 'addHome'), body: steps, foot });
}

// ---------- results ----------
// kind -> title, glyph
const RES = {
  approved: ['rApproved', 'check'],
  allowed: ['rAllowed', 'check'],
  rejected: ['rRejected', 'ban'],
  denied: ['rDenied', 'ban'],
  expired: ['rExpired', 'clock'],
  answered: ['rAnswered', 'info'],
  vault: ['rFailed', 'circleAlert'],
  unlocked: ['rUnlocked', 'check'],
};
// "Answered elsewhere" says how it ended when the message says so (how: 'accepted' | 'denied'); a request that left the computer's queue ('replay')
// tells the phone nothing about the answer.
export function resultHead(kind, r, how = '') {
  const M = RES[kind];
  // An unlock answered somewhere else opened Vault: that is what matters, wherever it was answered. The title says it all but the computer.
  if (kind === 'unlocked' || (kind === 'answered' && how === 'accepted' && r.kind === 'unlock')) return { title: t('rUnlocked'), icon: 'check', line: r.comp };
  if (kind === 'answered' && how === 'accepted') return { title: t('approvedOther'), icon: 'check', line: '' };
  if (kind === 'answered' && how === 'denied') return { title: t('rejectedOther'), icon: 'ban', line: '' };
  if (kind === 'answered') return { title: t('answeredOn', r.comp), icon: M[1], line: t('openVault') };
  return { title: t(M[0]), icon: M[1], line: '' };
}
export const resultTitle = (k, r, how) => resultHead(k, r, how).title;
// Result reasons are never raw codes.
export const reasonText = (code) => { const R = t('reasons'); return typeof code === 'string' && Object.prototype.hasOwnProperty.call(R, code) ? R[code] : t('notAccepted'); };
/** The results that close by themselves; a failure and an expiry stay until they are read. */
export const closesAlone = (kind) => kind !== 'expired' && kind !== 'vault';
// An SSH server gives up on a connection after about this long: an approval that comes later is kept, and the command has to be run again.
const SSH_GIVES_UP = 120000;
const sshLate = (kind, r) => (kind === 'approved' || kind === 'unlocked') && (r.kind === 'ssh' || (r.kind === 'unlock' && r.fields.waits === 'ssh')) && Date.now() - r.createdAt >= SSH_GIVES_UP;
export function result(kind, r, { reason = '', how = '', next = false } = {}) {
  const h = resultHead(kind, r, how), tone = kind === 'vault' ? 'bad' : ['approved', 'allowed', 'unlocked'].includes(kind) ? 'good' : 'quiet';
  const line = kind === 'expired' ? t('expiredLine', Math.max(1, Math.round((r.expiresAt - r.createdAt) / 60000))) : reason ? (reason.endsWith('.') ? reason : `${reason}.`) : sshLate(kind, r) ? t('sshRepeat') : h.line || `${titleOf(r)} · ${r.comp}`;
  const button = closesAlone(kind)
    ? `<button class="btn sec big auto" type="button" data-act="result-done" data-testid="result-done"><i></i><span>${next ? t('nextRequest') : t('done')}</span></button>`
    : `<button class="btn sec big" type="button" data-act="result-done" data-testid="result-done">${t('backToRequests')}</button>`;
  return `<section class="screen glow ${tone}" id="screen-result" data-testid="screen-result" data-result="${kind}"><div class="scroll col"><div class="center mid"><div class="seal ${tone}">${ic(h.icon, 40, 2.2)}</div>${head(esc(h.title), `<span${reason ? ' data-testid="result-reason"' : ''}>${esc(line)}</span>`, { center: true, tid: 'result' })}</div></div><div class="foot">${button}</div></section>`;
}

// ---------- states ----------
export function stateScreen(kind, { name, lastSeen, tabN }) {
  const S = {
    offline: ['wifiOff', '', t('sOffline'), t('sOfflineB'), t('retry'), 'sec', 'refreshCw', 'warn', t('stOffline')],
    unreachable: ['monitorOff', 'e', t('silentTitle', name), t('silentBody', hhmm(lastSeen || 0)), t('retry'), 'sec', 'refreshCw', 'err', t('stSilent')],
    removed: ['unplug', 'e', t('removedTitle'), t('removedBody'), t('pair'), 'pri', 'plus', 'dim', t('stRemoved')],
  }[kind];
  const removed = kind === 'removed';
  return `<section class="screen" id="screen-state" data-testid="screen-state" data-state="${kind}">${withTabs(`<div class="top2"><h1>${t('requests')}</h1>${dev(name, S[7], S[8], 'chip')}</div><div class="scroll empty"><div class="center emptyin"><div class="calm ${S[1]}">${ic(S[0], 32, 1.8)}</div>${head(esc(S[2]), esc(S[3]), { center: true, tid: 'state' })}<button class="btn ${S[5]} mini" type="button" data-act="${removed ? 'removed-pair' : 'state-retry'}" data-testid="${removed ? 'state-pair' : 'state-retry'}">${ic(S[6], 18)}${S[4]}</button></div></div>`, 'requests', tabN)}</section>`;
}

// ---------- history: the outcome is a mark on the icon, so no title is cut ----------
const OUT = { auto: ['hAuto', 'good', 'check'], unlocked: ['hUnlocked', 'good', 'check'], approved: ['rApproved', 'good', 'check'], allowed: ['rAllowed', 'good', 'check'], rejected: ['rRejected', 'bad', 'x'], denied: ['rDenied', 'bad', 'x'], failed: ['rFailed', 'warn', 'circleAlert'], expired: ['rExpired', 'quiet', 'clock'] };
export const FILTERS = [['all', 'fAll'], ['approved', 'fApproved'], ['declined', 'fRejected'], ['failed', 'fFailedF'], ['expired', 'fExpiredF']];
export const inFilter = (h, f) => f === 'all' || (f === 'approved' && (h.outcome === 'approved' || h.outcome === 'allowed' || h.outcome === 'unlocked' || h.outcome === 'auto')) || (f === 'declined' && (h.outcome === 'rejected' || h.outcome === 'denied')) || (f === 'failed' && h.outcome === 'failed') || (f === 'expired' && h.outcome === 'expired');
function dayLabel(ms, now) {
  const d = new Date(ms), today = new Date(now);
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(today) - day(d)) / 86400000);
  if (diff === 0) return t('today');
  if (diff === 1) return t('yesterday');
  return dateText(ms, d.getFullYear() !== today.getFullYear());
}
const historyRow = (h) => {
  const [label, tone, glyph] = OUT[h.outcome] || OUT.failed;
  const what = h.kind === 'run' && typeof h.cmd === 'string' ? cmdShort(h.cmd) : subShort(h.sub);
  return `<div class="row" data-testid="history-row" data-outcome="${esc(h.outcome)}"><div class="mk ${tone}" aria-hidden="true">${ic(glyph, 12, 3)}</div>${hdr({ icon: iconOf(h), title: titleOf(h), sub: [t(label), what].filter(Boolean).join(' · '), end: `<span class="tm">${hhmm(h.at)}</span>` })}</div>`;
};
export function history(entries, filter, now, tabN) {
  const rows = entries.filter((h) => inFilter(h, filter));
  const groups = [];
  for (const h of rows) { const l = dayLabel(h.at, now); const g = groups[groups.length - 1]; if (g && g[0] === l) g[1].push(h); else groups.push([l, [h]]); }
  const chips = entries.length ? `<div class="chips">${FILTERS.map(([id, l]) => `<button class="fchip ${filter === id ? 'on' : ''}" type="button" data-act="filter" data-f="${id}" data-testid="filter-${id}" aria-pressed="${filter === id}">${t(l)}</button>`).join('')}</div>` : '';
  const body = rows.length
    ? `<div class="scroll"><div class="cols">${groups.map(([d, hs]) => `<div class="blk"><div class="sect"><span>${d}</span></div><div class="list">${hs.map(historyRow).join('')}</div></div>`).join('')}</div></div>`
    : `<div class="scroll empty"><div class="center emptyin"><div class="calm">${ic('history', 32, 1.8)}</div>${head(t('noHistory'), t('noHistoryRest'), { center: true, tid: 'history-empty' })}</div></div>`;
  return `<section class="screen" id="screen-history" data-testid="screen-history">${withTabs(`<div class="top2"><h1>${t('history')}</h1></div>${chips}${body}`, 'history', tabN)}</section>`;
}

// ---------- settings ----------
// Under each computer, its unlocking: a switch where there is one to turn, words where there is not.
function unlockLine(c) {
  if (!c.unlock) return '';
  const words = UNLOCK_TEXT[c.unlock];
  return `<div class="row sub" data-testid="unlock-row" data-pair="${esc(c.pairId)}" data-state="${c.unlock}"><span class="ul">${t('unlockTitle')}${words ? `<small>${t(words)}</small>` : ''}</span>${unlockSwitch(c)}</div>${unlockNote(c)}`;
}
/** `computers`: { pairId, name, state, dot, unlock, unlockNote, unlockBusy } per paired computer; `notify` is 'on', 'off', 'blocked', 'unsupported' or 'home'. */
export function settings({ email, computers, notify, notifyNote = '', install, version, tabN }) {
  const comp = computers.map((c) => `<div class="pc"><div class="row" data-testid="computer">${hdr({ icon: 'monitor', title: c.name, sub: c.state, whole: true, end: `<button class="dots" type="button" data-act="device" data-pair="${esc(c.pairId)}" data-testid="computer-options" aria-label="${esc(t('optionsFor', c.name))}">${ic('ellipsis', 20)}</button>` })}</div>${unlockLine(c)}</div>`).join('');
  const add = `<button class="row nav" type="button" data-act="settings-pair" data-testid="settings-pair">${hdr({ icon: 'plus', cls: 'gold', title: computers.length ? t('pairAnother') : t('pairTitle') })}</button>`;
  const installRow = install ? `<button class="install" type="button" data-act="install" data-testid="install-row">${hdr({ icon: 'download', title: t('installVault'), sub: t(notify === 'home' ? 'installSub' : 'addHome'), whole: true, end: chevron() })}</button>` : '';
  return `<section class="screen" id="screen-settings" data-testid="screen-settings">${withTabs(`<div class="top2"><h1>${t('settings')}</h1></div><div class="scroll"><div class="cols">${installRow ? `<div class="blk">${installRow}</div>` : ''}<div class="blk"><div class="sect ${install ? '' : 'first'}"><span>${t('computers')}</span></div><div class="list" data-testid="computers">${comp}${add}</div></div>
<div class="blk"><div class="sect"><span>${t('notifications')}</span></div><div class="list"><div class="row" data-testid="notify" data-state="${notify}">${hdr({ icon: 'bell', title: t('newRequests'), sub: t(NOTIFY_TEXT[notify] || 'tellHere'), whole: true, end: notifySwitch(notify) })}${rowNote(notifyNote, 'notify-note')}</div></div></div>
<div class="blk"><div class="sect"><span>${t('account')}</span></div><div class="list"><div class="row" data-testid="account">${hdr({ icon: 'userRound', title: 'Cosmic', sub: email, whole: true, end: `<button class="lnk" type="button" data-act="signout" data-testid="signout">${t('signOut')}</button>` })}</div></div></div></div>
<p class="ver" data-testid="version">${esc(version)}</p></div>`, 'settings', tabN)}</section>`;
}

export function unsupported() {
  return `<section class="screen" id="screen-unsupported" data-testid="screen-unsupported"><div class="center mid"><div class="seal bad">${ic('triangleAlert', 40, 1.8)}</div>${head(t('unsupported'), t('unsupportedBody'), { center: true, tid: 'unsupported' })}</div></section>`;
}
