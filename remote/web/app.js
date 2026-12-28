// Vault phone app: remote approval with a WebAuthn passkey. WebCrypto only, no dependencies.
import {
  b64u, unb64u, sha256, utf8, sendMsg, recvMsgs, relay, RelayError,
  normalizeCode, isCode, parseLinkFragment, kvGet, kvSet, kvDel, kvMove, kvChange, parseRequest, pairKeys, sendUnlockMsg,
} from './core.js';
import * as ui from './ui.js';
import { t, dateText } from './i18n.js';
import { BATCH_CHALLENGE_PREFIX, PAIR_CHALLENGE_PREFIX } from './protocol/labels.js';
import { slotIdentity, splitCode } from './protocol/code.js';
import * as spake2 from './protocol/spake2.js';
import { prfSalt, unlockShare, sealBox, unlockChallenge } from './protocol/unlock.js';
import { createAuth } from './auth.js';
import { choiceAt, newPush, renewPush, tellPush } from './push.js';
import { readStore, pairRecord, PAIR_KEYS } from './store.js';
import { QUANTUM_API, ACCOUNT_SITE } from './config.js';
import { versionLabel } from './version.js';

const RP_ID = location.hostname;
const PAKE_STEP_MS = 30000;
const POLL_MS = 3000;
const FAST_POLL_MS = 1000;
const PAIR_TIMEOUT_MS = 60000;
const APPROVAL_TIMEOUT_MS = 20000;
const UNREACHABLE_MS = 75000;
const HISTORY_MAX = 200;
const BATCH_MAX = 50; // the most one assertion covers, as the Vault takes

const root = document.getElementById('root');
const layer = document.getElementById('layer');
const appEl = document.getElementById('app');
const $ = (id) => document.querySelector('[data-testid="' + id + '"]');

// ---------- state ----------
let view = 'welcome';        // welcome pair scan code confirm paired list review focus result history settings removed unsupported
let tab = 'requests';
let sheet = null;            // { kind: 'unpair', pairId } | { kind: 'install' } | { kind: 'unlock', pairId } | { kind: 'notify' }
let session = null;          // the Cosmic session, as auth.js keeps it
// The paired computers: what storage keeps (store.js) and, in memory only, how each one is doing.
let pairs = [];
let link = null;             // pending link: { pairId, accessToken, encKey, unlockKey } (S never kept)
let lastPaired = '';         // the name of the computer just paired
let offerFor = '';           // its pairId, while unlocking is still to be offered for it
let queue = [];              // pending requests of every computer, oldest first
let entries = [];
let histFilter = 'all';
let focusKey = null;
let reviewing = null;        // Approve all: { pairId, keys, seq }, exactly the requests shown for review
let reviewSeq = 0;
let reviewNote = '';
let busy = false;
let retryLabel = false;
let focusNote = '';
let codeNote = '';
let confirmNote = '';
let signNote = '';
let signingIn = false;
let notifyNote = '';
let push = null;             // the notification subscription and its keys (push.js), { off: true } once turned off
let resultState = null;      // { kind, r, reason, at }
let lastResult = null;
let pairing = false;
let fast = false;
let pollTimer = null;
let deferredPrompt = null;
let lastFocusEl = null;
let gate = false;            // the request or review screen: it is not all read yet, so Approve waits
let allAct = '';             // Approve all or Reject all on its way: 'approve' or 'deny' (its button shows the spinner)
let allPair = '';            // the computer that button belongs to
const listNotes = new Map(); // pairId -> what did not go through in its last Approve all or Reject all
let sendAct = 'approve';     // the answer on its way while busy: 'approve' or 'deny' (its button shows the spinner)
let shownFocus = null;       // the request the focus screen last drew
let focusObs = null;
const readIds = new Set();   // requests (and reviews) whose content was scrolled to its end
const seen = new Set();
const waiters = new Map();   // request key -> resolve(result msg)
const deferred = new Map();  // request key -> how the Vault ended it, heard while this phone was still answering it

const keyOf = (pairId, id) => pairId + ':' + id;
const pairOf = (pairId) => pairs.find((p) => p.pairId === pairId) || null;
const live = () => pairs.filter((p) => !p.removed);
const offline = () => live().length > 0 && live().every((p) => p.offline);
const unreachable = () => live().length > 0 && !queue.some((r) => r.kind === 'unlock') && live().some((p) => p.unreachable) && live().every((p) => p.offline || p.unreachable);
const asPair = (record) => ({ ...pairRecord(record), offline: false, unreachable: false, hb: false, lastSeen: Date.now(), heard: false, removed: false, polling: false, told: false });

Object.defineProperty(window, '__vaultTest', {
  value: Object.freeze({
    get state() {
      return { screen: 'screen-' + view, paired: pairs.length > 0, computers: pairs.length, pending: queue.length, lastResult, offline: offline(), unreachable: unreachable(), sheet: sheet && sheet.kind };
    },
  }),
});

const INSTALL_KEY = 'vault-install-shown';
const NOTIFY_KEY = 'vault-notify-asked';
const flag = (key) => { try { return !!localStorage.getItem(key); } catch { return true; } };
const setFlag = (key) => { try { localStorage.setItem(key, String(Date.now())); } catch { /* ignore */ } };
// 'ios' | 'android' | '': which steps the install sheet gives (unknown shows both).
function installPlatform() {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  return '';
}
const standalone = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
const focused = () => queue.find((r) => r.key === focusKey) || null;
const reviewed = () => (reviewing ? reviewing.keys.map((k) => queue.find((r) => r.key === k)).filter(Boolean) : []);

// A plain label for this phone, shown in the Vault's list of paired phones and in the Cosmic account. No identifier: the platform family only.
function deviceName() {
  const ua = navigator.userAgent || '';
  return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android phone' : 'Phone';
}

// ---------- the account ----------
let queued = Promise.resolve();
const lock = navigator.locks
  ? (run) => navigator.locks.request('vault-auth', run)
  : (run) => { const next = queued.then(run, run); queued = next.catch(() => {}); return next; };
const auth = createAuth({ store: { get: kvGet, set: kvSet, del: kvDel }, lock, origin: location.origin, api: QUANTUM_API, site: ACCOUNT_SITE, deviceName });
// The account is looked at again when the app opens, at most once a day. Refused: back to sign-in, pairings kept. Offline: nothing changes.
async function checkAccount() {
  if (!session) return;
  const outcome = await auth.check();
  if (outcome === 'refused') { session = null; clearTimeout(pollTimer); route(); return; }
  const held = await auth.session();
  if (held && session) { const changed = held.email !== session.email; session = held; if (changed && view === 'settings') render(); }
}

// ---------- storage helpers ----------
// Each change is made on what is stored at that moment, never on this copy's own list: the app can be open twice.
const listOf = (held) => (Array.isArray(held) ? held : []);
const keepPending = (r) => kvChange('pending', (held) => [...listOf(held).filter((q) => q.raw !== r.raw || q.pairId !== r.pairId), { pairId: r.pairId, raw: r.raw }]).then(() => { r.kept = true; }, () => {});
const dropPending = (gone) => (gone.length ? kvChange('pending', (held) => listOf(held).filter((q) => !gone.some((r) => q.raw === r.raw && q.pairId === r.pairId))).catch(() => {}) : undefined);
// What another open copy of the app changed meanwhile: its pairings, its answers and its history are taken when this one comes back to the front.
async function takeStored() {
  if (busy || pairing) return;
  try {
    const [heldPairs, heldPending, heldHistory, heldPush] = await Promise.all(['pairs', 'pending', 'history', 'push'].map(kvGet)), heldEnded = listOf(await kvGet('ended'));
    if (busy || pairing || !Array.isArray(heldPairs)) return;
    const kept = readStore({ pairs: heldPairs, pending: heldPending, history: heldHistory });
    const waits = new Set(kept.pending.map((q) => q.pairId + ':' + q.raw)), before = pairs.map((p) => p.pairId).join() + '|' + queue.map((r) => r.key).join();
    pairs = kept.pairs.map((record) => pairOf(record.pairId) || asPair(record));
    queue = queue.filter((r) => pairOf(r.pairId) && (!r.kept || waits.has(r.pairId + ':' + r.raw)));
    for (const item of kept.pending) {
      const p = pairOf(item.pairId), r = p && parseFor(p, item.raw);
      if (r && r.expiresAt > Date.now() && !seen.has(r.key)) { r.kept = true; seen.add(r.key); queue.push(r); }
    }
    sortQueue();
    entries = kept.history.filter((h) => h && typeof h.title === 'string' && h.outcome).slice(0, HISTORY_MAX);
    push = heldPush || push;
    ended = [...new Set([...heldEnded, ...ended])].slice(0, 200);
    if (before !== pairs.map((p) => p.pairId).join() + '|' + queue.map((r) => r.key).join() && !link && ['list', 'focus', 'review', 'history', 'settings', 'removed', 'pair'].includes(view)) {
      // The screen being read stays when what it shows is still there.
      if (view === 'removed' || view === 'pair' || !live().length) route(); else render();
    }
  } catch { /* what this copy has stays */ }
}
// Computers unpaired here whose relay slot could not be closed yet (no connection): tried again until it is, so the computer removes this phone too.
let closeTimer = null;
async function closeSlots() {
  clearTimeout(closeTimer);
  let left = 0;
  try {
    for (const slot of listOf(await kvGet('closing'))) {
      try { await relay('close', { method: 'POST', token: slot.accessToken, body: { pairId: slot.pairId } }); }
      catch (e) { if (!(e instanceof RelayError) || e.status !== 401 && e.status !== 404) { left++; continue; } }
      await kvChange('closing', (held) => listOf(held).filter((s) => s.pairId !== slot.pairId));
    }
  } catch { return; }
  if (left) closeTimer = setTimeout(closeSlots, 30000);
}
// The requests that ended here, however they did: one the relay delivers again does not come back.
let ended = [];
const mark = (r) => r.pairId + ':' + r.nonce;
function setEnded(r) {
  if (!r.nonce) return;
  const add = (list) => [mark(r), ...listOf(list).filter((m) => m !== mark(r))].slice(0, 200);
  ended = add(ended);
  kvChange('ended', add).catch(() => {});
}
function addHistory(r, outcome) {
  setEnded(r);
  const commands = r.kind === 'run' && r.fields && r.fields.commands;
  const cmd = commands && commands.length ? commands[0].slice(0, 200) : '';
  const entry = { id: r.id, pairId: r.pairId, kind: r.kind, title: r.title, sub: r.sub, ...cmd ? { cmd } : {}, ...commands ? { count: commands.length } : {}, ...r.fields && r.fields.passkey ? { passkey: r.fields.passkey } : {}, outcome, at: Date.now() };
  const add = (list) => [entry, ...listOf(list)].slice(0, HISTORY_MAX);
  entries = add(entries);
  kvChange('history', add).catch(() => {});
}


