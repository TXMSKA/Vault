// Vault phone app: screen templates. Pure functions returning HTML strings.
// No inline style or script anywhere (the CSP forbids both): layout lives in style.css, sizes are set by app.js through the CSSOM.
import { ICONS } from './icons.js';
import { t, tn, dateText, titleOf } from './i18n.js';
import { shown, cmdShort } from './text.js';
export { cmdShort };

// Every text that reaches the screen goes through here, so hidden and direction characters of a request show as escapes (text.js).
export const esc = (s) => shown(String(s)).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const ic = (n, s = 20, w = 2) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n] || ''}</svg>`;
export const mmss = (s) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
const p2 = (n) => String(n).padStart(2, '0');
export const hhmm = (ms) => { const d = new Date(ms); return p2(d.getHours()) + ':' + p2(d.getMinutes()); };
export const secsLeft = (r, now) => Math.max(0, Math.ceil((r.expiresAt - now) / 1000));

// kind -> glyph and the two answers (primary, secondary)
export const KINDS = {
  run: { icon: 'squareTerminal', a: ['Approve', 'Reject'] },
  ssh: { icon: 'squareTerminal', a: ['Approve', 'Reject'] },
  key: { icon: 'keyRound', a: ['Allow', 'Deny'] },
  perm: { icon: 'download', a: ['Allow', 'Deny'] },
  unlock: { icon: 'lock', a: ['Unlock', 'Reject'] },
  mk: { icon: 'passkey', a: ['Approve', 'Reject'] },
  sign: { icon: 'signature', a: ['Approve', 'Reject'] },
  passkey: { icon: 'passkey', a: ['Approve', 'Reject'] },
  generic: { icon: 'shield', a: ['Approve', 'Reject'] },
};
// The canonical (English) answers drive the logic; answerLabel is what the person reads.
export const answers = (r) => KINDS[r.kind].a;
const ANSWER_KEY = { Approve: 'approve', Reject: 'reject', Allow: 'allow', Deny: 'deny', Unlock: 'unlock' };
export const answerLabel = (r, i) => t(ANSWER_KEY[KINDS[r.kind].a[i]]);

// ---------- parts ----------
export function hdr({ icon = 'squareTerminal', cls = '', title, sub, mono, third = '', end = '', noico, id = '', tid = '', whole = false }) {
  const tt = tid ? ` data-testid="${tid}-title"` : '';
  const st = tid ? ` data-testid="${tid}-sub"` : '';
  return `<div class="hdr${whole ? ' whole' : ''}" data-hdr="${esc(id)}"><div class="ico ${noico ? 'none' : ''} ${cls}">${noico ? '' : ic(icon, 20)}</div><div class="tx"><div class="t" title="${esc(title)}"${tt}>${esc(title)}</div>${sub != null && sub !== '' ? `<div class="s ${mono ? 'mono' : ''}" title="${esc(sub)}"${st}>${esc(sub)}</div>` : ''}${third ? `<div class="s3" title="${esc(third)}">${esc(third)}</div>` : ''}</div>${end ? `<div class="end">${end}</div>` : ''}</div>`;
}
// A path value (p) is escaped first, then may break only after a backslash or a slash.
const wrapPath = (v) => esc(v).replace(/([\\/])/g, '$1<wbr>');
const fact = (l, v, m, p) => `<div class="fact"><span class="l">${l}</span><span class="v ${m ? 'm' : ''} ${p ? 'path' : ''}">${p ? wrapPath(v) : esc(v)}</span></div>`;
const tl = (r, now) => { const s = secsLeft(r, now); return `<span class="tl ${s < 30 ? 'urg' : ''}" data-exp="${r.expiresAt}">${mmss(s)}</span>`; };
const chip = (name, st = '') => `<span class="chip" data-testid="chip"><i class="dot ${st}"></i><span>${esc(name)}</span></span>`;
// the first command of a run, shown as the third line of a row
const cmdLine = (r) => (r.kind === 'run' && r.fields && r.fields.commands && r.fields.commands.length ? cmdShort(r.fields.commands[0]) : '');
// Under 360 px the subtitle of a row is the agent only ("agent · project" becomes "agent").
export const narrow = () => document.body.classList.contains('narrow');
export const subShort = (sub) => (narrow() && typeof sub === 'string' && sub.includes(' · ') ? sub.split(' · ')[0] : sub);
const back = (title, { act = 'back', tid = 'back', right = '', root = false } = {}) =>
  `<div class="top tight"><div class="bkrow">${root ? '' : `<button class="bkbtn" type="button" data-act="${act}" data-testid="${tid}" aria-label="${esc(t('back'))}">${ic('arrowLeft', 24)}</button>`}<span class="bktitle ${root ? 'root' : ''}">${title}</span></div>${right}</div>`;
const KEYHOLE = 'M50 16 A20 20 0 0 1 60 53.32 L65 84 H35 L40 53.32 A20 20 0 0 1 50 16 Z';
const mark = (s) => `<svg width="${s}" height="${s}" viewBox="0 0 100 100" aria-hidden="true"><path d="${KEYHOLE}" fill="currentColor"/></svg>`;
export const small = () => document.body.classList.contains('small');

// ---------- facts ----------
// Lists of [label, value, mono, path]: what the request card shows. The card always ends with Asked.
// What waits behind a request to unlock: the request that goes on once Vault opens, and the one Reject turns down.
const waitsText = (f) => [f.waits === 'ssh' ? t('tConnect') : f.waits === 'ask' ? t('tAsk') : titleOf({ kind: f.waits, title: f.action || '', fields: f }), f.what].filter(Boolean).join(' · ');
export function focusList(r) {
  const f = r.fields;
  const comp = [t('fComputer'), r.comp];
  const asked = [t('fAsked'), hhmm(r.createdAt)];
  switch (r.kind) {
    case 'run': return [...(f.folder ? [[t('fFolder'), f.folder, 1, 1]] : []), comp, asked];
    case 'ssh': return [f.target ? [t('fTarget'), f.target, 1] : [t('fApp'), f.app || r.sub], comp, asked];
    case 'key': return [[t('fApp'), f.app || ''], [t('fKey'), f.key || ''], comp, asked];
    case 'mk': return [[t('fKey'), f.label || ''], comp, asked];
    case 'sign': return [[t('fLabel'), f.label || ''], [t('fSha'), f.sha256 || '', 1], comp, asked];
    case 'passkey': return [[t('fSite'), f.site || ''], [t('fAccount'), f.account || ''], comp, asked];
    case 'perm': return [[t('fApp'), f.app || ''], comp, asked];
    case 'unlock': return [[t('fApp'), f.app || ''], ...(f.reason ? [[t('fReason'), f.reason]] : []), ...(f.waits ? [[t('fWaits'), waitsText(f)]] : []), comp, asked];
    default: return [comp, asked];
  }
}
const factsOf = (list) => list.map(([l, v, m, p]) => fact(l, v, m, p)).join('');
export const focusFacts = (r) => factsOf(focusList(r));

// ---------- tabs ----------
export function tabs(on, n) {
  const T = [['requests', t('requests'), 'inbox'], ['history', t('history'), 'history'], ['settings', t('settings'), 'settings2']];
  return `<nav class="tabs" aria-label="${esc(t('sections'))}">${T.map(([k, l, i]) => `<button class="tab ${on === k ? 'on' : ''}" type="button" data-act="tab" data-tab="${k}" data-testid="tab-${k}" ${on === k ? 'aria-current="page"' : ''}>${ic(i, 24, on === k ? 2.2 : 1.8)}<span>${l}</span>${k === 'requests' && n ? `<b class="badge" data-testid="badge-count">${n}</b>` : ''}</button>`).join('')}</nav>`;
}

// ---------- screens ----------
export function welcome({ note = '', busy = false } = {}) {
  return `<section class="screen" id="screen-welcome" data-testid="screen-welcome"><div class="center wl"><img class="wl-ico" src="/assets/vault-icon.svg" width="112" height="112" alt=""><div class="display wl-title">Vault</div><p class="wl-sub">${t('welcomeSub')}</p></div><div class="wl-foot">${note ? `<p class="note err wl-note" role="status" data-testid="signin-note">${t(note)}</p>` : ''}<button class="btn cosmic" type="button" data-act="signin" data-testid="signin" ${busy ? 'disabled' : ''}>${busy ? `<span class="spin" aria-hidden="true"></span>${t('signingIn')}` : `<img src="/assets/cosmic-mark-small.svg" width="24" height="24" alt="">${t('signIn')}`}</button><span class="fine">${t('cosmicNeeded')}</span></div></section>`;
}

export function pairChoice() {
  return `<section class="screen" id="screen-pair" data-testid="screen-pair">${back(t('pair'), { act: 'pair-home', tid: 'pair-back' })}<div class="scroll col gap16"><p class="body lead"><span class="first">${t('pairLead')}</span> ${t('pairLeadRest')}</p>
<div class="acts pairacts"><button class="card choice" type="button" data-act="pair-scan" data-testid="pair-scan"><span class="cico">${ic('scan', 32, 1.6)}</span>${t('scan')}</button><button class="card choice" type="button" data-act="pair-code" data-testid="pair-code"><span class="cico dimmer">${ic('hash', 32, 1.6)}</span>${t('code')}</button></div></div></section>`;
}
export function scan() {
  return `<section class="screen scan" id="screen-scan" data-testid="screen-scan"><video class="cam" data-testid="scan-video" playsinline muted></video><div class="scan-ui"><div class="top"><span class="bktitle">${t('scan')}</span><button class="closebtn" type="button" data-act="scan-close" data-testid="scan-close" aria-label="${esc(t('close'))}">${ic('x', 22)}</button></div><div class="frame"><i class="c1"></i><i class="c2"></i><i class="c3"></i><i class="c4"></i><div class="beam"></div></div><div class="scan-foot"><p class="scan-msg" data-testid="scan-note">${t('scanMsg')}</p><button class="btn sec glass" type="button" data-act="pair-code" data-testid="scan-code">${ic('hash', 20)}${t('code')}</button></div></div></section>`;
}
// The code note: a key ('checking', 'invalid', 'offline') or nothing.
export function codeNoteHtml(key) {
  if (key === 'checking') return `<span class="spin" aria-hidden="true"></span>${t('codeChecking')}`;
  if (key === 'invalid') return t('codeInvalid');
  if (key === 'offline') return t('codeOffline');
  return '';
}
export function codeScreen(key = '') {
  return `<section class="screen" id="screen-code" data-testid="screen-code">${back(t('code'), { act: 'pair-back', tid: 'code-back' })}<div class="col gap16 codebody"><p class="body lead"><span class="first">${t('codeLead')}</span></p>