// ---------- motion ----------
// Values come from Vault desktop (renderer app.css): --decelerate cubic-bezier(0.23, 1, 0.32, 1) for entrances, ease-out/ease for fades, 150-250 ms.
const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
const EASE_IN = 'cubic-bezier(0.4, 0, 1, 1)';
const reduce = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
function anim(el, frames, opts) {
  if (!el || typeof el.animate !== 'function') return null;
  try { return el.animate(frames, opts); } catch { return null; }
}
function whenDone(a, fn) { if (!a) { fn(); return; } a.finished.then(fn, fn); }
// a visual-only copy of a node: no test ids, no actions, not focusable, never receives input
function ghostOf(el) {
  const g = el.cloneNode(true);
  for (const n of [g, ...g.querySelectorAll('*')]) {
    for (const at of ['data-testid', 'data-act', 'id', 'data-exp', 'data-id']) n.removeAttribute(at);
    if (n.tagName === 'VIDEO') n.removeAttribute('src');
  }
  g.setAttribute('aria-hidden', 'true');
  g.inert = true;
  g.style.pointerEvents = 'none';
  return g;
}
const TAB_VIEWS = new Set(['list', 'history', 'settings']);
let shownView = null;
let lastBadgeN = null;
function transitionKind(prev, next) {
  if (!prev || prev === next) return null;
  if (TAB_VIEWS.has(prev) && TAB_VIEWS.has(next)) return 'tabs';
  if (prev === 'list' && (next === 'focus' || next === 'review')) return 'push';
  if ((prev === 'focus' || prev === 'review') && next === 'list') return 'pop';
  return 'fade';
}
function snapRows() {
  const list = root.querySelector('.list[data-testid="request-list"]');
  if (!list) return null;
  const lr = list.getBoundingClientRect();
  const m = new Map();
  for (const el of list.querySelectorAll('.mrow[data-id]')) {
    const r = el.getBoundingClientRect();
    m.set(el.dataset.id, { top: r.top, rel: r.top - lr.top, h: r.height, bt: getComputedStyle(el).borderTopWidth, node: el, ghost: null });
  }
  for (const o of m.values()) o.ghost = ghostOf(o.node);
  m.listH = lr.height;
  return m;
}
function playRows(before) {
  const list = root.querySelector('.list[data-testid="request-list"]');
  if (!before || !list || reduce()) return;
  const ids = new Set();
  for (const el of list.querySelectorAll('.mrow[data-id]')) {
    ids.add(el.dataset.id);
    const o = before.get(el.dataset.id);
    if (!o) anim(el, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: EASE_OUT });
    else {
      const dy = o.top - el.getBoundingClientRect().top;
      if (Math.abs(dy) > 1) anim(el, [{ transform: 'translateY(' + dy + 'px)' }, { transform: 'none' }], { duration: 240, easing: EASE_OUT });
    }
  }
  const nh = list.getBoundingClientRect().height;
  if (Math.abs(nh - before.listH) > 1) anim(list, [{ height: before.listH + 'px' }, { height: nh + 'px' }], { duration: 240, easing: EASE_OUT });
  for (const [id, o] of before) {
    if (ids.has(id)) continue;
    const g = o.ghost;
    g.style.position = 'absolute';
    g.style.left = '0px';
    g.style.top = (o.rel - list.clientTop) + 'px';
    g.style.width = list.clientWidth + 'px';
    g.style.height = o.h + 'px';
    g.style.borderTopWidth = o.bt;
    list.appendChild(g);
    whenDone(anim(g, [{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: EASE_IN, fill: 'forwards' }), () => g.remove());
  }
}
function playScreen(kind, screen, ghost) {
  if (!screen) return;
  const rm = reduce();
  if (ghost) { ghost.style.position = 'absolute'; ghost.style.left = ghost.style.top = ghost.style.right = ghost.style.bottom = '0px'; }
  const done = () => { if (ghost) ghost.remove(); screen.style.zIndex = ''; screen.style.background = ''; };
  if (!kind) return;
  if (rm || kind === 'fade' || !ghost) { whenDone(anim(screen, [{ opacity: 0 }, { opacity: 1 }], { duration: rm ? 120 : 160, easing: 'ease-out' }), done); return; }
  if (kind === 'push') {
    screen.style.zIndex = '1'; screen.style.background = 'var(--surface)';
    ghost.style.zIndex = '0';
    root.appendChild(ghost);
    anim(ghost, [{ transform: 'none', opacity: 1 }, { transform: 'translateX(-18%)', opacity: 0.4 }], { duration: 260, easing: EASE_OUT, fill: 'forwards' });
    whenDone(anim(screen, [{ transform: 'translateX(100%)' }, { transform: 'none' }], { duration: 260, easing: EASE_OUT }), done);
  } else if (kind === 'pop') {
    ghost.style.zIndex = '2'; ghost.style.background = 'var(--surface)';
    root.appendChild(ghost);
    anim(screen, [{ transform: 'translateX(-18%)', opacity: 0.4 }, { transform: 'none', opacity: 1 }], { duration: 260, easing: EASE_OUT });
    whenDone(anim(ghost, [{ transform: 'none' }, { transform: 'translateX(100%)' }], { duration: 220, easing: EASE_IN, fill: 'forwards' }), done);
  } else { // tabs: cross-fade, no slide
    screen.style.zIndex = '1'; screen.style.background = 'var(--surface)';
    ghost.style.zIndex = '0';
    root.appendChild(ghost);
    whenDone(anim(screen, [{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' }), done);
  }
}
function pulseBadge() {
  const bd = root.querySelector('.badge');
  if (!root.querySelector('.tabs')) return;
  const n = bd ? (parseInt(bd.textContent, 10) || 0) : 0;
  if (bd && lastBadgeN !== null && n !== lastBadgeN && !reduce()) {
    anim(bd, lastBadgeN === 0
      ? [{ transform: 'scale(0.5)', opacity: 0 }, { transform: 'none', opacity: 1 }]
      : [{ transform: 'scale(1)' }, { transform: 'scale(1.3)', offset: 0.4 }, { transform: 'scale(1)' }], { duration: lastBadgeN === 0 ? 200 : 260, easing: EASE_OUT });
  }
  lastBadgeN = n;
}

// ---------- rendering ----------
// How one computer is doing: the words for its row and the colour of its dot ('' is fine).
function pairState(p) {
  if (p.removed) return { state: t('stRemoved'), dot: 'err' };
  if (p.offline) return { state: t('stOffline'), dot: 'warn' };
  if (p.unreachable) return { state: t('stSilent'), dot: 'err' };
  return { state: t(p.heard ? 'stConnected' : 'stPaired'), dot: '' };
}
const listGroups = () => live().map((p) => {
  const st = pairState(p);
  return { pairId: p.pairId, name: p.name, state: st.state, dot: st.dot, batch: batchable(p.pairId).length, act: allPair === p.pairId ? allAct : '', note: listNotes.get(p.pairId) || '' };
});
function notifyState() {
  if (installPlatform() === 'ios' && !standalone()) return 'home';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return push && push.endpoint && Notification.permission === 'granted' ? 'on' : 'off';
}
function render() {
  stopScan();
  if (focusObs) { focusObs.disconnect(); focusObs = null; }
  let html;
  const now = Date.now();
  if (view === 'review' && reviewed().length < 2) { reviewing = null; view = 'list'; }
  switch (view) {
    case 'welcome': html = ui.welcome({ note: signNote, busy: signingIn }); break;
    case 'pair': html = ui.pairChoice(); break;
    case 'scan': html = ui.scan(); break;
    case 'code': html = ui.codeScreen(codeNote); break;
    case 'confirm': html = ui.confirm({ note: confirmNote, busy: pairing }); break;
    case 'paired': html = ui.paired(lastPaired); break;
    case 'list': {
      const first = live()[0], name = first ? first.name : 'Vault';
      html = offline() ? ui.stateScreen('offline', { name: live().length > 1 ? t('nComputers', live().length) : name, tabN: queue.length })
        : unreachable() ? ui.stateScreen('unreachable', { name, lastSeen: Math.max(...live().map((p) => p.lastSeen)), tabN: queue.length, unlocks: live().some((p) => p.unlock === 'on') })
          : ui.list(queue, listGroups(), now, queue.length, busy);
      break;
    }
    case 'review': {
      const p = pairOf(reviewing.pairId);
      html = ui.review(reviewed(), { name: p ? p.name : 'Vault', note: reviewNote, busy, sending: busy && allAct === 'approve' });
      break;
    }
    case 'focus': {
      const r = focused();
      if (!r) { view = 'list'; return render(); }
      html = ui.focus(r, { n: queue.length, idx: queue.indexOf(r), note: focusNote, busy, retry: retryLabel, act: sendAct });
      break;
    }
    case 'result': html = ui.result(resultState.kind, resultState.r, resultState); break;
    case 'history': html = ui.history(entries, histFilter, now, queue.length); break;
    case 'settings':
      html = ui.settings({
        email: session ? session.email : '', computers: pairs.map((p) => ({ pairId: p.pairId, name: p.name, ...pairState(p), pairedOn: p.pairedAt ? dateText(p.pairedAt, false) : '', unlock: unlockState(p), unlockNote: p.unlockNote || '', unlockBusy: !!p.unlockBusy })),
        notify: notifyState(), notifyNote, standalone: standalone(), version: 'Vault ' + versionLabel(), tabN: queue.length,
      });
      break;
    case 'removed': html = ui.stateScreen('removed', { name: pairs.length === 1 ? pairs[0].name : t('nComputers', pairs.length) }); break;
    default: html = ui.unsupported();
  }
  const kind = transitionKind(shownView, view);
  const old = root.firstElementChild;
  const ghost = old && (kind === 'push' || kind === 'pop' || kind === 'tabs') && !reduce() ? ghostOf(old) : null;
  const rows = view === 'list' && shownView === 'list' ? snapRows() : null;
  const empty = shownView === view && view === 'list' && !rows;
  // A redraw of the same request or review (another request came or went) keeps where the person had scrolled to; a redraw that reflows content
  // not yet read goes back to its top (measureRead).
  const here = view === 'focus' ? focusKey : view === 'review' ? 'review:' + reviewing.seq : null;
  const oldFx = here && shownView === view && shownFocus === here ? root.querySelector('.fx') : null;
  const keepTop = oldFx ? oldFx.scrollTop : 0;
  const oldList = view === shownView && (view === 'settings' || view === 'list') ? root.querySelector('.scroll') : null;
  const listTop = oldList ? oldList.scrollTop : 0;
  shownView = view;
  shownFocus = here;
  root.innerHTML = html;
  if (keepTop) { const fx = root.querySelector('.fx'); if (fx) fx.scrollTop = keepTop; }
  if (listTop) { const sc = root.querySelector('.scroll'); if (sc) sc.scrollTop = listTop; }
  playScreen(kind, root.firstElementChild, ghost);
  playRows(rows);
  if (empty && !reduce()) anim(root.querySelector('.emptyin'), [{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
  pulseBadge();
  if (view === 'code') { const f = root.querySelector('.field'); if (f) f.focus(); updateCodeButton(); }
  if (view === 'history') { markChips(); requestAnimationFrame(markChips); }
  if (view === 'focus' || view === 'review') setupRead();
  if (view === 'scan') startScan();
}
// ---------- reading the request ----------
// The area under the header scrolls as one: the card with every command (or, in a review, every card), then any notice. Approve waits until the end
// of that content was read (scrolled into view within 2 px); content that fits is not held. Reject is never held.
let measured = { id: null, box: '' }; // what was read and its size at the last check
const readKey = () => (view === 'review' ? reviewing && 'review:' + reviewing.seq : focused() && focusKey);
function measureRead() {
  const id = readKey();
  const fx = root.querySelector('.fx'), card = root.querySelector('.fx > .ib, .fx > .rvlist');
  if (!id || !fx || !card) { gate = false; return; }
  // The content reflowed while not yet read (the phone turned, the window or a font changed): the place kept in pixels no longer follows the
  // text read so far, so reading starts again from the top and no line is skipped on the way to the end.
  const box = card.offsetWidth + 'x' + card.offsetHeight;
  if (measured.id === id && measured.box !== box && !readIds.has(id) && fx.scrollTop > 0) fx.scrollTop = 0;
  measured = { id, box };
  const bottom = card.offsetTop + card.offsetHeight;
  const needs = bottom > fx.clientHeight + 2;
  if (needs && fx.scrollTop + fx.clientHeight >= bottom - 2) readIds.add(id);
  gate = needs && !readIds.has(id);
}
// A button's inside is redrawn only when it changes (this runs on every scroll; a redraw would restart the spinner).
const drawn = new WeakMap();
function setInner(el, html) { if (drawn.get(el) !== html) { el.innerHTML = html; drawn.set(el, html); } }
function syncApprove() {
  const hint = $('scroll-hint');
  if (view === 'review') {
    const b = $('review-approve');
    if (!b) return;
    b.disabled = busy || gate;
  } else {
    const r = focused();
    const ap = $('approve'), dn = $('deny');
    if (!r || !ap) return;
    const sending = busy && focusNote === 'Sending' ? sendAct : '';
    setInner(ap, ui.approveInner(r, { sending: sending === 'approve', retry: retryLabel }));
    ap.disabled = busy || gate;
    if (dn) { setInner(dn, ui.denyInner(r, { sending: sending === 'deny' })); dn.disabled = busy; }
  }
  if (hint) hint.hidden = !gate;
}
function recheckRead() { measureRead(); syncApprove(); }
function setupRead() {
  recheckRead();
  const fx = root.querySelector('.fx');
  if (!fx) return;
  if (typeof ResizeObserver === 'function') {
    focusObs = new ResizeObserver(recheckRead);
    focusObs.observe(fx);
    const card = fx.querySelector('.ib, .rvlist');
    if (card) focusObs.observe(card);
  }
}

function renderSheet() {
  if (!sheet) {
    const gone = layer.firstElementChild;
    layer.innerHTML = '';
    if (gone) closeGhost(gone);
    root.inert = false;
    if (lastFocusEl && document.contains(lastFocusEl)) { try { lastFocusEl.focus(); } catch { /* ignore */ } }
    lastFocusEl = null;
    return;
  }
  let html = '';
  if (sheet.kind === 'unlock') { const p = pairOf(sheet.pairId); html = ui.sheetUnlock(p ? p.name : 'Vault', { note: p ? p.unlockNote : '', busy: !!(p && p.unlockBusy) }); }
  else if (sheet.kind === 'unpair') html = ui.sheetUnpair((pairOf(sheet.pairId) || { name: 'Vault' }).name);
  else if (sheet.kind === 'install') html = ui.sheetInstall({ canPrompt: !!deferredPrompt, platform: installPlatform() });
  else if (sheet.kind === 'notify') html = ui.sheetNotify();
  if (!lastFocusEl) lastFocusEl = document.activeElement;
  const wasOpen = !!layer.firstElementChild && !layer.firstElementChild.dataset.leaving;
  layer.innerHTML = html;
  root.inert = true;
  if (!wasOpen) openAnim(layer.firstElementChild);
  const bd = layer.querySelector('.bd');
  if (bd && bd.scrollHeight > bd.clientHeight + 1) bd.nextElementSibling.classList.add('ov');
  const dlg = layer.querySelector('.sheet');
  if (dlg) dlg.focus({ preventScroll: true });
}
function openAnim(wrap) {
  if (!wrap) return;
  const sh = wrap.querySelector('.sheet');
  if (reduce()) { anim(wrap, [{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'ease-out' }); return; }
  anim(wrap, [{ backgroundColor: 'transparent' }], { duration: 250, easing: 'ease-out' });
  anim(sh, [{ transform: 'translateY(100%)' }, { transform: 'none' }], { duration: 280, easing: EASE_OUT });
}
function closeGhost(wrap) {
  const g = ghostOf(wrap);
  g.dataset.leaving = '1';
  layer.appendChild(g);
  const sh = g.querySelector('.sheet');
  const rm = reduce();
  if (!rm) anim(sh, [{ transform: 'none' }, { transform: 'translateY(100%)' }], { duration: 200, easing: EASE_IN, fill: 'forwards' });
  whenDone(anim(g, rm ? [{ opacity: 1 }, { opacity: 0 }] : [{}, { backgroundColor: 'transparent' }], { duration: rm ? 120 : 200, easing: 'ease-in', fill: 'forwards' }), () => g.remove());
}
function openSheet(kind, pairId) { sheet = { kind, pairId }; renderSheet(); }
function closeSheet() { sheet = null; renderSheet(); }

// The note above the request actions: a plain line, or a notice block for a key such as 'timeout' and 'offline'.
function showFocusNote(text, err) {
  const el = $('request-note');
  if (!el) return;
  el.innerHTML = ui.noteHtml(text);
  el.hidden = !text || text === 'Sending'; // the pressed button says Sending itself
  el.classList.toggle('err', !!text && !!err && !ui.isNotice(text));
  if (text && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
}
// The note of the code screen, and the state of the boxes and the Pair button with it.
function setCodeState(key) {
  codeNote = key;
  const el = $('code-note');
  if (el) {
    el.innerHTML = ui.codeNoteHtml(key);
    el.hidden = !key;
    el.classList.toggle('soft', key === 'checking');
    el.classList.toggle('err', key !== 'checking');
  }
  const f = root.querySelector('.fields');
  if (f) f.classList.toggle('bad', key === 'invalid');
  updateCodeButton();
}

// ---------- chips ----------
// The filter chips fade at the right edge while more of them wait off screen.
function markChips() {
  const c = root.querySelector('.chips');
  if (c) c.classList.toggle('fade', c.scrollWidth - c.clientWidth - c.scrollLeft > 1);
}

// ---------- link ----------
function takeLink() {
  const h = location.hash;
  if (!h) return null;
  history.replaceState(null, '', location.pathname + location.search);
  return parseLinkFragment(h) || { bad: true };
}
async function adoptLink(raw) {
  if (!raw) return false;
  if (raw.bad) { codeNote = 'invalid'; return false; }
  if (pairOf(raw.pairId)) { raw.S.fill(0); return false; } // this computer is paired with this very link already
  const keys = await pairKeys(raw.S);
  raw.S.fill(0);
  link = { pairId: raw.pairId, ...keys };
  confirmNote = '';
  return true;
}

// ---------- routing ----------
function route() {
  if (view === 'unsupported') return;
  sheet = null; renderSheet();
  if (!session) view = 'welcome';
  else if (link) view = 'confirm';
  else if (!pairs.length) view = tab === 'history' ? 'history' : tab === 'settings' ? 'settings' : 'pair';
  else if (!live().length && tab === 'requests') view = 'removed';
  else view = tab === 'history' ? 'history' : tab === 'settings' ? 'settings' : 'list';
  render();
  if (session) schedulePoll(0);
}

// ---------- polling ----------
// One loop over every computer. Each one is asked on its own: one that fails, hangs or removed this phone touches only its own rows.
function schedulePoll(delay) {
  clearTimeout(pollTimer);
  if (!session || !live().length || document.hidden || pairing) return;
  pollTimer = setTimeout(pollAll, delay === undefined ? (fast ? FAST_POLL_MS : POLL_MS) : delay);
}
function pollAll() {
  for (const p of live()) pollPair(p);
  schedulePoll();
}
const redrawList = () => { if (view === 'list' || view === 'settings') render(); };
async function pollPair(p) {
  if (p.polling || p.removed) return;
  p.polling = true;
  try {
    const msgs = await recvMsgs(p);
    if (!pairs.includes(p)) return;
    const wasOff = p.offline, first = !p.heard && msgs.length > 0;
    p.offline = false;
    if (msgs.length) { p.lastSeen = Date.now(); p.unreachable = false; p.heard = true; }
    for (const m of msgs) await handleMessage(p, m);
    if (!pairs.includes(p)) return;
    // A computer that is answering is told where to send notifications, once each time the app runs.
    if (p.heard && !p.told && push && !p.removed) { p.told = true; tellPush(p, push).then((ok) => { p.told = ok; }); }
    if (wasOff || first) redrawList();
  } catch (e) {
    if (!pairs.includes(p)) return;
    if (e instanceof RelayError && e.status === 401) markRemoved(p);
    else if (!p.offline) { p.offline = true; redrawList(); }
  } finally {
    p.polling = false;
  }
}
// The computer no longer has this phone: its requests go, the others stay. It stays listed until the person unpairs it here.
function dropRequests(p) {
  for (const r of queue.filter((q) => q.pairId === p.pairId)) { removeRequest(r); seen.delete(r.key); }
  listNotes.delete(p.pairId);
}
function markRemoved(p) {
  if (p.removed) return;
  p.removed = true;
  renewAddress();
  const open = focused(), mine = (open && open.pairId === p.pairId) || (reviewing && reviewing.pairId === p.pairId);
  dropRequests(p);
  if (reviewing && reviewing.pairId === p.pairId) reviewing = null;
  if (mine && (view === 'focus' || view === 'review')) { busy = false; view = 'list'; }
  if (!live().length && (view === 'list' || view === 'focus' || view === 'review')) { clearTimeout(pollTimer); view = 'removed'; sheet = null; renderSheet(); render(); }
  else if (view === 'list' || view === 'settings') render();
}

async function handleMessage(p, m) {
  if (!m || typeof m !== 'object') return;
  if (m.type === 'ping') { p.hb = true; if (typeof m.unlock === 'string') setUnlock(p, m.unlock); if (p.unreachable) { p.unreachable = false; redrawList(); } }
  else if (m.type === 'request') await addRequest(p, m.req);
  else if (m.type === 'removed') markRemoved(p);
  else if (m.type === 'result' && typeof m.id === 'string') {
    const key = keyOf(p.pairId, m.id), w = waiters.get(key);
    if (w) { waiters.delete(key); w(m); }
    else answeredElsewhere(key, m);
  }
}

// The Vault ended a request we did not answer (the person answered it on the computer, or it expired there): the card goes.
// While this phone is answering that very request, the news waits for that answer to end; any other request is updated at once.
/** How a request answered elsewhere ended: another phone's answer says it (`ended`, display only); one answered on the computer does not. */
const endedHow = (m) => (m.ended === 'approved' ? 'accepted' : m.ended === 'rejected' ? 'denied' : 'replay');
// The Vault sends 'accepted' and 'denied' only to the phone that answered: either is this phone's own answer, never another phone's.
const ownAnswer = (m) => m.status === 'accepted' || m.status === 'denied';
const ownKind = (r, m) => (m.status === 'accepted' ? (r.kind === 'unlock' ? 'unlocked' : ui.answers(r)[0] === 'Allow' ? 'allowed' : 'approved') : (ui.answers(r)[1] === 'Reject' ? 'rejected' : 'denied'));
/** The end of this phone's own answer to `r`, from the Vault's result message. */
function settle(r, m) {
  if (ownAnswer(m)) finish(r, ownKind(r, m));
  else if (m.reason === 'replay') finish(r, 'answered', { how: endedHow(m) });
  else if (m.reason === 'expired') finish(r, 'expired');
  else finish(r, 'vault', { reason: ui.reasonText(m.reason) });
}
function answeredElsewhere(key, m) {
  const r = queue.find((q) => q.key === key);
  if (!r) return;
  if (busy && view === 'focus' && focusKey === key) { deferred.set(key, m); return; }
  // This phone's own answer that came after its wait ran out: it ends as that answer.
  if (ownAnswer(m)) {
    if (view === 'focus' && focusKey === key) return finish(r, ownKind(r, m));
    removeRequest(r); addHistory(r, ownKind(r, m));
    redrawRequests();
    return;
  }
  // 'unknown' to an answer that arrived late (the Vault locked meanwhile and forgot what it had sent): the card goes, and comes back if the Vault
  // still holds the request and sends it again; the late answer itself is never applied.
  if (m.reason === 'unknown') {
    removeRequest(r); seen.delete(key);
    if (view === 'focus' && focusKey === key) { focusKey = null; focusNote = ''; view = 'list'; render(); return; }
    redrawRequests();
    return;
  }
  const kind = m.reason === 'expired' ? 'expired' : m.reason === 'replay' ? 'answered' : null;
  if (!kind) return;
  setEnded(r);
  // How it ended, only when the message says so: another phone's answer carries `ended`; a request that left the computer's queue does not.
  const how = endedHow(m);
  if (view === 'focus' && focusKey === key) return finish(r, kind, { history: kind === 'expired', how });
  removeRequest(r);
  if (kind === 'expired') addHistory(r, 'expired');
  redrawRequests();
}
const redrawRequests = () => { if (view === 'list' || view === 'review' || (view === 'focus' && !busy)) render(); };
// This phone stopped answering `r` without an outcome: news of it that came meanwhile applies now.
function released(r) {
  const m = deferred.get(r.key);
  if (m) { deferred.delete(r.key); answeredElsewhere(r.key, m); }
}

// ---------- requests ----------
function parseFor(p, raw) {
  const r = parseRequest(raw, p.name);
  if (r) { r.pairId = p.pairId; r.key = keyOf(p.pairId, r.id); }
  return r;
}
// An unlock comes first: what else waits on that computer cannot go on without it.
const sortQueue = () => queue.sort((a, b) => (b.kind === 'unlock') - (a.kind === 'unlock') || a.createdAt - b.createdAt);
// The relay hands a message over once, so a request is stored before it is shown: one on the screen is still there when the app closes or starts again.
async function addRequest(p, raw) {
  const r = parseFor(p, raw);
  // One that already ended here, delivered again, does not come back.
  if (!r || seen.has(r.key) || ended.includes(mark(r))) return;
  seen.add(r.key);
  if (r.expiresAt <= Date.now()) { addHistory(r, 'expired'); return; }
  await keepPending(r);
  if (!pairs.includes(p) || p.removed) { dropPending([r]); return; }
  queue.push(r);
  sortQueue();
  if (view === 'list' || view === 'history' || view === 'settings') render();
  else if (view === 'focus' || view === 'review') { render(); if (sheet) renderSheet(); }
}
function removeRequest(r) {
  queue = queue.filter((q) => q !== r);
  waiters.delete(r.key); deferred.delete(r.key); readIds.delete(r.key);
  dropPending([r]);
}

function tick() {
  const now = Date.now();
  for (const r of queue.filter((q) => q.expiresAt <= now)) {
    removeRequest(r);
    addHistory(r, 'expired');
    if (view === 'focus' && focusKey === r.key) { busy = false; finish(r, 'expired', { history: false }); }
    else if (view === 'list' || view === 'focus' || view === 'review') render();
  }
  document.querySelectorAll('[data-exp]').forEach((el) => {
    const s = Math.max(0, Math.ceil((+el.dataset.exp - now) / 1000));
    el.textContent = ui.mmss(s);
    el.classList.toggle('urg', s < 30);
  });
  document.querySelectorAll('[data-left]').forEach((el) => {
    const s = Math.max(0, Math.ceil((+el.dataset.left - now) / 1000));
    const sp = el.querySelector('span');
    if (sp) sp.textContent = t('left', ui.mmss(s));
    el.classList.toggle('urg', s < 60);
  });
  let changed = false;
  for (const p of live()) if (p.hb && !p.offline && !p.unreachable && now - p.lastSeen > UNREACHABLE_MS) { p.unreachable = true; changed = true; }
  if (changed) redrawList();
}

function finish(r, kind, { reason = '', history: log = true, how = '' } = {}) {
  removeRequest(r);
  if (log) {
    const h = kind === 'vault' ? 'failed' : kind === 'answered' ? null : kind;
    if (h) addHistory(r, h);
  }
  busy = false; retryLabel = false; focusNote = '';
  lastResult = { text: ui.resultTitle(kind, r, how), reason, id: r.id };
  resultState = { kind, r, reason, at: Date.now(), how };
  sheet = null; renderSheet();
  view = 'result';
  render();
}

// The passkey of the computer a request came from, and no other, signs its answer.
const credentialRequest = (p, challenge, extensions) => navigator.credentials.get({
  publicKey: {
    challenge,
    rpId: RP_ID,
    allowCredentials: [{ type: 'public-key', id: unb64u(p.credentialId) }],
    userVerification: 'required',
    timeout: 60000,
    ...extensions ? { extensions } : {},
  },
});
const assertion = async (p, text) => credentialRequest(p, await sha256(utf8(text)));
/** An assertion that also gives this pairing's share of the unlock key; `share` is null when the passkey gives none. */
async function shared(p, challenge) {
  const cred = await credentialRequest(p, challenge, { prf: { eval: { first: await prfSalt(p.pairId) } } });
  const results = cred.getClientExtensionResults().prf?.results;
  if (!results || !results.first) return { cred, share: null };
  const prf = new Uint8Array(results.first);
  try { return { cred, share: await unlockShare(prf, p.pairId) }; } finally { prf.fill(0); }
}
const signed = (cred) => ({ credentialId: b64u(cred.rawId), authenticatorData: b64u(cred.response.authenticatorData), clientDataJSON: b64u(cred.response.clientDataJSON), signature: b64u(cred.response.signature) });

async function approve() {
  const r = focused(), p = r && pairOf(r.pairId);
  if (busy || !r || !p || gate) return;
  if (r.expiresAt <= Date.now()) { tick(); return; }
  busy = true; focusNote = ''; sendAct = 'approve';
  syncApprove(); showFocusNote('');
  const unlocking = r.kind === 'unlock';
  let cred, answer;
  try {
    if (!unlocking) { cred = await assertion(p, r.raw); answer = { type: 'approval', id: r.id, ...signed(cred) }; }
    else {
      const got = await shared(p, await unlockChallenge(r.raw));
      if (!got.share) { setNoPrf(p); return requestFailed(r, t('uNoPrf'), false); }
      try { answer = { type: 'unlock', id: r.id, ...signed(got.cred), ...await sealBox(r.fields.epk, r.raw, got.share) }; } finally { got.share.fill(0); }
    }
  } catch (e) { return requestFailed(r, e && e.name === 'NotAllowedError' ? 'Cancelled' : 'Failed'); }
  if (!focused() || focused() !== r) { busy = false; released(r); return; }
  const wait = new Promise((resolve) => waiters.set(r.key, resolve));
  try { await (unlocking ? sendUnlockMsg : sendMsg)(p, answer); }
  catch { waiters.delete(r.key); return requestFailed(r, 'offline'); }
  focusNote = 'Sending'; showFocusNote('Sending'); syncApprove();
  fast = true; schedulePoll(0);
  const res = await Promise.race([wait, new Promise((resolve) => setTimeout(() => resolve(null), APPROVAL_TIMEOUT_MS))]);
  fast = false;
  if (!queue.includes(r)) { busy = false; return; } // expired meanwhile
  waiters.delete(r.key);
  if (!res) return requestFailed(r, timeoutNote(p, r));
  settle(r, withNews(r, res));
}
// ---------- unlocking ----------
// What Settings says of one computer. A pair of an earlier build has no unlock key; a removed one has nothing to say.
const unlockState = (p) => (p.removed ? '' : !p.unlockKey ? 'repair' : p.noPrf ? 'none' : p.unlock || 'off');
const timeoutNote = (p, r) => (r.kind === 'unlock' ? 'unlockTimeout' : p.unlock === 'on' ? 'lockedTimeout' : 'timeout');
const savePair = (p) => kvChange('pairs', (held) => listOf(held).map((q) => (q.pairId === p.pairId ? pairRecord(p) : q))).catch(() => {});
function redrawUnlock(p) {
  if (view === 'settings') render();
  if (sheet && sheet.kind === 'unlock' && sheet.pairId === p.pairId) renderSheet();
}
function setUnlock(p, state) {
  const next = state === 'on' || state === 'ready' ? state : undefined;
  if (p.unlock === next) return;
  p.unlock = next;
  savePair(p);
  redrawUnlock(p);
}
function setNoPrf(p) {
  p.noPrf = true;
  savePair(p);
  redrawUnlock(p);
}
// This phone's half: its passkey gives the share, which the computer keeps and the person there turns on with the master password.
async function unlockOn(p) {
  if (p.unlockBusy || !p.unlockKey || p.noPrf) return;
  p.unlockBusy = true; p.unlockNote = ''; redrawUnlock(p);
  let note = '';
  try {
    const got = await shared(p, crypto.getRandomValues(new Uint8Array(32)));
    if (!got.share) { setNoPrf(p); note = 'uNoPrf'; }
    else {
      try { await sendMsg(p, { type: 'unlock-key', share: b64u(got.share) }); } finally { got.share.fill(0); }
      setUnlock(p, p.unlock === 'on' ? 'on' : 'ready');
    }
  } catch (e) { note = e && e.name === 'NotAllowedError' ? 'uCancelled' : e instanceof RelayError && e.status === 0 ? 'uOffline' : 'uFailed'; }
  p.unlockBusy = false; p.unlockNote = note;
  if (!note && sheet && sheet.kind === 'unlock') { closeSheet(); offerNotify(); return; }
  redrawUnlock(p);
}
async function unlockOff(p) {
  p.unlockNote = '';
  try { await sendMsg(p, { type: 'unlock-off' }); setUnlock(p, 'off'); }
  catch (e) { p.unlockNote = e instanceof RelayError && e.status === 0 ? 'uOffline' : 'uFailed'; }
  redrawUnlock(p);
}
/** Offered once, right after a pairing; the notifications question follows it. */
function offerUnlock() {
  const p = offerFor && pairOf(offerFor);
  offerFor = '';
  if (p && !p.removed && unlockState(p) === 'off') openSheet('unlock', p.pairId);
  else offerNotify();
}

// ---------- approve all ----------
// One passkey assertion per computer over its whole list: its challenge is the text of every request in the order sent. The requests it covers are the
// ones that can be answered together (not a run, whose commands are read to the end on its own card, and not a passkey, which is the site's own
// choice). They are shown whole first, and only those are approved: one that arrives while they are read stays out.
const batchable = (pairId) => queue.filter((r) => r.pairId === pairId && ui.inBatch(r) && r.expiresAt > Date.now());
function openReview(pairId) {
  const group = batchable(pairId).slice(0, BATCH_MAX);
  if (busy || group.length < 2) return;
  reviewing = { pairId, keys: group.map((r) => r.key), seq: ++reviewSeq };
  reviewNote = ''; listNotes.delete(pairId);
  view = 'review';
  render();
}
function batchEnded(note) {
  busy = false; allAct = ''; fast = false;
  if (view === 'review') { reviewNote = note; render(); return; }
  listNotes.set(allPair, note);
  if (view === 'list') render();
}
// Each request ends as its own answer says: answered by this phone, answered elsewhere, expired, or not answered (it stays, and the note counts it).
function settleBatch(group, results) {
  let failed = 0;
  group.forEach((r, i) => {
    waiters.delete(r.key);
    if (!queue.includes(r)) return;
    const m = results[i] ? withNews(r, results[i]) : null;
    if (m && ownAnswer(m)) { removeRequest(r); addHistory(r, ownKind(r, m)); }
    else if (m && m.reason === 'replay') removeRequest(r);
    else if (m && m.reason === 'expired') { removeRequest(r); addHistory(r, 'expired'); }
    else failed += 1;
  });
  busy = false; allAct = ''; fast = false;
  if (failed) listNotes.set(allPair, t('allFailed', failed)); else listNotes.delete(allPair);
  render();
}
const waitAll = (group) => group.map((r) => new Promise((resolve) => waiters.set(r.key, resolve)));
const answersOf = (group, waits) => Promise.all(group.map((r, i) => Promise.race([waits[i], new Promise((resolve) => setTimeout(() => resolve(null), APPROVAL_TIMEOUT_MS))])));
async function approveAll() {
  const group = reviewed(), p = reviewing && pairOf(reviewing.pairId);
  if (busy || gate || !p || group.length < 2) return;
  busy = true; allAct = 'approve'; allPair = p.pairId; reviewNote = ''; render();
  let cred;
  try { cred = await assertion(p, BATCH_CHALLENGE_PREFIX + group.map((r) => r.raw).join('\n')); }
  catch (e) { return batchEnded(e && e.name === 'NotAllowedError' ? 'Cancelled' : 'Failed'); }
  const waits = waitAll(group);
  try { await sendMsg(p, { type: 'approval-batch', ids: group.map((r) => r.id), ...signed(cred) }); }
  catch { for (const r of group) waiters.delete(r.key); return batchEnded('Offline'); }
  reviewing = null; view = 'list'; render();
  fast = true; schedulePoll(0);
  settleBatch(group, await answersOf(group, waits));
}
// Reject all asks for no proof: each request is turned down by its own message, and ends only when the Vault says so.
async function rejectAll(pairId) {
  const group = batchable(pairId), p = pairOf(pairId);
  if (busy || !p || group.length < 2) return;
  busy = true; allAct = 'deny'; allPair = pairId; listNotes.delete(pairId); render();
  const waits = waitAll(group);
  try { for (const r of group) await sendMsg(p, { type: 'deny', id: r.id }); }
  catch { for (const r of group) waiters.delete(r.key); return batchEnded('Offline'); }
  fast = true; schedulePoll(0);
  settleBatch(group, await answersOf(group, waits));
}
// "Already answered" says less than news of the same request heard while this phone answered it (another phone's `ended`, or this phone's own
// earlier answer that came late): that news is what the screen shows. Either way the Vault has the answer; the phone applies nothing.
function withNews(r, res) {
  const d = deferred.get(r.key);
  deferred.delete(r.key);
  return res.reason === 'replay' && !ownAnswer(res) && d && (ownAnswer(d) || d.ended) ? d : res;
}
function requestFailed(r, text, retry = true) {
  busy = false; if (retry) retryLabel = true;
  if (focused() !== r || view !== 'focus') { released(r); return; }
  focusNote = text;
  showFocusNote(text, true);
  syncApprove();
  released(r);
}
// A denial is shown as done only once the Vault says so: it may have locked, or another answer may have won.
async function deny() {
  const r = focused(), p = r && pairOf(r.pairId);
  if (busy || !r || !p) return;
  busy = true; focusNote = ''; sendAct = 'deny';
  syncApprove(); showFocusNote('');
  const wait = new Promise((resolve) => waiters.set(r.key, resolve));
  try { await (r.kind === 'unlock' ? sendUnlockMsg : sendMsg)(p, { type: 'deny', id: r.id }); }
  catch { waiters.delete(r.key); return requestFailed(r, 'offline', false); }
  focusNote = 'Sending'; showFocusNote('Sending'); syncApprove();
  fast = true; schedulePoll(0);
  const res = await Promise.race([wait, new Promise((resolve) => setTimeout(() => resolve(null), APPROVAL_TIMEOUT_MS))]);
  fast = false;
  if (!queue.includes(r)) { busy = false; return; } // expired meanwhile
  waiters.delete(r.key);
  if (!res) return requestFailed(r, timeoutNote(p, r), false);
  settle(r, withNews(r, res)); // 'accepted' here is this phone's own earlier approval that came late; 'replay', another answer won
}

// ---------- pairing ----------
async function doConfirm() {
  if (pairing || !link) return;
  pairing = true; confirmNote = '';
  clearTimeout(pollTimer);
  render();
  const l = link;
  try {
    let cred;
    try {
      cred = await navigator.credentials.create({
        publicKey: {
          rp: { id: RP_ID, name: 'Vault' },
          user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'vault-remote', displayName: 'Vault remote' },
          challenge: await sha256(utf8(PAIR_CHALLENGE_PREFIX + l.pairId)),
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
          attestation: 'none',
          timeout: 60000,
          // Only asked whether the passkey can give a key: nothing is derived while it is being made.
          extensions: { prf: {} },
        },
      });
    } catch (e) {
      return pairFailed(e && e.name === 'NotAllowedError' ? 'Cancelled' : 'Failed');
    }
    const credentialId = b64u(cred.rawId), noPrf = cred.getClientExtensionResults().prf?.enabled === false;
    try {
      const reg = { type: 'register', name: deviceName(), credentialId, attestationObject: b64u(cred.response.attestationObject), clientDataJSON: b64u(cred.response.clientDataJSON) };
      // After a code pairing the Vault opens the main slot right after it verifies the phone's confirmation: a 401 may only mean it is not open yet.
      for (let tries = 0; ; tries++) {
        try { await sendMsg(l, reg); break; } catch (e) { if (!(l.fromCode && e instanceof RelayError && e.status === 401 && tries < 8)) throw e; await new Promise((r) => setTimeout(r, FAST_POLL_MS)); }
      }
    } catch (e) { return pairFailed(e instanceof RelayError && e.status === 401 ? 'Invalid' : e instanceof RelayError && e.status === 0 ? 'Offline' : 'Failed'); }
    const end = Date.now() + PAIR_TIMEOUT_MS;
    while (Date.now() < end) {
      let msgs = [];
      try { msgs = await recvMsgs(l); } catch { /* keep trying until timeout */ }
      for (const [at, m] of msgs.entries()) {
        if (m && m.type === 'paired') {
          const p = asPair({ pairId: l.pairId, credentialId, accessToken: l.accessToken, encKey: l.encKey, unlockKey: l.unlockKey, noPrf, name: freeName(typeof m.name === 'string' && m.name ? m.name.slice(0, 40) : 'Vault', l.pairId), pairedAt: Date.now() });
          p.heard = true;
          pairs = [...pairs.filter((q) => q.pairId !== p.pairId), p];
          link = null;
          await kvChange('pairs', (held) => [...listOf(held).filter((q) => q.pairId !== p.pairId), pairRecord(p)]);
          pairing = false;
          lastPaired = p.name; offerFor = p.pairId;
          view = 'paired'; tab = 'requests';
          // The relay gave this batch once: what came with 'paired' (requests already waiting) is taken now, not dropped.
          for (const rest of msgs.slice(at + 1)) await handleMessage(p, rest);
          render();
          return;
        }
        if (m && m.type === 'pair-failed') return pairFailed(m.reason === 'expired' ? 'Expired' : 'Failed');
      }
      await new Promise((r) => setTimeout(r, FAST_POLL_MS));
    }
    return pairFailed('Timeout');
  } finally {
    pairing = false;
  }
}
/** The name a computer gets in this phone's lists: a second one with the same name takes a number, so they can be told apart. */
function freeName(name, pairId) {
  const taken = new Set(pairs.filter((p) => p.pairId !== pairId).map((p) => p.name));
  for (let n = 1; ; n++) { const own = n === 1 ? name : `${name.slice(0, 35)} (${n})`; if (!taken.has(own)) return own; }
}
function pairFailed(note) {
  pairing = false;
  confirmNote = note;
  if (view === 'confirm') render();
}

async function unpair(pairId) {
  const old = pairOf(pairId);
  if (!old) return;
  dropRequests(old);
  if (reviewing && reviewing.pairId === pairId) reviewing = null;
  pairs = pairs.filter((p) => p !== old);
  try {
    if (!old.removed) await kvChange('closing', (held) => [...listOf(held).filter((s) => s.pairId !== pairId), { pairId, accessToken: old.accessToken }]);
    await kvChange('pairs', (held) => listOf(held).filter((q) => q.pairId !== pairId));
  } catch { /* ignore */ }
  closeSlots();
  renewAddress();
  codeNote = '';
  if (!pairs.length) tab = 'requests';
  route();
}

// ---------- notifications ----------
const registration = () => Promise.race([navigator.serviceWorker.ready, new Promise((resolve, reject) => setTimeout(() => reject(new Error('worker')), 10000))]);
const tellAll = () => { for (const p of live()) tellPush(p, push).then((ok) => { p.told = ok; }); };
// A computer that was unpaired knows where this phone's notifications go: the address and its key are made again, and only the computers that stay are told.
async function renewAddress() {
  if (!push || !push.endpoint) return;
  try { push = await newPush(await registration(), push); } catch { push = { ...push, renew: true }; }
  try { await kvSet({ push }); } catch { /* the next opening tries again */ }
  if (!push.renew) tellAll();
}
async function notifyOn() {
  notifyNote = '';
  try {
    // Asked first, in the same turn as the tap.
    if ((await Notification.requestPermission()) === 'granted') {
      push = await newPush(await registration(), push);
      await kvSet({ push });
      tellAll();
    }
  } catch { notifyNote = 'nFailed'; }
  if (view === 'settings') render();
}
async function notifyOff() {
  push = { off: true, at: choiceAt(push) };
  await kvSet({ push }).catch(() => {});
  tellAll();
  if (view === 'settings') render();
  try { const sub = await (await registration()).pushManager.getSubscription(); if (sub) await sub.unsubscribe(); } catch { /* the computers were told */ }
}
// Each time the app opens: a subscription the browser replaced is sent again, and one it took away is withdrawn.
async function syncPush() {
  if (!push || !push.endpoint || !('serviceWorker' in navigator) || !('Notification' in window)) return;
  try {
    const next = Notification.permission === 'granted' ? await (push.renew ? newPush : renewPush)(await registration(), push) : { off: true, at: choiceAt(push) };
    if (next === push) return;
    push = next;
    await kvSet({ push });
    for (const p of pairs) p.told = false;
  } catch { /* next time */ }
}
function offerNotify() {
  if (flag(NOTIFY_KEY) || notifyState() !== 'off') return;
  setFlag(NOTIFY_KEY);
  openSheet('notify');
}

// ---------- code entry ----------
const fieldEls = () => [...root.querySelectorAll('.field')];
const codeValue = () => fieldEls().map((f) => f.value).join('');
function updateCodeButton() {
  const b = $('code-pair');
  if (b) b.disabled = pairing || !isCode(normalizeCode(codeValue()));
}
function spreadCode(text) {
  const c = normalizeCode(text).slice(0, 12);
  const fs = fieldEls();
  fs.forEach((f, i) => { f.value = c.slice(i * 4, i * 4 + 4); });
  const next = fs.find((f) => f.value.length < 4) || fs[2];
  if (next) next.focus();
  updateCodeButton();
}
async function submitCode() {
  const code = normalizeCode(codeValue());
  if (!isCode(code)) { setCodeState('invalid'); return; }
  if (pairing) return;
  pairing = true;
  setCodeState('checking');
  try {
    const got = await codePair(code);
    if (!got) { pairing = false; setCodeState('invalid'); return; }
    link = { ...got, fromCode: true };
    confirmNote = '';
    // The code exchange is over: the Confirm screen must not be drawn busy, or its button stays disabled.
    pairing = false;
    view = 'confirm';
    render();
  } catch (e) {
    pairing = false;
    setCodeState(e instanceof RelayError && e.status === 0 ? 'offline' : 'invalid');
  } finally { pairing = false; }
}
// SPAKE2 over the code slot (phone is side B). The first 4 characters are the public slot, the last 8 the password that never leaves the phone.
// Returns { pairId, accessToken, encKey } of the main slot, or null when the Vault did not confirm. The main slot is
// pairId = b64u(first 16 bytes of SHA-256(utf8('vault-remote-v1 main|' + b64u(S)))), keys from deriveKeys(S) as for a QR pairing.
async function codePair(code) {
  const { slot, password } = splitCode(code);
  const id = await slotIdentity(slot);
  const query = '&pairId=' + encodeURIComponent(id.pairId) + '&to=phone';
  const send = (body) => relay('send', { method: 'POST', token: id.accessToken, body: { pairId: id.pairId, to: 'vault', body } });
  const wait = async (type) => {
    const end = Date.now() + PAKE_STEP_MS;
    while (Date.now() < end) {
      const data = await relay('recv', { token: id.accessToken, query });
      for (const m of (data && data.messages) || []) {
        const b = m && m.body;
        if (b && b.type === type && typeof b.msg === 'string') return b.msg;
        if (b && b.type === type && typeof b.mac === 'string') return b.mac;
        if (b && b.type === 'pair-failed') return null;
      }
      await new Promise((r) => setTimeout(r, FAST_POLL_MS));
    }
    return null;
  };
  const session = await spake2.start('phone', password);
  await send({ type: 'pake', msg: b64u(session.share) });
  const x = await wait('pake');
  if (!x) return null;
  let done;
  try { done = await spake2.finish(session, unb64u(x)); } catch { return null; }
  await send({ type: 'confirm', mac: b64u(done.confirm) });
  const mac = await wait('confirm');
  if (!mac) return null;
  let ok = false;
  try { ok = done.check(unb64u(mac)); } catch { ok = false; }
  if (!ok) return null;
  const pairId = b64u((await sha256(utf8('vault-remote-v1 main|' + b64u(done.secret)))).subarray(0, 16));
  const keys = await pairKeys(done.secret);
  done.secret.fill(0);
  return { pairId, ...keys };
}

// ---------- scan ----------
let scanStream = null, scanTimer = null;
function stopScan() {
  clearInterval(scanTimer); scanTimer = null;
  if (scanStream) { for (const t of scanStream.getTracks()) t.stop(); scanStream = null; }
}
async function startScan() {
  const video = $('scan-video');
  const noteEl = $('scan-note');
  if (!video || !noteEl) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !('BarcodeDetector' in window)) {
    noteEl.textContent = t('scanNone');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    if (view !== 'scan') { for (const t of stream.getTracks()) t.stop(); return; }
    scanStream = stream;
    video.srcObject = stream;
    await video.play();
    const det = new BarcodeDetector({ formats: ['qr_code'] });
    scanTimer = setInterval(async () => {
      try {
        const codes = await det.detect(video);
        for (const c of codes) if (await tryScanValue(c.rawValue)) return;
      } catch { /* try again */ }
    }, 300);
  } catch {
    noteEl.textContent = t('scanNoCam');
  }
}
async function tryScanValue(v) {
  let u;
  try { u = new URL(v); } catch { return false; }
  if (u.origin !== location.origin) return false;
  const raw = parseLinkFragment(u.hash);
  if (!raw) return false;
  stopScan();
  if (await adoptLink(raw)) { view = 'confirm'; render(); }
  return true;
}

// ---------- actions ----------
const ACT = {
  async signin() {
    if (signingIn) return;
    signingIn = true; signNote = ''; render();
    try {
      location.assign(await auth.start(link ? { pairId: link.pairId, accessToken: link.accessToken, encKey: link.encKey, unlockKey: link.unlockKey } : null));
    } catch { signingIn = false; signNote = 'signinFailed'; render(); }
  },
  async signout() {
    clearTimeout(pollTimer);
    await auth.signOut();
    session = null; tab = 'requests'; signNote = ''; link = null;
    route();
  },
  'pair-scan'() { view = 'scan'; render(); },
  'pair-code'() { codeNote = ''; view = 'code'; render(); },
  'pair-back'() { link = null; view = 'pair'; render(); },
  // Back from the first screen of pairing: Settings, which also holds the account when no computer is paired yet.
  'pair-home'() { tab = 'settings'; route(); },
  'scan-close'() { view = 'pair'; render(); },
  'code-submit'() { submitCode(); },
  confirm() { doConfirm(); },
  'paired-done'() {
    route();
    // Once, right after the first pairing, and only in a browser tab: the way to put Vault on the Home Screen. Then, once, notifications.
    if (!standalone() && !flag(INSTALL_KEY)) { setFlag(INSTALL_KEY); openSheet('install'); }
    else offerUnlock();
  },
  open(el) { if (busy) return; focusKey = keyOf(el.dataset.pair, el.dataset.id); focusNote = ''; retryLabel = false; view = 'focus'; render(); },
  back() { if (busy) return; view = 'list'; render(); },
  next() {
    if (busy || queue.length < 2) return;
    const i = queue.findIndex((r) => r.key === focusKey);
    focusKey = queue[(i + 1) % queue.length].key; focusNote = ''; retryLabel = false;
    render();
  },
  approve() { approve(); },
  deny() { deny(); },
  'sheet-close'() { const was = sheet && sheet.kind; closeSheet(); if (was === 'install') offerUnlock(); else if (was === 'unlock') offerNotify(); },
  'sheet-bg'() { this['sheet-close'](); },
  'result-done'() { resultState = null; focusKey = null; tab = 'requests'; route(); },
  tab(el) { if (busy) return; tab = el.dataset.tab; notifyNote = ''; sheet = null; renderSheet(); route(); },
  filter(el) { histFilter = el.dataset.f; render(); },
  unpair(el) { openSheet('unpair', el.dataset.pair); },
  'unlock-on'(el) { const p = pairOf(el.dataset.pair || (sheet && sheet.pairId)); if (p) unlockOn(p); },
  'unlock-off'(el) { const p = pairOf(el.dataset.pair); if (p) unlockOff(p); },
  'unpair-confirm'() { const pairId = sheet && sheet.pairId; closeSheet(); unpair(pairId); },
  'settings-pair'() { view = 'pair'; render(); },
  install() { openSheet('install'); },
  async 'install-go'() {
    const p = deferredPrompt; deferredPrompt = null; closeSheet();
    if (p) { try { await p.prompt(); } catch { /* ignore */ } }
    offerUnlock();
  },
  'notify-on'() { if (sheet) closeSheet(); notifyOn(); },
  'notify-off'() { notifyOff(); },
  'approve-all'(el) { openReview(el.dataset.pair); },
  'review-approve'() { approveAll(); },
  'review-back'() { if (busy) return; reviewing = null; view = 'list'; render(); },
  'reject-all'(el) { rejectAll(el.dataset.pair); },
  'state-retry'() { for (const p of pairs) { p.offline = false; p.unreachable = false; p.lastSeen = Date.now(); } render(); schedulePoll(0); },
  async 'removed-pair'() { for (const p of pairs.filter((q) => q.removed)) await unpair(p.pairId); },
};
appEl.addEventListener('click', (e) => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  if (t.dataset.act === 'sheet-bg' && e.target !== t) return;
  const fn = ACT[t.dataset.act];
  if (fn) fn.call(ACT, t, e);
});
root.addEventListener('input', (e) => {
  const f = e.target;
  if (!f.classList.contains('field')) return;
  f.value = normalizeCode(f.value).slice(0, 4);
  if (codeNote === 'invalid' || codeNote === 'offline') setCodeState('');
  const i = +f.dataset.i;
  if (f.value.length === 4 && i < 3) fieldEls()[i].focus();
  updateCodeButton();
});
root.addEventListener('paste', (e) => {
  if (!e.target.classList.contains('field')) return;
  const text = (e.clipboardData && e.clipboardData.getData('text')) || '';
  if (normalizeCode(text).length > 4) { e.preventDefault(); spreadCode(text); }
});
root.addEventListener('keydown', (e) => {
  const f = e.target;
  if (!f.classList || !f.classList.contains('field')) return;
  const i = +f.dataset.i;
  if (e.key === 'Backspace' && !f.value && i > 1) { e.preventDefault(); const p = fieldEls()[i - 2]; p.focus(); p.value = p.value.slice(0, -1); updateCodeButton(); }
  else if (e.key === 'Enter' && !$('code-pair').disabled) submitCode();
});
root.addEventListener('scroll', (e) => {
  const c = e.target.classList;
  if (!c) return;
  if (c.contains('chips')) markChips();
  else if (c.contains('fx')) recheckRead();
}, true);
window.addEventListener('resize', () => { markChips(); if (view === 'focus' || view === 'review') recheckRead(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheet) closeSheet(); });
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; if (sheet && sheet.kind === 'install') renderSheet(); });
window.addEventListener('appinstalled', () => { deferredPrompt = null; if (sheet && sheet.kind === 'install') closeSheet(); });

document.addEventListener('touchstart', () => {}, { passive: true }); // lets :active pressed states fire on iOS

// ---------- boot ----------
async function boot() {
  const supported = window.isSecureContext && window.crypto && crypto.subtle && window.PublicKeyCredential && window.indexedDB;
  if (!supported) { view = 'unsupported'; render(); return; }

  const mq = matchMedia('(max-width: 389px)');
  const mqNarrow = matchMedia('(max-width: 359px)');
  const applySmall = () => { document.body.classList.toggle('small', mq.matches); document.body.classList.toggle('narrow', mqNarrow.matches); };
  applySmall();
  // A turn of the phone redraws the screen: the code typed so far is put back.
  const redraw = () => { const typed = view === 'code' ? codeValue() : ''; applySmall(); render(); if (typed) spreadCode(typed); };
  mq.addEventListener('change', redraw);
  mqNarrow.addEventListener('change', redraw);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(pollTimer);
    else { closeSlots(); if (session) takeStored().then(() => { schedulePoll(0); checkAccount(); syncPush(); }); }
  });
  window.addEventListener('online', closeSlots);
  window.addEventListener('hashchange', async () => {
    const raw = takeLink();
    let ok = false;
    try { ok = await adoptLink(raw); } catch { codeNote = 'invalid'; }
    if (ok && (view !== 'paired' && view !== 'result' && !busy)) route();
  });
  // A tap on a notification opens the list.
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => {
    if (!e.data || e.data.type !== 'open-list' || !session || busy) return;
    tab = 'requests'; reviewing = null; resultState = null; route();
  });

  try {
    const keys = ['pairs', 'history', 'pending', 'push', ...PAIR_KEYS];
    const values = await Promise.all(keys.map(kvGet));
    const held = Object.fromEntries(keys.map((k, i) => [k, values[i]]));
    const stored = readStore(held);
    if (stored.write) await kvMove(stored.write, stored.remove);
    pairs = stored.pairs.map(asPair);
    entries = stored.history.filter((h) => h && typeof h.title === 'string' && h.outcome).slice(0, HISTORY_MAX);
    push = held.push || null;
    ended = listOf(await kvGet('ended'));
    const past = [];
    for (const item of stored.pending) {
      const p = pairOf(item.pairId), r = p && parseFor(p, item.raw);
      if (!r || seen.has(r.key)) continue;
      seen.add(r.key);
      if (r.expiresAt <= Date.now()) { past.push(r); addHistory(r, 'expired'); } else { r.kept = true; queue.push(r); }
    }
    sortQueue();
    dropPending(past);
  } catch { /* treat as unpaired */ }

  // The local flag of earlier builds is not a session: such a phone signs in.
  try { localStorage.removeItem('vault-session'); } catch { /* ignore */ }
  try {
    if (location.pathname === '/auth/callback') {
      const params = new URLSearchParams(location.search);
      history.replaceState(null, '', '/'); // the code leaves the address at once
      link = await auth.waiting();
      signingIn = true; render();
      try { await auth.finish(params); }
      catch (e) { signNote = e.code === 'device_limit' ? 'signinDevices' : e.code === 'offline' ? 'signinOffline' : e.code === 'expired' ? 'signinExpired' : 'signinFailed'; }
      signingIn = false;
    }
    session = await auth.session();
  } catch { signingIn = false; session = null; }

  try { await adoptLink(takeLink()); } catch { codeNote = 'invalid'; }
  route();
  setInterval(tick, 250);

  if ('serviceWorker' in navigator) {
    try { await navigator.serviceWorker.register('/sw.js', { type: 'module' }); } catch { /* no offline copy and no notifications */ }
  }
  closeSlots();
  checkAccount();
  syncPush();
}
boot();