<div class="fields ${key === 'invalid' ? 'bad' : ''}">${[1, 2, 3].map((i) => `<input class="field" data-testid="code-${i}" data-i="${i}" maxlength="4" placeholder="XXXX" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" inputmode="text" enterkeyhint="${i === 3 ? 'go' : 'next'}" aria-label="${esc(t('codePart', i))}">`).join('')}</div>
<p class="note ${key === 'checking' ? 'soft' : 'err'}" data-testid="code-note" ${key ? '' : 'hidden'}>${codeNoteHtml(key)}</p>
<button class="btn pri fixed" type="button" data-act="code-submit" data-testid="code-pair" disabled>${t('pair')}</button></div></section>`;
}
export function confirm({ name = 'Vault', sub = t('onYourComputer'), note = '', busy = false } = {}) {
  return `<section class="screen" id="screen-confirm" data-testid="screen-confirm">${back(t('passkey'), { act: 'pair-back', tid: 'confirm-back' })}<div class="scroll col gap16"><div class="card">${hdr({ icon: 'monitor', title: name, sub, id: 'confirm' })}</div><p class="body lead"><span class="first">${t('confirmLead')}</span> ${t('confirmRest')}</p><p class="note err" data-testid="confirm-note" ${note ? '' : 'hidden'}>${esc(tn(note))}</p></div><div class="foot"><button class="btn pri" type="button" data-act="confirm" data-testid="confirm" ${busy ? 'disabled' : ''}>${ic('fingerprint', 22)}${busy ? t('pairing') : t('confirm')}</button></div></section>`;
}
export function paired(name) {
  return `<section class="screen" id="screen-paired" data-testid="screen-paired"><div class="center mid gap20"><div class="rbadge ok">${ic('check', 44, 2)}</div><div class="display" data-testid="paired-title">${t('paired')}</div><div class="card wide">${hdr({ icon: 'monitor', title: name, sub: t('passkeySetUp'), id: 'paired' })}</div></div><div class="foot"><button class="btn pri" type="button" data-act="paired-done" data-testid="paired-done">${t('done')}</button></div></section>`;
}

// The requests one assertion can approve together on the phone: a run is read to its end on its own card first, and a passkey is the site's own choice.
const BATCH_KINDS = ['key', 'perm', 'ssh', 'mk', 'sign'];
/** An ssh connection that names no key yet is answered on its own, as the Vault asks: its key is not known when it is approved. */
export const inBatch = (r) => BATCH_KINDS.includes(r.kind) && !(r.kind === 'ssh' && !r.fields.target);
// Approve all and Reject all, from two requests of one computer that can be answered together; the one in flight shows the spinner, and a note says
// what did not go through. Approve all opens the review first.
function allBar({ batch = 0, act = '', note = '', pairId = '', busy = false }) {
  if (batch < 2 && !note) return '';
  const spin = () => `<span class="spin" aria-hidden="true"></span>${t('Sending')}`, off = busy || !!act ? 'disabled' : '';
  const buttons = batch >= 2 ? `<div class="allrow"><button class="btn pri" type="button" data-act="approve-all" data-pair="${esc(pairId)}" data-testid="approve-all" ${off}>${act === 'approve' ? spin() : `${ic('fingerprint', 20)}${t('approveAll', batch)}`}</button><button class="btn sec" type="button" data-act="reject-all" data-pair="${esc(pairId)}" data-testid="reject-all" ${off}>${act === 'deny' ? spin() : t('rejectAll', batch)}</button></div>` : '';
  return `<div class="allbar" data-testid="all-bar">${buttons}${note ? `<div class="allnote" role="status" data-testid="all-note">${esc(tn(note))}</div>` : ''}</div>`;
}
const row = (r, now, i) => `<button class="row mrow" type="button" data-act="open" data-id="${esc(r.id)}" data-pair="${esc(r.pairId)}" data-testid="request-row" data-kind="${r.kind}">${hdr({ icon: KINDS[r.kind].icon, title: titleOf(r), sub: subShort(r.sub), mono: r.mono, third: cmdLine(r), end: tl(r, now), id: 'row-' + i })}</button>`;
/**
 * `items` are all the pending requests; `groups` is one entry per paired computer: { pairId, name, state, dot, batch, act, note }.
 * With one computer the list is one; with several, each computer's requests sit under its name with its own buttons.
 */
export function list(items, groups, now, tabN, busy = false) {
  const n = items.length, many = groups.length > 1;
  const worst = groups.find((g) => g.dot);
  const head = many ? chip(t('nComputers', groups.length), worst ? worst.dot : '') : chip(groups[0] ? groups[0].name : 'Vault');
  let body = `<div class="top"><div><h1>${t('requests')}</h1><div class="sub" ${n ? 'data-testid="pending-count"' : 'aria-hidden="true"'}>${n ? t('pending', n) : '&nbsp;'}</div></div>${head}</div>`;
  if (!many && groups[0]) body += allBar({ ...groups[0], busy });
  if (!n) body += `<div class="scroll empty"><div class="center gap16 emptyin"><div class="bigico">${ic('inbox', 32, 1.8)}</div><p class="body narrow"><span class="first">${t('emptyList')}</span> ${t('emptyListRest')}</p></div></div>`;
  else if (!many) body += `<div class="scroll"><div class="list" data-testid="request-list">${items.map((r, i) => row(r, now, i)).join('')}</div><p class="hint">${t('tapHint')}</p></div>`;
  else {
    let k = 0;
    body += `<div class="scroll">${groups.map((g) => {
      const mine = items.filter((r) => r.pairId === g.pairId);
      if (!mine.length && !g.note) return '';
      return `<div class="group" data-testid="request-group" data-pair="${esc(g.pairId)}"><div class="ghead"><span class="gname">${esc(g.name)}</span>${g.state ? `<span class="gstate"><i class="dot ${g.dot}"></i>${g.state}</span>` : ''}</div>${allBar({ ...g, busy })}${mine.length ? `<div class="list">${mine.map((r) => row(r, now, k++)).join('')}</div>` : ''}</div>`;
    }).join('')}<p class="hint">${t('tapHint')}</p></div>`;
  }
  return `<section class="screen" id="screen-list" data-testid="screen-list">${body}${tabs('requests', tabN)}</section>`;
}

// The review before Approve all: every request whole, a signing with its file label and SHA-256. Approve waits until the end was read.
const reviewFacts = (r) => {
  const f = r.fields, who = f.app || f.caller;
  const extra = r.kind === 'sign' ? [[t('fApp'), who || ''], [t('fKey'), f.key || '']] : r.kind === 'mk' || (r.kind === 'ssh' && f.target) ? [[t('fApp'), who || '']] : [];
  return factsOf([...extra.filter(([, v]) => v), ...focusList(r).filter(([l]) => !(r.kind === 'sign' && l === t('fKey')))]);
};
export function review(items, { name, note = '', busy = false, sending = false }) {
  const cards = items.map((r, i) => `<div class="card ib" data-testid="review-item" data-id="${esc(r.id)}" data-kind="${r.kind}">${hdr({ icon: KINDS[r.kind].icon, title: titleOf(r), sub: r.kind === 'ssh' ? r.fields.target || r.sub : r.sub, id: 'review-' + i, whole: true })}<div class="facts ibf">${reviewFacts(r)}</div></div>`).join('');
  return `<section class="screen" id="screen-review" data-testid="screen-review">${back(t('review'), { act: 'review-back', tid: 'review-back' })}<div class="tleft"><span data-testid="review-lead">${esc(name)} · ${t('reviewLead', items.length)}</span></div><div class="fx" data-testid="request-scroll"><div class="rvlist">${cards}</div>${note ? `<div class="note err" role="status" data-testid="review-note">${noteHtml(note)}</div>` : ''}</div><div class="fb"><div class="rdhint" data-testid="scroll-hint" hidden>${ARROW_DOWN}${t('reviewHint')}</div><button class="btn pri big fixed" type="button" data-act="review-approve" data-testid="review-approve" ${busy ? 'disabled' : ''}>${reviewInner(items.length, sending)}</button><button class="btn sec fixed" type="button" data-act="review-back" data-testid="review-cancel" ${busy ? 'disabled' : ''}>${t('cancel')}</button></div></section>`;
}
export const reviewInner = (n, sending) => (sending ? sendingHtml() : `${ic('fingerprint', 22)}${t('approveAll', n)}`);

// The notice above the actions: a key ('timeout', 'offline') gives a block, anything else a plain line.
const NOTICES = { timeout: 'noticeTimeout', offline: 'noticeOffline', lockedTimeout: 'noticeLockedTimeout', unlockTimeout: 'noticeUnlockTimeout' };
export const isNotice = (key) => Object.prototype.hasOwnProperty.call(NOTICES, key);
export function noteHtml(key) {
  if (!isNotice(key)) return esc(tn(key || ''));
  const [nt, ns] = t(NOTICES[key]);
  return `<div class="notice"><span class="nico">${ic('circleAlert', 16)}</span><div><div class="nt">${nt}</div><div class="ns">${ns}</div></div></div>`;
}

const ARROW_DOWN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>';
const sendingHtml = () => `<span class="spin" aria-hidden="true"></span>${t('Sending')}`;
// The inside of the Approve button: the answer, or a spinner and "Sending" while the approval travels.
export function approveInner(r, { sending = false, retry = false } = {}) {
  return sending ? sendingHtml() : `${ic('fingerprint', 22)}${retry ? t('retry') : answerLabel(r, 0)}`;
}
// The inside of the Reject button: the answer, or a spinner and "Sending" while the rejection travels.
export const denyInner = (r, { sending = false } = {}) => (sending ? sendingHtml() : answerLabel(r, 1));
export function focus(r, { n, idx, note = '', busy = false, retry = false, act = 'approve', now = Date.now() }) {
  const fr = r.kind === 'ssh' ? { ...r, sub: t('askedAt', hhmm(r.createdAt)), mono: false } : r;
  const cm = r.kind === 'run' && r.fields.commands ? r.fields.commands : [];
  const cmds = cm.length ? `<div class="cmds" data-testid="commands">${cm.map((c, i) => `<div class="cmdb">${cm.length > 1 ? `<div class="cmdh">${t('commandOf', i + 1, cm.length)}</div>` : ''}<div class="cmd">${esc(c)}</div></div>`).join('')}</div>` : '';
  const info = `<div class="card ib">${hdr({ icon: KINDS[r.kind].icon, title: titleOf(fr), sub: fr.sub, mono: fr.mono, id: 'focus', tid: 'request' })}${cmds}<div class="facts ibf">${focusFacts(r)}</div></div>`;
  const s = secsLeft(r, now);
  const left = `<div class="tleft ${s < 60 ? 'urg' : ''}" data-left="${r.expiresAt}">${ic('clock', 16)}<span data-testid="request-expiry">${t('left', mmss(s))}</span></div>`;
  const right = n > 1 ? `<div class="hright"><span class="cnt" data-testid="focus-count">${t('ofN', idx + 1, n)}</span><button class="nextico" type="button" data-act="next" data-testid="next" aria-label="${esc(t('nextRequest'))}">${ic('chevronRight', 24)}</button></div>` : '';
  const isBlock = isNotice(note);
  const sending = busy && note === 'Sending' ? act : '';
  return `<section class="screen" id="screen-focus" data-testid="screen-focus" data-kind="${r.kind}">${back(t('request'), { right })}${left}<div class="fx" data-testid="request-scroll">${info}<div class="note ${isBlock || !note || note === 'Sending' ? '' : 'err'}" data-testid="request-note" ${note && note !== 'Sending' ? '' : 'hidden'}>${noteHtml(note)}</div></div><div class="fb"><div class="rdhint" data-testid="scroll-hint" hidden>${ARROW_DOWN}${t('scrollHint')}</div><button class="btn pri big fixed" type="button" data-act="approve" data-testid="approve" ${busy ? 'disabled' : ''}>${approveInner(r, { sending: sending === 'approve', retry })}</button><button class="btn sec fixed" type="button" data-act="deny" data-testid="deny" ${busy ? 'disabled' : ''}>${denyInner(r, { sending: sending === 'deny' })}</button></div></section>`;
}

// bottom sheets (modal-spec.md section 9)
function sheetFrame({ id, hdrHtml, body, footer, label }) {
  return `<div class="sheetwrap" data-act="sheet-bg" data-testid="${id}-wrap"><div class="sheet m" role="dialog" aria-modal="true" tabindex="-1" aria-label="${esc(label)}" data-testid="${id}"><div class="handle"></div><div class="hd">${hdrHtml}</div><div class="bd">${body}</div><div class="ft">${footer}</div></div></div>`;
}
const xbtn = `<button class="x" type="button" data-act="sheet-close" data-testid="sheet-close" aria-label="${esc(t('close'))}">${ic('x', 16)}</button>`;
export function sheetUnpair(name) {
  return sheetFrame({
    id: 'sheet-unpair', label: t('unpair'),
    hdrHtml: hdr({ icon: 'unplug', cls: 'err', title: t('unpair'), sub: name, end: xbtn, id: 'sheet-unpair' }),
    body: `<p class="body"><span class="first">${esc(t('unpairLead', name))}</span></p><div class="list-d body"><div class="li">${t('unpair1')}</div><div class="li">${t('unpair2')}</div><div class="li">${t('unpair3')}</div></div>`,
    footer: `<button class="btn sec" type="button" data-act="sheet-close" data-testid="unpair-cancel">${t('cancel')}</button><button class="btn dng" type="button" data-act="unpair-confirm" data-testid="unpair-confirm">${t('unpair')}</button>`,
  });
}
// platform: 'ios' | 'android' | '' (unknown: both sets of steps)
export function sheetInstall({ canPrompt, platform = '' }) {
  const steps = (platform !== 'android' ? `<div class="li" data-testid="install-ios">${t('installIos')}</div><div class="li" data-testid="install-notify">${t('installNotify')}</div>` : '') + (platform !== 'ios' ? `<div class="li" data-testid="install-android">${t('installAndroid')}</div>` : '');
  return sheetFrame({
    id: 'sheet-install', label: t('install'),
    hdrHtml: hdr({ icon: 'download', title: t('install'), sub: t('addHome'), end: xbtn, id: 'sheet-install' }),
    body: `<p class="body"><span class="first">${t('installLead')}</span> ${t('installRest')}</p><div class="list-d body">${steps}</div>`,
    footer: canPrompt
      ? `<button class="btn sec" type="button" data-act="sheet-close" data-testid="install-cancel">${t('cancel')}</button><button class="btn pri" type="button" data-act="install-go" data-testid="install-go">${t('install')}</button>`
      : `<button class="btn pri" type="button" data-act="sheet-close" data-testid="install-done">${t('done')}</button>`,
  });
}

// Offered once after pairing; the passkey is asked only from the tap. `note` says why the last try did not work, and `busy` waits for the passkey.
export function sheetUnlock(name, { note = '', busy = false } = {}) {
  return sheetFrame({
    id: 'sheet-unlock', label: t('unlockTitle'),
    hdrHtml: hdr({ icon: 'lock', title: t('unlockTitle'), sub: name, end: xbtn, id: 'sheet-unlock' }),
    body: `<p class="body"><span class="first">${esc(t('unlockLead', name))}</span> ${t('unlockRest')}</p>${note ? `<p class="note err" role="status" data-testid="unlock-note">${t(note)}</p>` : ''}`,
    footer: `<button class="btn sec" type="button" data-act="sheet-close" data-testid="unlock-later">${t('notNow')}</button><button class="btn pri" type="button" data-act="unlock-on" data-testid="unlock-activate" ${busy ? 'disabled' : ''}>${busy ? '<span class="spin" aria-hidden="true"></span>' : ic('fingerprint', 20)}${t('activate')}</button>`,
  });
}

// Asked once after pairing; the permission itself only from the tap.
export function sheetNotify() {
  return sheetFrame({
    id: 'sheet-notify', label: t('notifications'),
    hdrHtml: hdr({ icon: 'bell', title: t('notifications'), sub: t('notifySub'), end: xbtn, id: 'sheet-notify' }),
    body: `<p class="body"><span class="first">${t('notifyLead')}</span> ${t('notifyRest')}</p>`,
    footer: `<button class="btn sec" type="button" data-act="sheet-close" data-testid="notify-later">${t('notNow')}</button><button class="btn pri" type="button" data-act="notify-on" data-testid="notify-on">${t('turnOn')}</button>`,
  });
}

// ---------- results ----------
// kind -> title, glyph, line under the title ('' = none), badge style
const RES = {
  approved: ['rApproved', 'check', '', 'solid'],
  allowed: ['rAllowed', 'check', '', 'solid'],
  rejected: ['rRejected', 'ban', 'lRejected', 'bad'],
  denied: ['rDenied', 'ban', 'lDenied', 'bad'],
  expired: ['rExpired', 'clock', 'lExpired', 'dim'],
  answered: ['rAnswered', 'info', '', 'dim'],
  vault: ['rFailed', 'circleAlert', 'lFailed', 'bad'],
  unlocked: ['rUnlocked', 'check', '', 'solid'],
};
// "Answered elsewhere" says how it ended when the message says so (how: 'accepted' | 'denied'); a request that left the computer's queue ('replay')
// tells the phone nothing about the answer.
export function resultHead(kind, r, how = '') {
  const M = RES[kind];
  // An unlock answered somewhere else opened Vault: that is what matters, wherever it was answered.
  if (kind === 'answered' && how === 'accepted' && r.kind === 'unlock') return { title: t('rUnlocked'), icon: 'check', line: '', badge: M[3] };
  if (kind === 'answered' && how === 'accepted') return { title: t('approvedOther'), icon: 'check', line: '', badge: M[3] };
  if (kind === 'answered' && how === 'denied') return { title: t('rejectedOther'), icon: 'ban', line: '', badge: M[3] };
  if (kind === 'answered') return { title: t('answeredOn', r.comp), icon: M[1], line: t('openVault'), badge: M[3] };
  return { title: t(M[0]), icon: M[1], line: M[2] ? t(M[2]) : '', badge: M[3] };
}
export const resultTitle = (k, r, how) => resultHead(k, r, how).title;
// Result reasons are never raw codes.
export const reasonText = (code) => { const R = t('reasons'); return typeof code === 'string' && Object.prototype.hasOwnProperty.call(R, code) ? R[code] : t('notAccepted'); };
export function result(kind, r, { reason = '', at = Date.now(), how = '' } = {}) {
  const M = RES[kind];
  const h = resultHead(kind, r, how);
  const line = h.line;
  return `<section class="screen" id="screen-result" data-testid="screen-result" data-result="${kind}"><div class="center mid gap20"><div class="rbadge ${M[3]}">${ic(h.icon, M[3] === 'solid' ? 48 : 44, M[3] === 'solid' ? 2.4 : 1.8)}</div><div class="display" data-testid="result">${esc(h.title)}</div>${line ? `<p class="body narrow big"><span class="first">${esc(line)}</span></p>` : ''}
<div class="card wide">${hdr({ icon: KINDS[r.kind].icon, title: titleOf(r), sub: r.sub, mono: r.mono, id: 'result-' + kind })}<div class="facts topgap">${fact(t('fComputer'), r.comp)}${fact(t('decided'), hhmm(at))}${reason ? `<div class="fact"><span class="l">${t('reason')}</span><span class="v" data-testid="result-reason">${esc(reason)}</span></div>` : ''}</div></div></div><div class="foot"><button class="btn pri" type="button" data-act="result-done" data-testid="result-done">${t('done')}</button></div></section>`;
}

// ---------- states ----------
export function stateScreen(kind, { name, lastSeen, tabN, hasPrompt, unlocks = false }) {
  const S = {
    offline: ['wifiOff', '', t('sOffline'), t('sOfflineA'), t('sOfflineB'), t('retry'), 'sec', 'warn', name, 'requests'],
    unreachable: ['monitorOff', '', t('sUnreachable'), esc(t('sUnreachableA', name)), t(unlocks ? 'sUnreachableLocked' : 'sUnreachableB'), t('retry'), 'sec', 'err', name, 'requests'],
    removed: ['unplug', 'err', t('sRemoved'), t('sRemovedA'), t('sRemovedB'), t('pair'), 'pri', 'dim', t('unpaired'), null],
  }[kind];
  const lastSeenHtml = kind === 'unreachable' && lastSeen ? `<div class="facts neg">${fact(t('lastSeen'), hhmm(lastSeen))}</div>` : '';
  const top = `<div class="top"><div><h1>${t('requests')}</h1></div>${chip(S[8], S[7])}</div>`;
  return `<section class="screen" id="screen-state" data-testid="screen-state" data-state="${kind}">${top}<div class="scroll empty"><div class="center gap16 emptyin wide"><div class="bigico ${S[1]}">${ic(S[0], 32, 1.8)}</div><div class="display" data-testid="state">${S[2]}</div><p class="body narrow"><span class="first">${S[3]}</span> ${S[4]}</p>${lastSeenHtml}<button class="btn ${S[6]} fixed" type="button" data-act="${kind === 'removed' ? 'removed-pair' : 'state-retry'}" data-testid="${kind === 'removed' ? 'state-pair' : 'state-retry'}">${kind === 'removed' ? ic('plus', 20) : ic('refreshCw', 18)}${S[5]}</button></div></div>${S[9] ? tabs('requests', tabN) : ''}</section>`;
}

// ---------- history ----------
const OUT = { unlocked: ['rUnlocked', 'ok'], approved: ['rApproved', 'ok'], allowed: ['rAllowed', 'ok'], rejected: ['rRejected', 'no'], failed: ['rFailed', 'wn'], denied: ['rDenied', 'no'], expired: ['rExpired', 'ex'] };
export const FILTERS = [['all', 'fAll'], ['approved', 'fApproved'], ['declined', 'fRejected'], ['failed', 'fFailedF'], ['expired', 'fExpiredF']];
export const inFilter = (h, f) => f === 'all' || (f === 'approved' && (h.outcome === 'approved' || h.outcome === 'allowed' || h.outcome === 'unlocked')) || (f === 'declined' && (h.outcome === 'rejected' || h.outcome === 'denied')) || (f === 'failed' && h.outcome === 'failed') || (f === 'expired' && h.outcome === 'expired');
function dayLabel(ms, now) {
  const tr = t, d = new Date(ms), tn2 = new Date(now);
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(tn2) - day(d)) / 86400000);
  if (diff === 0) return tr('today');
  if (diff === 1) return tr('yesterday');
  return dateText(ms, d.getFullYear() !== tn2.getFullYear());
}
export function history(entries, filter, now, tabN) {
  const rows = entries.filter((h) => inFilter(h, filter));
  const groups = [];
  for (const h of rows) { const l = dayLabel(h.at, now); const g = groups[groups.length - 1]; if (g && g[0] === l) g[1].push(h); else groups.push([l, [h]]); }
  let k = 0;
  const chips = FILTERS.map(([id, l]) => `<button class="chip fchip ${filter === id ? 'on' : ''}" type="button" data-act="filter" data-f="${id}" data-testid="filter-${id}" ${filter === id ? 'aria-pressed="true"' : 'aria-pressed="false"'}>${t(l)}</button>`).join('');
  const bodyHtml = rows.length
    ? groups.map(([d, hs]) => `<div class="sect"><span>${d}</span></div><div class="list">${hs.map((h) => `<div class="row" data-testid="history-row" data-outcome="${h.outcome}">${hdr({ icon: (KINDS[h.kind] || KINDS.generic).icon, title: titleOf(h), sub: subShort(h.sub), mono: h.kind === 'ssh', third: h.kind === 'run' && typeof h.cmd === 'string' ? cmdShort(h.cmd) : '', end: `<div class="res"><b class="${OUT[h.outcome][1]}">${t(OUT[h.outcome][0])}</b><i>${hhmm(h.at)}</i></div>`, id: 'hist' + (k++) })}</div>`).join('')}</div>`).join('')
    : `<div class="center gap16 emptyin"><div class="bigico">${ic('history', 32, 1.8)}</div><div class="display h24" data-testid="history-empty">${t('empty')}</div><p class="body narrow"><span class="first">${t('noHistory')}</span> ${t('noHistoryRest')}</p></div>`;
  return `<section class="screen" id="screen-history" data-testid="screen-history"><div class="top"><div><h1>${t('history')}</h1></div></div><div class="chips">${chips}</div><div class="scroll ${rows.length ? '' : 'empty'}">${bodyHtml}</div>${tabs('history', tabN)}</section>`;
}

// ---------- settings ----------
const NOTIFY = { on: 'nOn', off: 'nOff', blocked: 'nBlocked', unsupported: 'nUnsupported', home: 'nHome' };
const UNLOCK = { on: 'uOn', ready: 'uReady', off: 'uOff', none: 'uNone', repair: 'uRepair' };
// Unlocking, under each computer: its state and the one action it takes. A pair of an earlier build has nothing to turn on.
const unlockRow = (c) => (c.unlock ? `<div class="urow" data-testid="unlock-row" data-pair="${esc(c.pairId)}" data-state="${c.unlock}"><div class="utx"><span class="ul">${t('unlockTitle')}</span><span class="us">${t(UNLOCK[c.unlock])}</span></div>${c.unlock === 'off' ? `<button class="btn ghost" type="button" data-act="unlock-on" data-pair="${esc(c.pairId)}" data-testid="unlock-toggle" ${c.unlockBusy ? 'disabled' : ''}>${t('activate')}</button>` : c.unlock === 'on' || c.unlock === 'ready' ? `<button class="btn ghost" type="button" data-act="unlock-off" data-pair="${esc(c.pairId)}" data-testid="unlock-toggle">${t('turnOff')}</button>` : ''}</div>${c.unlockNote || c.unlock === 'none' ? `<p class="note err" role="status" data-testid="unlock-note">${t(c.unlockNote || 'uNoPrf')}</p>` : ''}` : '');
/** `computers`: { pairId, name, state, dot, pairedOn, unlock, unlockNote, unlockBusy } per paired computer; `notify` is one of the keys above. */
export function settings({ email, computers, notify, notifyNote = '', standalone, version, tabN }) {
  const comp = computers.map((c, i) => `<div class="row" data-testid="computer" data-pair="${esc(c.pairId)}">${hdr({ icon: 'monitor', title: c.name, sub: c.state, third: c.pairedOn ? t('pairedOn', c.pairedOn) : '', id: 'set-computer-' + i, whole: true, end: `<button class="btn ghost d" type="button" data-act="unpair" data-pair="${esc(c.pairId)}" data-testid="unpair">${t('unpair')}</button>` })}${unlockRow(c)}</div>`).join('');
  const add = `<div class="row"><button class="addrow add" type="button" data-act="settings-pair" data-testid="settings-pair">${hdr({ icon: 'plus', title: computers.length ? t('addComputer') : t('pair'), id: 'set-add' })}</button></div>`;
  const toggle = notify === 'on' ? `<button class="btn ghost" type="button" data-act="notify-off" data-testid="notify-toggle">${t('turnOff')}</button>` : notify === 'off' ? `<button class="btn ghost" type="button" data-act="notify-on" data-testid="notify-toggle">${t('turnOn')}</button>` : '';
  const install = standalone ? '' : `<div class="sect"><span>${t('install')}</span></div><div class="list"><div class="row"><button class="addrow" type="button" data-act="install" data-testid="install-row">${hdr({ icon: 'download', title: t('install'), sub: t('addHome'), id: 'set-install', end: `<span class="chev">${ic('chevronRight', 18)}</span>` })}</button></div></div>`;
  return `<section class="screen" id="screen-settings" data-testid="screen-settings"><div class="top tight"><div><h1>${t('settings')}</h1></div></div><div class="scroll"><div class="list"><div class="row" data-testid="account">${hdr({ icon: 'userRound', title: t('account'), sub: email, id: 'set-account', whole: true })}</div><button class="row line signout" type="button" data-act="signout" data-testid="signout">${t('signOut')}</button></div>
<div class="sect"><span>${t('computers')}</span></div><div class="list" data-testid="computers">${comp}${add}</div>
<div class="sect"><span>${t('notifications')}</span></div><div class="list"><div class="row" data-testid="notify" data-state="${notify}">${hdr({ icon: 'bell', title: t('notifications'), sub: t(NOTIFY[notify]), id: 'set-notify', whole: true, end: toggle })}${notifyNote ? `<p class="note err" role="status" data-testid="notify-note">${t(notifyNote)}</p>` : ''}</div></div>
<div class="sect"><span>${t('security')}</span></div><div class="list"><div class="row line">${t('passkey')}<span class="val">${t('required')}</span></div></div>${install}
<p class="ver" data-testid="version">${esc(version)}</p></div>${tabs('settings', tabN)}</section>`;
}

export function unsupported() {
  return `<section class="screen" id="screen-unsupported" data-testid="screen-unsupported"><div class="center mid gap20"><div class="rbadge bad">${ic('triangleAlert', 44, 1.8)}</div><div class="display" data-testid="unsupported">${t('unsupported')}</div><p class="body narrow big"><span class="first">${t('unsupportedA')}</span> ${t('unsupportedB')}</p></div></section>`;
}
