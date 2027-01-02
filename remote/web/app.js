// Vault phone app: remote approval with a WebAuthn passkey. WebCrypto only, no dependencies.
import {
  b64u, unb64u, sha256, utf8, sendMsg, recvMsgs, relay, RelayError,
  normalizeCode, isCode, parseLinkFragment, kvGet, kvSet, kvDel, kvMove, kvChange, parseRequest, pairKeys, sendUnlockMsg, answerWithin,
} from './core.js';
import * as ui from './ui.js?v=16';
import { t, dateText } from './i18n.js?v=16';
import { shown } from './text.js';
import { BATCH_CHALLENGE_PREFIX, PAIR_CHALLENGE_PREFIX } from './protocol/labels.js';
import { slotIdentity, splitCode } from './protocol/code.js';
import * as spake2 from './protocol/spake2.js';
import { prfSalt, unlockShare, sealBox, unlockChallenge } from './protocol/unlock.js';
import { createAuth } from './auth.js';
import { choiceAt, newPush, renewPush, tellPush } from './push.js';
import { readQr } from './qr-read.js';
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
const RESULT_MS = 2500; // a result closes by itself
const GUARD_MS = 600; // taps meant for the screen before do nothing
const LIVELY_MS = 10000; // after an answer the next request, or what came of it, is asked for at the fast pace
const SCAN_MS = 200;
const SCAN_PX = 640;

const root = document.getElementById('root');
const layer = document.getElementById('layer');
const appEl = document.getElementById('app');
const sayEl = document.getElementById('say');
const $ = (id) => document.querySelector('[data-testid="' + id + '"]');

// ---------- state ----------
let view = 'welcome';        // welcome pair confirm paired list review focus result history settings removed unsupported
let tab = 'requests';
let sheet = null;            // { kind: 'unpair', pairId } | { kind: 'device', pairId } | { kind: 'install', before }
let session = null;          // the Cosmic session, as auth.js keeps it
// The paired computers: what storage keeps (store.js) and, in memory only, how each one is doing.
let pairs = [];
let link = null;             // pending link: { pairId, accessToken, encKey, unlockKey } (S never kept)
let pairedId = '';           // the computer just paired
let queue = [];              // pending requests of every computer, oldest first
let entries = [];
let histFilter = 'all';
let focusKey = null;
let reviewing = null;        // View all: { keys, seq, off }, exactly the requests shown, of every computer, `off` being the ones left unticked
let listOrder = [];          // the keys as the list on screen has them: what arrives goes after them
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
let resultState = null;      // { kind, r, reason, how, left, from }: `left` is what remains of the time before it closes
let resultTimer = null;
let codeText = '';           // the code typed on the pair screen, kept through a redraw
let pairSeq = 0;             // a code answered after the pair screen was left is dropped
let codeRun = null;          // the code being checked: { code, seq }
let sentCode = '';           // the code sent last from this screen
let guardUntil = 0;          // until then Approve, Reject and the bulk buttons do nothing
let bulkUntil = 0;           // the same for the bulk buttons alone, when what they cover changed under a finger
let drawnBulk = '';          // what the bulk buttons drawn last cover
let drawnShape = null;       // which request screen was drawn last
let livelyUntil = 0;         // until then the relay is asked at the fast pace
let byTap = false;           // the screen about to be drawn was asked for by a tap on it
const stayed = new Set();    // requests gone back from: not opened by themselves again
let lastResult = null;
let pairing = false;
let fast = false;
let pollTimer = null;
let deferredPrompt = null;
let lastFocusEl = null;
let lastFocusMark = '';      // how to find it again when the screen was drawn anew under the sheet
let lostFocus = '';          // a control that had the keyboard and cannot take it for the moment
let gate = false;            // the request or review screen: it is not all read yet, so Approve waits
let allAct = '';             // Approve all or Reject all on its way: 'approve' or 'deny' (its button shows the spinner)
let allPair = '';            // the computer of that button ('' for Reject all over several)
const listNotes = new Map(); // pairId -> what did not go through in its last Approve all or Reject all
let sendAct = 'approve';     // the answer on its way while busy: 'approve' or 'deny' (its button shows the spinner)
let shownFocus = null;       // the request the focus screen last drew
let quiet = false;           // the next drawing is a turn or a new window size: nothing moves
let shownKind = null;        // the screen last drawn, as motion sees it (a tablet's two panes are the list)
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
// The layout follows the screen, not only the window: a keyboard that opens on a tablet takes height from the window and must change nothing.
// `wide` is a tablet either way (from 700 px of window, an iPad mini upright being 744), or a computer's window; `low` is a phone on its side.
function layout() {
  const w = window.innerWidth, h = window.innerHeight;
  const tabletScreen = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) >= 600;
  const wide = w >= (tabletScreen ? 700 : 768) && (tabletScreen || h > 480);
  return { wide, low: !wide && w > h && h <= 480 };
}
const isTablet = () => document.body.classList.contains('wide');
const isLow = () => document.body.classList.contains('low');
const guarded = () => performance.now() < guardUntil;
const bulkGuarded = () => guarded() || performance.now() < bulkUntil;
const holdAnswers = () => { guardUntil = performance.now() + GUARD_MS; };
const stalled = () => offline() || unreachable();
// The next request to show by itself: oldest first, unlock first (the queue is sorted so), never one gone back from.
const nextUp = () => queue.find((r) => !stayed.has(r.key)) || null;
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
const reviewedPairs = () => [...new Set(reviewed().map((r) => r.pairId))];
// What a computer said stands after this phone proved itself to it, kept in memory only. The computer checks it by its own clock; here it only draws
// the button and chooses what to send first.
const standingOf = (p) => (p && p.standing && performance.now() < p.standing.until ? p.standing : null);
function setStanding(p, m) {
  const had = !!standingOf(p);
  p.standing = typeof m.standingFor === 'number' && m.standingFor > 0 && typeof m.grant === 'string' ? { grant: m.grant, until: performance.now() + m.standingFor } : null;
  if (had !== !!standingOf(p) && (view === 'focus' || view === 'review')) syncApprove();
}
const digestOf = async (text) => b64u(await sha256(utf8(text)));
// The choice made for the request on screen. It is never kept: every request starts at "once".
let pick = null;
const allowOf = (r) => (pick && r && pick.key === r.key ? pick.value : 'once');
function choose(value) {
  const r = focused();
  if (!r || busy || sheet?.kind !== 'allow' || sheet.pairId !== r.key) { closeSheet(); return; }
  pick = { key: r.key, value };
  byTap = true;
  closeSheet();
  render();
}
const ALLOW_DEFAULT = 480;
// "Everything" as that computer last said it: what is left runs on this phone's own clock, and the time shown is the wall's.
function setAll(p, m) {
  if (typeof m.allowMinutes === 'number' && Number.isInteger(m.allowMinutes) && m.allowMinutes >= 1 && m.allowMinutes <= 1440) p.allowMinutes = m.allowMinutes;
  const left = m.approveAll && m.approveAll.left, next = !m.approveAll || (left !== null && !(left > 0)) ? null : left === null ? { until: null, ends: Infinity } : { until: Date.now() + left, ends: performance.now() + left };
  const was = p.all || null;
  p.all = next;
  if (!was !== !next || was && next && (was.until === null) !== (next.until === null) || was && next && Math.abs(was.until - next.until) > 30000) redrawList();
}
// Stopping takes power away, so it asks for nothing; the line stays until the message left this phone.
async function stopAll(p) {
  if (!p) return;
  try { await sendMsg(p, { type: 'approve-all-stop' }); p.all = null; listNotes.delete(p.pairId); }
  catch { listNotes.set(p.pairId, 'offline'); }
  redrawList();
}
// Approved by the computer without asking: it goes into the history, and its card, if it was on its way, goes.
function autoApproved(p, m) {
  const r = typeof m.req === 'string' && parseFor(p, m.req);
  if (!r || entries.some((h) => h.outcome === 'auto' && h.id === r.id && h.pairId === p.pairId)) return;
  const held = queue.find((q) => q.key === r.key);
  seen.add(r.key);
  addHistory(r, 'auto', Number.isFinite(m.at) ? m.at : Date.now());
  // The one this phone is answering ends by its own result.
  if (held) setEnded(held);
  if (held && !(busy && view === 'focus' && focusKey === r.key)) {
    removeRequest(held);
    if (view === 'focus' && focusKey === r.key) { focusKey = null; focusNote = ''; view = 'list'; render(); return; }
    redrawRequests();
  } else if (view === 'history') render();
}
// The rows of the list, in the order they are drawn: a list drawn anew goes by computer and then by age; while it is on screen, what arrives goes at
// the end, so that no row moves from under a finger.
function listRows(fresh) {
  if (fresh) listOrder = [];
  const at = new Map(listOrder.map((key, i) => [key, i]));
  const known = queue.filter((r) => at.has(r.key)).sort((a, b) => at.get(a.key) - at.get(b.key));
  const rest = queue.filter((r) => !at.has(r.key));
  const items = known.length ? [...known, ...rest] : live().flatMap((p) => rest.filter((r) => r.pairId === p.pairId));
  listOrder = items.map((r) => r.key);
  return items;
}

// A plain label for this phone, shown in the Vault's list of paired phones and in the Cosmic account. No identifier: the platform family only.
function deviceName() {
  const ua = navigator.userAgent || '';
  if (/iPhone/.test(ua)) return 'iPhone';
  // An iPad's Safari says it is a Mac, and an Android tablet leaves "Mobile" out.
  if (/iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'iPad';
  return /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Android phone' : 'Android tablet') : 'Phone';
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
  if (busy || pairing || checkingCode()) return;
  try {
    const [heldPairs, heldPending, heldHistory, heldPush] = await Promise.all(['pairs', 'pending', 'history', 'push'].map(kvGet)), heldEnded = listOf(await kvGet('ended'));
    if (busy || pairing || checkingCode() || !Array.isArray(heldPairs)) return;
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
function addHistory(r, outcome, at = Date.now()) {
  setEnded(r);
  const commands = r.kind === 'run' && r.fields && r.fields.commands;
  const cmd = commands && commands.length ? commands[0].slice(0, 200) : '';
  const entry = { id: r.id, pairId: r.pairId, kind: r.kind, title: r.title, sub: r.sub, ...cmd ? { cmd } : {}, ...commands ? { count: commands.length } : {}, ...r.fields && r.fields.passkey ? { passkey: r.fields.passkey } : {}, ...r.fields && r.fields.reads ? { reads: r.fields.reads, app: r.fields.app } : {}, outcome, at };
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
    for (const at of ['data-testid', 'data-act', 'data-exp', 'data-id']) n.removeAttribute(at);
    if (n.tagName === 'VIDEO') n.removeAttribute('src');
  }
  g.setAttribute('aria-hidden', 'true');
  g.inert = true;
  g.style.pointerEvents = 'none';
  // A copy put back in the page would play its entrance again, over the screen that comes: it shows what was seen, as it was.
  for (const n of [g, ...g.querySelectorAll('*')]) if (!n.closest('.auto, .spin')) n.style.animation = 'none';
  return g;
}
const TAB_VIEWS = new Set(['list', 'history', 'settings']);
let shownView = null;
// Which of the list's screens is drawn: the list itself, or that a computer is off or does not answer.
const listFace = () => { const s = root.firstElementChild; return s?.querySelector('.emptyin') ? s.dataset.testid + ':' + (s.dataset.state || '') : ''; };
let lastBadgeN = null;
// Where one screen gives way to another. Beside the list, "View all" comes over the right pane only.
function transitionKind(prev, next) {
  if (!prev || prev === next) return null;
  if (TAB_VIEWS.has(prev) && TAB_VIEWS.has(next)) return 'tabs';
  if (next === 'split-review') return prev === 'list' ? 'over' : 'fade';
  if (prev === 'split-review') return next === 'list' ? 'back' : 'fade';
  if (isTablet()) return 'fade';
  if (prev === 'result' && next === 'focus') return 'next';
  if (prev === 'focus' && next === 'review') return 'push';
  if (prev === 'review' && (next === 'focus' || next === 'list')) return 'pop';
  // with the rail on the low screen the list and the request are not the same width, so they cross instead of sliding
  if (!isLow() && prev === 'list' && (next === 'focus' || next === 'review')) return 'push';
  if (!isLow() && prev === 'focus' && next === 'list') return 'pop';
  return 'fade';
}
const ROW_OUT_MS = 130;
function snapRows() {
  const list = root.querySelector('[data-testid="request-list"]');
  if (!list) return null;
  const lr = list.getBoundingClientRect();
  const m = new Map();
  for (const el of list.querySelectorAll('.rq[data-id]')) {
    const r = el.getBoundingClientRect();
    m.set(el.dataset.id, { top: r.top, rel: r.top - lr.top, h: r.height, node: el, ghost: null });
  }
  for (const o of m.values()) o.ghost = ghostOf(o.node);
  m.listH = lr.height;
  return m;
}
function playRows(before) {
  const list = root.querySelector('[data-testid="request-list"]');
  if (!before || !list || reduce()) return;
  const ids = new Set();
  const rows = [...list.querySelectorAll('.rq[data-id]')];
  for (const el of rows) ids.add(el.dataset.id);
  // An ended row is gone from sight before the others close over where it was, so that none is drawn over another.
  const gone = [...before.keys()].some((id) => !ids.has(id));
  const delay = gone ? ROW_OUT_MS : 0;
  for (const el of rows) {
    const o = before.get(el.dataset.id);
    if (!o) anim(el, [{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 220, delay, easing: EASE_OUT, fill: 'backwards' });
    else {
      const dy = o.top - el.getBoundingClientRect().top;
      if (Math.abs(dy) > 1) anim(el, [{ transform: 'translateY(' + dy + 'px)' }, { transform: 'none' }], { duration: 220, delay, easing: EASE_OUT, fill: 'backwards' });
    }
  }
  for (const [id, o] of before) {
    if (ids.has(id)) continue;
    const g = o.ghost;
    g.style.position = 'absolute';
    g.style.left = '0px';
    g.style.top = (o.rel - list.clientTop) + 'px';
    g.style.width = list.clientWidth + 'px';
    g.style.height = o.h + 'px';
    list.appendChild(g);
    whenDone(anim(g, [{ opacity: 1 }, { opacity: 0 }], { duration: ROW_OUT_MS, easing: EASE_IN, fill: 'forwards' }), () => g.remove());
  }
}
// Only transform and opacity move. Entrances take up to 240 ms, what leaves about a fifth less.
const MOTION_MS = { push: 240, pop: 200, next: 240, over: 240, back: 190, tabs: 180, fade: 160 };
// The transition on screen: what is needed to carry it on when the same screen is drawn again in the middle of it.
let motion = null;
// The leaving screen is drawn where it was, scrolled as it was, so that nothing jumps in the first frame.
function leavingOf(el) {
  if (!el) return null;
  const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
  const x = style.transform === 'none' ? 0 : new DOMMatrixReadOnly(style.transform).m41;
  return { node: ghostOf(el), left: rect.left - x, top: rect.top, width: rect.width, height: rect.height,
    from: { transform: style.transform, opacity: Number(style.opacity) }, scrolls: [...el.querySelectorAll('.scroll,.fx,.chips')].map((n) => [n.scrollTop, n.scrollLeft]) };
}
function placeGhost(screen, old) {
  const host = screen.parentElement, box = host.getBoundingClientRect(), g = old.node;
  Object.assign(g.style, { position: 'absolute', margin: '0', left: (old.left - box.left) + 'px', top: (old.top - box.top) + 'px', width: old.width + 'px', height: old.height + 'px', right: 'auto', bottom: 'auto' });
  host.appendChild(g);
  [...g.querySelectorAll('.scroll,.fx,.chips')].forEach((n, i) => { if (old.scrolls[i]) [n.scrollTop, n.scrollLeft] = old.scrolls[i]; });
  return g;
}
// Everything of a screen but the sections, which beside the list sit inside a pane.
const underDock = (el) => [...el.children].flatMap((c) => (c.classList.contains('dock') ? [] : c.querySelector('.dock') ? underDock(c) : [c]));
// Plays `kind` from `elapsed` ms in; returns how long it still lasts.
function playScreen(kind, screen, old, elapsed = 0) {
  if (!screen || !kind) return 0;
  const rm = reduce(), split = kind === 'over' || kind === 'back';
  if (rm && !split) kind = 'fade';
  const ms = rm ? 120 : MOTION_MS[kind];
  const ghost = old ? placeGhost(screen, old) : null;
  const running = [];
  const play = (el, frames, opts) => { const a = anim(el, frames, { duration: ms, easing: EASE_OUT, ...opts }); if (a) { a.currentTime = elapsed; running.push(a); } };
  const solid = (el, z) => { el.style.zIndex = z; el.style.backgroundColor = 'var(--ground)'; };
  const from = old ? old.from : { transform: 'none', opacity: 1 };
  const still = { transform: 'none', opacity: 1 };
  if (rm && kind === 'back' && ghost) {
    solid(ghost, '2');
    play(ghost, [{ opacity: 1 }, { opacity: 0 }], { easing: 'ease-out', fill: 'forwards' });
  } else if (rm) {
    solid(screen, '1');
    if (ghost) ghost.style.zIndex = '0';
    play(screen, [{ opacity: 0 }, { opacity: 1 }], { easing: 'ease-out' });
  }
  else if (kind === 'push' && ghost) {
    solid(screen, '1'); ghost.style.zIndex = '0';
    play(screen, [{ transform: 'translateX(100%)' }, { transform: 'none' }]);
    play(ghost, [from, { transform: 'translateX(-18%)', opacity: 0.4 }], { fill: 'forwards' });
  } else if (kind === 'pop' && ghost) {
    solid(ghost, '2');
    play(screen, [{ transform: 'translateX(-18%)', opacity: 0.4 }, still]);
    play(ghost, [from, { transform: 'translateX(100%)', opacity: 1 }], { fill: 'forwards' });
  } else if (kind === 'next' && ghost) {
    solid(screen, '1'); solid(ghost, '0');
    play(screen, [{ transform: 'translateX(100%)' }, { transform: 'none' }]);
    play(ghost, [from, { transform: 'translateX(-100%)', opacity: 0.4 }], { fill: 'forwards' });
  } else if (kind === 'over' && ghost) {
    solid(screen, '1'); ghost.style.zIndex = '0';
    play(screen, [{ transform: 'translateX(16px)', opacity: 0 }, still]);
  } else if (kind === 'back' && ghost) {
    solid(ghost, '2');
    play(ghost, [from, { transform: 'translateX(16px)', opacity: 0 }], { fill: 'forwards' });
  } else if (kind === 'tabs' && ghost) {
    // the sections stay put; only what is under them changes
    screen.style.zIndex = '1'; ghost.style.zIndex = '0';
    const dock = ghost.querySelector('.dock');
    if (dock) dock.style.visibility = 'hidden';
    for (const c of underDock(screen)) play(c, [{ opacity: 0 }, { opacity: 1 }], { easing: 'ease-out' });
    for (const c of ghost.children) play(c, [{ opacity: 1 }, { opacity: 0 }], { easing: 'ease-out', fill: 'forwards' });
  } else {
    if (ghost) { screen.style.zIndex = '1'; ghost.style.zIndex = '0'; screen.style.backgroundColor = 'var(--ground)'; }
    play(screen, [{ opacity: 0 }, { opacity: 1 }], { easing: 'ease-out' });
  }
  const last = running[running.length - 1];
  whenDone(last, () => { if (ghost) ghost.remove(); screen.style.zIndex = ''; screen.style.backgroundColor = ''; });
  return Math.max(0, ms - elapsed);
}
// The marker of the section slides along the rail from the one left behind.
function slideMarker(from) {
  const on = root.querySelector('.dk.on');
  if (!from || !on || reduce()) return;
  const to = on.getBoundingClientRect(), dx = from.left - to.left, dy = from.top - to.top;
  if (dx || dy) anim(on, [{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'none' }], { duration: 200, easing: EASE_OUT, pseudoElement: '::before' });
}
function pulseBadge() {
  const bd = root.querySelector('.badge');
  if (!root.querySelector('.dock')) return;
  const n = bd ? (parseInt(bd.textContent, 10) || 0) : 0;
  if (bd && lastBadgeN !== null && n !== lastBadgeN && !reduce()) {
    anim(bd, lastBadgeN === 0
      ? [{ transform: 'scale(0.5)', opacity: 0 }, { transform: 'none', opacity: 1 }]
      : [{ transform: 'scale(1)' }, { transform: 'scale(1.3)', offset: 0.4 }, { transform: 'scale(1)' }], { duration: lastBadgeN === 0 ? 200 : 240, easing: EASE_OUT });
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
  return { pairId: p.pairId, name: p.name, state: st.state, dot: st.dot, note: listNotes.get(p.pairId) || '', all: p.all || null };
});
// What Settings, a computer's sheet and the paired screen say of one computer.
const computerView = (p) => ({ pairId: p.pairId, name: p.name, ...pairState(p), pairedOn: p.pairedAt ? dateText(p.pairedAt, false) : '', unlock: unlockState(p), unlockNote: p.unlockNote || '', unlockBusy: !!p.unlockBusy });
function notifyState() {
  if (installPlatform() === 'ios' && !standalone()) return 'home';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return push && push.endpoint && Notification.permission === 'granted' ? 'on' : 'off';
}
// Which screen is drawn. On a tablet, requests waiting are shown beside their list, as the request view; with none, the list is alone.
function settleView() {
  if (view === 'review' && !reviewed().length) { reviewing = null; view = 'list'; }
  if (isTablet()) {
    if (view === 'list' && queue.length && live().length && !stalled()) view = 'focus';
    else if (view === 'focus' && stalled()) view = 'list';
  }
  if (view === 'focus' && !focused()) {
    if (isTablet() && queue.length && !stalled()) { focusKey = queue[0].key; focusNote = ''; retryLabel = false; }
    else view = 'list';
  }
  if (view === 'paired' && !pairOf(pairedId)) view = 'list';
}
// A request screen that appears or changes without the person's own tap on it holds the answers for a moment.
function guardShape() {
  const shape = view === 'focus' ? 'r:' + focusKey : view === 'review' ? 'review:' + reviewing.seq : view;
  // Their own tap for this screen ends the wait left by the one before; otherwise a screen they did not ask for starts it.
  if (byTap) guardUntil = 0;
  else if (shape !== drawnShape && (/^r(eview)?:/.test(shape) || /^(r:|review:|result$)/.test(drawnShape || ''))) holdAnswers();
  drawnShape = shape;
  byTap = false;
}
// Reject all has no proof: when a request leaves the ones listed under it, the rows move and it covers another set, so the buttons wait a moment.
function guardBulk(listed) {
  const bulk = listed ? reviewed().map((r) => r.key).join() : '';
  if (listed && shownView === 'review' && bulk !== drawnBulk) bulkUntil = performance.now() + GUARD_MS;
  drawnBulk = bulk;
}
// The same control in a screen drawn again, as a selector: its test id and what tells it from its neighbours. '' for anything else.
const markOf = (el) => (el && el.dataset && el.dataset.testid ? ['testid', 'id', 'pair', 'tab', 'f'].map((k) => (el.dataset[k] === undefined ? '' : '[data-' + k + '="' + CSS.escape(el.dataset[k]) + '"]')).join('') : '');
// Said to a screen reader when the screen changes by itself.
const say = (...parts) => { sayEl.textContent = shown(parts.filter(Boolean).join('. ')); };
function render() {
  if (focusObs) { focusObs.disconnect(); focusObs = null; }
  settleView();
  if (view !== 'pair') stopScan();
  if (view !== 'result') { clearTimeout(resultTimer); resultTimer = null; }
  guardShape();
  const entering = shownView !== view;
  // Beside the list the request and the list are one screen; "View all" takes the place of the request only.
  const cur = isTablet() && view === 'focus' ? 'list' : isTablet() && view === 'review' ? 'split-review' : view;
  const beside = (k) => k === 'list' || k === 'split-review';
  const rowsNow = () => listRows(!(beside(cur) && beside(shownKind)));
  if (view === 'pair' && entering) { codeText = ''; codeNote = ''; sentCode = ''; camFailed = false; pairSeq++; }
  let html;
  const now = Date.now();
  switch (view) {
    case 'welcome': html = ui.welcome({ note: signNote, busy: signingIn }); break;
    case 'pair': html = ui.pair(); break;
    case 'confirm': html = ui.confirm({ note: confirmNote, busy: pairing }); break;
    case 'paired': {
      const p = pairOf(pairedId);
      html = ui.paired(p.name, { ...computerView(p), notify: notifyState(), notifyNote, canInstall: !!deferredPrompt });
      break;
    }
    case 'list': {
      const first = live()[0], name = first ? first.name : 'Vault';
      html = offline() ? ui.stateScreen('offline', { name: live().length > 1 ? t('nComputers', live().length) : name, tabN: queue.length })
        : unreachable() ? ui.stateScreen('unreachable', { name, lastSeen: Math.max(...live().map((p) => p.lastSeen)), tabN: queue.length })
          : ui.list(rowsNow(), listGroups(), now, queue.length);
      break;
    }
    case 'review': {
      const ids = reviewedPairs(), p = ids.length === 1 && pairOf(ids[0]);
      const computers = ids.length > 1 ? ids.map((id) => ({ pairId: id, name: pairOf(id).name, items: reviewed().filter((r) => r.pairId === id), standing: !!standingOf(pairOf(id)), gate: !groupRead(id) })) : [];
      html = ui.review(reviewed(), { name: p && live().length > 1 ? p.name : '', computers, off: reviewing.off, note: reviewNote, busy, sending: busy ? allAct : '', sendingPair: allPair, gate, standing: !!standingOf(p) });
      if (isTablet()) html = ui.tablet(ui.list(rowsNow(), listGroups(), now, queue.length, focusKey), html);
      break;
    }
    case 'focus': {
      const r = focused();
      html = ui.focus(r, { n: queue.length, idx: queue.indexOf(r), note: focusNote, busy, retry: retryLabel, act: sendAct, many: live().length > 1, all: batchableAll().length >= 2, standing: !!standingOf(pairOf(r.pairId)), allow: allowOf(r) });
      if (isTablet()) html = ui.tablet(ui.list(rowsNow(), listGroups(), now, queue.length, focusKey), html);
      break;
    }
    case 'result': html = ui.result(resultState.kind, resultState.r, { ...resultState, next: !!nextUp() }); break;
    case 'history': html = ui.history(entries, histFilter, now, queue.length); break;
    case 'settings':
      html = ui.settings({
        email: session ? session.email : '', computers: pairs.map(computerView),
        notify: notifyState(), notifyNote, install: !standalone() && (!!deferredPrompt || installPlatform() === 'ios'), version: 'Vault ' + versionLabel(), tabN: queue.length,
      });
      break;
    case 'removed': html = ui.stateScreen('removed', { name: pairs.length === 1 ? pairs[0].name : t('nComputers', pairs.length), tabN: queue.length }); break;
    default: html = ui.unsupported();
  }
  guardBulk(view === 'review');
  const still = quiet;
  quiet = false;
  const kind = still ? null : transitionKind(shownKind, cur);
  const old = root.firstElementChild;
  const split = kind === 'over' || kind === 'back';
  // the same screen drawn again in the middle of its transition carries it on
  const carried = !kind && !still && motion && motion.cur === cur && performance.now() - motion.at < motion.ms ? motion : null;
  const leaving = kind ? leavingOf(split ? old?.querySelector('.pane.r > .screen') : old) : null;
  const marker = kind === 'tabs' && (isTablet() || isLow()) ? root.querySelector('.dk.on')?.getBoundingClientRect() : null;
  const rows = !still && cur === 'list' && shownKind === 'list' ? snapRows() : null;
  // What an empty list says comes in only when it says something else, not each time it is drawn again (its section tapped while it is on screen).
  const face = shownKind === cur && view === 'list' ? listFace() : null;
  // A redraw of the same request or review (another request came or went) keeps where the person had scrolled to; a redraw that reflows content
  // not yet read goes back to its top (measureRead).
  const here = view === 'focus' ? focusKey : view === 'review' ? 'review:' + reviewing.seq : null;
  const oldFx = here && !entering && shownFocus === here ? root.querySelector('.fx') : null;
  const keepTop = oldFx ? oldFx.scrollTop : 0;
  const listed = (k) => k === 'list' || k === 'split-review';
  const oldList = (cur === shownKind && cur === 'settings') || (listed(cur) && listed(shownKind)) ? root.querySelector('.scroll') : null;
  const listTop = oldList ? oldList.scrollTop : 0;
  // The control that had the keyboard keeps it, also when it cannot take it until a later redraw (it was disabled meanwhile).
  const held = shownKind !== cur ? '' : root.contains(document.activeElement) ? markOf(document.activeElement) : document.activeElement === document.body ? lostFocus : '';
  shownView = view;
  shownKind = cur;
  shownFocus = here;
  root.innerHTML = html;
  if (!entering && (view === 'paired' || view === 'result' || view === 'welcome')) root.firstElementChild.classList.add('still');
  if (keepTop) { const fx = root.querySelector('.fx'); if (fx) fx.scrollTop = keepTop; }
  if (listTop) { const sc = root.querySelector('.scroll'); if (sc) sc.scrollTop = listTop; }
  lostFocus = '';
  if (held) { const el = root.querySelector(held); if (el) el.focus({ preventScroll: true }); if (!el || document.activeElement !== el) lostFocus = held; }
  const screenEl = (part) => (part === 'over' || part === 'back' ? root.querySelector('.pane.r > .screen') : root.firstElementChild);
  if (kind) {
    const lasts = playScreen(kind, screenEl(kind), leaving);
    motion = { kind, old: leaving, cur, at: performance.now(), ms: lasts };
    // the wait before a screen nobody asked for takes an answer starts when the motion ends
    if (guarded()) guardUntil += lasts;
  } else if (carried) playScreen(carried.kind, screenEl(carried.kind), carried.old, performance.now() - carried.at);
  else motion = null;
  slideMarker(marker);
  playRows(rows);
  if (face !== null && face !== listFace() && !still && !reduce()) anim(root.querySelector('.emptyin'), [{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
  pulseBadge();
  if (view === 'pair') restorePair(entering);
  if (view === 'history') { markChips(); requestAnimationFrame(markChips); }
  markFades(); requestAnimationFrame(markFades);
  if (view === 'result' && entering) say(ui.resultTitle(resultState.kind, resultState.r, resultState.how), resultState.reason || resultState.r.comp);
  if (view === 'focus' || view === 'review') setupRead();
  if (view === 'result') runResult();
}

// ---------- results ----------
// A result that closes by itself waits RESULT_MS of the page being seen; the fill of its button says how much of that has passed.
function runResult() {
  if (view !== 'result' || !resultState || !ui.closesAlone(resultState.kind)) return;
  if (!resultTimer && !document.hidden) { resultState.from = performance.now(); resultTimer = setTimeout(closeResult, resultState.left); }
  const button = $('result-done');
  if (!button) return;
  const spent = RESULT_MS - resultState.left + (resultTimer ? performance.now() - resultState.from : 0);
  const fill = button.querySelector('i');
  if (fill) fill.style.animationDelay = '-' + Math.round(spent) + 'ms';
  button.classList.toggle('hold', document.hidden);
}
function holdResult() {
  if (!resultTimer) return;
  clearTimeout(resultTimer); resultTimer = null;
  resultState.left = Math.max(0, resultState.left - (performance.now() - resultState.from));
}
// Then the next request that waits, or the list.
function closeResult() {
  clearTimeout(resultTimer); resultTimer = null;
  resultState = null; focusKey = null; tab = 'requests';
  const next = nextUp();
  if (next) focusKey = next.key;
  if (next && !isTablet() && session && !link && live().length && !stalled()) { focusNote = ''; retryLabel = false; view = 'focus'; render(); sayRequest(); schedulePoll(0); }
  else route();
}
// What arrives while a result is up changes what its button says.
function refreshNext() {
  const label = view === 'result' && resultState && ui.closesAlone(resultState.kind) && $('result-done')?.querySelector('span');
  if (label) label.textContent = t(nextUp() ? 'nextRequest' : 'done');
}

// ---------- reading the request ----------
// The area under the header scrolls as one: the card with every command (or, in a review, every card), then any notice. Approve waits until the end
// of that content was read (scrolled into view within 2 px); content that fits is not held. Reject is never held.
let measured = { id: null, box: '' }; // what was read and its size at the last check
const readKey = () => (view === 'review' ? reviewing && 'review:' + reviewing.seq : focused() && focusKey);
// Over several computers each group has its own button, which waits until that group was seen to its end.
const groupRead = (pairId) => !!reviewing && (readIds.has('review:' + reviewing.seq + ':' + pairId) || !gate);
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
  if (view !== 'review') return;
  const edge = fx.getBoundingClientRect().bottom + 2;
  for (const group of fx.querySelectorAll('[data-group]')) if (group.getBoundingClientRect().bottom <= edge) readIds.add(id + ':' + group.dataset.group);
}
// A button's inside is redrawn only when it changes (this runs on every scroll; a redraw would restart the spinner).
const drawn = new WeakMap();
function setInner(el, html) { if (drawn.get(el) !== html) { el.innerHTML = html; drawn.set(el, html); } }
function syncApprove() {
  const hint = $('scroll-hint');
  if (view === 'review') {
    for (const b of root.querySelectorAll('[data-act="review-approve"]')) {
      const pairId = b.dataset.pair, mine = tickedNow().filter((r) => !pairId || r.pairId === pairId), p = pairOf(pairId || (mine[0] && mine[0].pairId));
      const waits = pairId ? !groupRead(pairId) : gate, sending = busy && allAct === 'approve' && (!pairId || allPair === pairId);
      setInner(b, ui.reviewInner(mine.length, sending, waits, { standing: !!standingOf(p), name: pairId && p ? p.name : '' }));
      b.disabled = busy || waits || !mine.length;
    }
    if (!$('review-reject')) return;
  } else {
    const r = focused();
    const ap = $('approve'), dn = $('deny');
    if (!r || !ap) return;
    const sending = busy && focusNote === 'Sending' ? sendAct : '';
    setInner(ap, ui.approveInner(r, { sending: sending === 'approve', retry: retryLabel, standing: !!standingOf(pairOf(r.pairId)), allow: allowOf(r) }));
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
  if (sheet && sheet.kind === 'device' && !pairOf(sheet.pairId)) sheet = null;
  // The choices belong to one request: they close with it.
  if (sheet && sheet.kind === 'allow' && !(view === 'focus' && focused() && focused().key === sheet.pairId)) sheet = null;
  const inside = layer.contains(document.activeElement) ? markOf(document.activeElement) : '';
  if (!sheet) {
    const gone = layer.firstElementChild;
    layer.innerHTML = '';
    if (gone) closeGhost(gone);
    root.inert = false;
    const back = lastFocusEl && document.contains(lastFocusEl) ? lastFocusEl : lastFocusMark && root.querySelector(lastFocusMark);
    if (back) { try { back.focus(); } catch { /* ignore */ } }
    lastFocusEl = null; lastFocusMark = '';
    return;
  }
  let html = '';
  if (sheet.kind === 'device') html = ui.sheetDevice(computerView(pairOf(sheet.pairId)));
  else if (sheet.kind === 'unpair') html = ui.sheetUnpair((pairOf(sheet.pairId) || { name: 'Vault' }).name);
  else if (sheet.kind === 'allow') {
    const r = focused(), p = pairOf(r.pairId), card = ui.choosable(r);
    html = ui.sheetAllow({ title: ui.titleOf(card), value: allowOf(r), always: !(card.kind === 'ssh' && !card.fields.target), minutes: (p && p.allowMinutes) || ALLOW_DEFAULT, custom: !!sheet.custom });
  }
  else if (sheet.kind === 'install') html = ui.sheetInstall({ canPrompt: !!deferredPrompt, platform: installPlatform(), before: !!sheet.before });
  if (!lastFocusEl) { lastFocusEl = document.activeElement; lastFocusMark = markOf(lastFocusEl); }
  const wasOpen = !!layer.firstElementChild && !layer.firstElementChild.dataset.leaving;
  layer.innerHTML = html;
  root.inert = true;
  if (!wasOpen) openAnim(layer.firstElementChild);
  const bd = layer.querySelector('.bd');
  if (bd && bd.scrollHeight > bd.clientHeight + 1) bd.nextElementSibling.classList.add('ov');
  // Drawn again while it is open, the control that had the keyboard keeps it.
  const dlg = (wasOpen && inside && layer.querySelector(inside)) || layer.querySelector('.sheet');
  if (dlg) dlg.focus({ preventScroll: true });
}
const slides = () => !reduce() && !isTablet() && !isLow();
function openAnim(wrap) {
  if (!wrap) return;
  const sh = wrap.querySelector('.sheet');
  // A sheet from the foot slides over the page whole; only what darkens the page fades, or the words of both would be read at once.
  anim(wrap, [{ opacity: 0 }, { opacity: 1 }], { duration: reduce() ? 120 : 200, easing: 'ease-out', ...slides() ? { pseudoElement: '::before' } : {} });
  if (!reduce()) anim(sh, [{ transform: isTablet() || isLow() ? 'scale(0.96)' : 'translateY(100%)' }, { transform: 'none' }], { duration: 240, easing: EASE_OUT });
}
function closeGhost(wrap) {
  const g = ghostOf(wrap);
  g.dataset.leaving = '1';
  layer.appendChild(g);
  const rm = reduce();
  if (!rm) anim(g.querySelector('.sheet'), [{ transform: 'none' }, { transform: isTablet() || isLow() ? 'scale(0.96)' : 'translateY(100%)' }], { duration: 190, easing: EASE_IN, fill: 'forwards' });
  whenDone(anim(g, [{ opacity: 1 }, { opacity: 0 }], { duration: rm ? 120 : 190, easing: 'ease-in', fill: 'forwards', ...slides() ? { pseudoElement: '::before' } : {} }), () => g.remove());
}
function openSheet(kind, pairId, before = false) { sheet = { kind, pairId, before }; renderSheet(); }
function closeSheet() { sheet = null; renderSheet(); }

// The notice above the request actions.
function showFocusNote(text) {
  const el = $('request-note');
  if (!el) return;
  el.innerHTML = ui.noteHtml(text);
  el.hidden = !text || text === 'Sending'; // the pressed button says Sending itself
  if (!el.hidden && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
}
// The line under the code, and the boxes with it: in error, or read only while the code is checked.
function paintCode() {
  const el = $('code-note');
  if (!el) return;
  el.innerHTML = ui.codeNoteHtml(codeNote);
  el.hidden = !codeNote;
  el.classList.toggle('err', !!codeNote && codeNote !== 'checking');
  root.querySelector('.fields').classList.toggle('bad', codeNote === 'invalid');
  for (const f of fieldEls()) f.readOnly = codeNote === 'checking';
}
function setCodeState(key) { codeNote = key; paintCode(); }

// ---------- chips ----------
// The filter chips fade at the right edge while more of them wait off screen.
function markChips() {
  const c = root.querySelector('.chips');
  if (c) c.classList.toggle('fade', c.scrollWidth - c.clientWidth - c.scrollLeft > 1);
}

// ---------- fades ----------
// What scrolls fades at the edge where more of it waits, under the title or above the buttons, and only there.
function markFades() {
  for (const s of root.querySelectorAll('.scroll')) {
    s.classList.toggle('up', s.scrollTop > 1);
    s.classList.toggle('down', s.scrollHeight - s.clientHeight - s.scrollTop > 1);
  }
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
  pollTimer = setTimeout(pollAll, delay === undefined ? (fast || lively() ? FAST_POLL_MS : POLL_MS) : delay);
}
// A request on screen may be answered on the computer at any moment, and one just answered is followed by its news; an idle page asks slowly.
const lively = () => performance.now() < livelyUntil || (queue.length > 0 && ['list', 'focus', 'review'].includes(view));
function pollAll() {
  for (const p of live()) pollPair(p);
  schedulePoll();
}
const redrawList = () => { if (view === 'list' || view === 'settings' || (view === 'focus' && isTablet() && !busy)) render(); };
async function pollPair(p) {
  if (p.polling || p.removed) return;
  p.polling = true;
  try {
    const msgs = await recvMsgs(p);
    if (!pairs.includes(p)) return;
    const wasOff = p.offline, first = !p.heard && msgs.length > 0, wasEmpty = !queue.length;
    p.offline = false;
    if (msgs.length) { p.lastSeen = Date.now(); p.unreachable = false; p.heard = true; }
    for (const m of msgs) await handleMessage(p, m);
    if (!pairs.includes(p)) return;
    // One request that arrives while the empty list is on screen opens by itself, once all that came with it is in.
    if (wasEmpty && queue.length === 1) autoOpen();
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
  const open = focused(), listed = reviewedPairs().includes(p.pairId), mine = (open && open.pairId === p.pairId) || listed;
  dropRequests(p);
  if (listed) reviewing = null;
  if (mine && (view === 'focus' || view === 'review')) { busy = false; view = 'list'; }
  if (!live().length && (view === 'list' || view === 'focus' || view === 'review')) { clearTimeout(pollTimer); view = 'removed'; sheet = null; renderSheet(); render(); }
  else if (view === 'list' || view === 'settings' || (view === 'focus' && isTablet())) { render(); if (sheet) renderSheet(); }
}

async function handleMessage(p, m) {
  if (!m || typeof m !== 'object') return;
  // A ping says each time whether a confirmation stands; an accepted answer says it at once.
  if (m.type === 'ping' || (m.type === 'result' && m.status === 'accepted')) setStanding(p, m);
  if (m.type === 'ping') { setAll(p, m); p.hb = true; if (typeof m.unlock === 'string') setUnlock(p, m.unlock); if (p.unreachable) { p.unreachable = false; redrawList(); } }
  else if (m.type === 'request') await addRequest(p, m.req);
  else if (m.type === 'auto') autoApproved(p, m);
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
  if (ownAnswer(m)) finish(r, ownKind(r, m), { reason: m.reason === 'not_saved' ? ui.reasonText(m.reason) : '' });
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
  else refreshNext();
}
// A single request opens by itself; never over a sheet, another screen or an answer on its way, and not one gone back from. A tablet shows it
// beside the list anyway.
function autoOpen() {
  if (isTablet() || view !== 'list' || sheet || busy || !session || queue.length !== 1 || stalled() || stayed.has(queue[0].key)) return;
  focusKey = queue[0].key; focusNote = ''; retryLabel = false; view = 'focus';
  render();
  sayRequest();
}
function sayRequest() { const r = focused(), card = r && (ui.behindLock(r) || r); if (card) say(ui.titleOf(card), ui.who(card)); }
function removeRequest(r) {
  if (focusKey === r.key && view === 'focus') fast = false;
  if (sheet?.kind === 'allow' && sheet.pairId === r.key) closeSheet();
  if (pick?.key === r.key) pick = null;
  queue = queue.filter((q) => q !== r);
  waiters.get(r.key)?.(null);
  waiters.delete(r.key); deferred.delete(r.key); readIds.delete(r.key);
  dropPending([r]);
}

function tick() {
  const now = Date.now();
  // "Everything" whose time ran out leaves the list without waiting for the computer's next word.
  for (const p of live()) if (p.all && performance.now() >= p.all.ends) { p.all = null; redrawList(); }
  // A confirmation that ran out brings the fingerprint back to the button.
  if ((view === 'focus' || view === 'review') && live().some((p) => p.standing && !standingOf(p))) { for (const p of live()) if (!standingOf(p)) p.standing = null; syncApprove(); }
  for (const r of queue.filter((q) => q.expiresAt <= now)) {
    removeRequest(r);
    addHistory(r, 'expired');
    if (view === 'focus' && focusKey === r.key) { busy = false; finish(r, 'expired', { history: false }); }
    else if (view === 'list' || view === 'focus' || view === 'review') render();
  }
  document.querySelectorAll('[data-exp]').forEach((el) => {
    const s = Math.max(0, Math.ceil((+el.dataset.exp - now) / 1000));
    el.textContent = ui.mmss(s);
    el.classList.toggle('urg', s < ui.URGENT_S);
    el.closest('.rq')?.classList.toggle('urg', s < ui.URGENT_S);
  });
  document.querySelectorAll('[data-left]').forEach((el) => {
    const s = Math.max(0, Math.ceil((+el.dataset.left - now) / 1000));
    const hero = el.closest('.hero'), arc = hero.querySelector('.r1');
    el.innerHTML = ui.leftHtml(s);
    el.classList.toggle('hrs', s >= 3600);
    hero.classList.toggle('urg', s < ui.URGENT_S);
    arc.setAttribute('stroke-dashoffset', ui.ringOffset(s, +arc.dataset.total));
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
  livelyUntil = performance.now() + LIVELY_MS;
  lastResult = { text: ui.resultTitle(kind, r, how), reason, id: r.id };
  clearTimeout(resultTimer); resultTimer = null;
  resultState = { kind, r, reason, how, left: RESULT_MS, from: 0 };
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
  if (busy || !r || !p || gate || view !== 'focus' || guarded()) return;
  if (r.expiresAt <= Date.now()) { tick(); return; }
  busy = true; focusNote = ''; sendAct = 'approve';
  syncApprove(); showFocusNote('');
  const unlocking = r.kind === 'unlock';
  // A choice beyond "once" is signed with the request, so it takes the fingerprint even while a confirmation stands.
  const allow = ui.choosable(r) ? allowOf(r) : 'once', chosen = allow === 'once' ? {} : { allow }, signedText = allow === 'once' ? r.raw : `${r.raw}\nallow:${allow}`;
  // While this computer's confirmation stands, the answer is the digest of the exact text shown, with no fingerprint. Unlocking always asks for it.
  const held = unlocking || allow !== 'once' ? null : standingOf(p);
  let cred, answer;
  try {
    if (held) answer = { type: 'approval', id: r.id, standing: true, grant: held.grant, digest: await digestOf(r.raw) };
    else if (!unlocking) { cred = await assertion(p, signedText); answer = { type: 'approval', id: r.id, ...chosen, ...signed(cred) }; }
    else {
      const got = await shared(p, await unlockChallenge(signedText));
      if (!got.share) { setNoPrf(p); return requestFailed(r, t('uNoPrf'), false); }
      // `shown` only when the card drew the request behind the lock whole, and it was read to its end: without it Vault opens and grants nothing.
      try { answer = { type: 'unlock', id: r.id, ...chosen, ...signed(got.cred), ...await sealBox(r.fields.epk, r.raw, got.share), ...ui.behindLock(r) ? { shown: true } : {} }; } finally { got.share.fill(0); }
    }
  } catch (e) { return requestFailed(r, e && e.name === 'NotAllowedError' ? 'Cancelled' : 'Failed'); }
  if (focused() !== r) { released(r); return; }
  const wait = new Promise((resolve) => waiters.set(r.key, resolve));
  try { await (unlocking ? sendUnlockMsg : sendMsg)(p, answer); }
  catch { waiters.delete(r.key); return requestFailed(r, 'offline'); }
  if (!queue.includes(r)) return;
  focusNote = 'Sending'; showFocusNote('Sending'); syncApprove();
  fast = true; schedulePoll(0);
  const res = await answerWithin(wait, APPROVAL_TIMEOUT_MS);
  if (!queue.includes(r)) return;
  fast = false;
  waiters.delete(r.key);
  if (!res) return requestFailed(r, timeoutNote(p, r));
  // It no longer stands there: the fingerprint is asked for the same request, with nothing to tap again.
  if (held && res.reason === 'proof') { p.standing = null; busy = false; focusNote = ''; return approve(); }
  settle(r, withNews(r, res));
}
// ---------- unlocking ----------
// What Settings says of one computer. A pair of an earlier build has no unlock key; a removed one has nothing to say.
const unlockState = (p) => (p.removed ? '' : !p.unlockKey ? 'repair' : p.noPrf ? 'none' : p.unlock || 'off');
const timeoutNote = (p, r) => (r.kind === 'unlock' ? 'unlockTimeout' : p.unlock === 'on' ? 'lockedTimeout' : 'timeout');
const savePair = (p) => kvChange('pairs', (held) => listOf(held).map((q) => (q.pairId === p.pairId ? pairRecord(p) : q))).catch(() => {});
function redrawUnlock(p) {
  if (view === 'settings' || view === 'paired') render();
  if (sheet && sheet.kind === 'device' && sheet.pairId === p.pairId) renderSheet();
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
  redrawUnlock(p);
}
async function unlockOff(p) {
  if (p.unlockBusy) return;
  p.unlockNote = '';
  try { await sendMsg(p, { type: 'unlock-off' }); setUnlock(p, 'off'); }
  catch (e) { p.unlockNote = e instanceof RelayError && e.status === 0 ? 'uOffline' : 'uFailed'; }
  redrawUnlock(p);
}
// ---------- view all ----------
const batchableAll = () => live().flatMap((p) => batchable(p.pairId).slice(0, BATCH_MAX));
// One passkey assertion per computer over the ticked ones: its challenge is the text of every request in the order sent. The requests listed are the ones
// that can be answered together (not a passkey, which is the site's own choice, nor a run that cannot start). They are shown whole, the list is read to
// its end before Approve, and only what was listed is answered: one that arrives meanwhile stays out.
const batchable = (pairId) => queue.filter((r) => r.pairId === pairId && ui.inBatch(r) && r.expiresAt > Date.now());
const tickedNow = () => reviewed().filter((r) => !reviewing.off.has(r.key));
function openReview() {
  const group = batchableAll();
  if (busy || group.length < 2) return;
  byTap = true;
  reviewing = { keys: group.map((r) => r.key), seq: ++reviewSeq, off: new Set() };
  reviewNote = ''; for (const r of group) listNotes.delete(r.pairId);
  view = 'review';
  render();
}
// A tick changes its own row in place: the list stays where it was read to.
function tick_(row) {
  const key = row.dataset.key;
  if (busy || !reviewing) return;
  if (!reviewing.off.delete(key)) reviewing.off.add(key);
  const on = !reviewing.off.has(key);
  row.classList.toggle('off', !on);
  row.setAttribute('aria-checked', String(on));
  row.querySelector('.ck').outerHTML = ui.tickInner(on);
  if (on && !reduce()) anim(row.querySelector('.ck svg'), [{ opacity: 0, transform: 'scale(0.6)' }, { opacity: 1, transform: 'none' }], { duration: 150, easing: EASE_OUT });
  syncApprove();
}
function batchEnded(note) {
  busy = false; allAct = ''; fast = false;
  if (view === 'review') { reviewNote = note; render(); return; }
  listNotes.set(allPair, note);
  if (view === 'list' || view === 'focus') render();
}
// Each request ends as its own answer says: answered by this phone, answered elsewhere, expired, or not answered (it stays, and the note counts it).
function settleBatch(group, results) {
  const failed = new Map(group.map((r) => [r.pairId, 0]));
  group.forEach((r, i) => {
    waiters.delete(r.key);
    if (!queue.includes(r)) return;
    const m = results[i] ? withNews(r, results[i]) : null;
    if (m && ownAnswer(m)) { removeRequest(r); addHistory(r, ownKind(r, m)); }
    else if (m && m.reason === 'replay') removeRequest(r);
    else if (m && m.reason === 'expired') { removeRequest(r); addHistory(r, 'expired'); }
    else failed.set(r.pairId, failed.get(r.pairId) + 1);
  });
  busy = false; allAct = ''; fast = false;
  livelyUntil = performance.now() + LIVELY_MS;
  let total = 0;
  for (const [pairId, count] of failed) { total += count; if (count) listNotes.set(pairId, t('allFailed', count)); else listNotes.delete(pairId); }
  // Answered: what is left, the unticked ones among it, is on the list. Other computers' requests stay under View all, each with its own answer.
  if (view === 'review') {
    const others = reviewed().filter((r) => !failed.has(r.pairId));
    if (others.length) { reviewing.keys = others.map((r) => r.key); reviewNote = total ? t('allFailed', total) : ''; }
    else { reviewing = null; view = 'list'; }
  }
  render();
}
const waitAll = (group) => group.map((r) => new Promise((resolve) => waiters.set(r.key, resolve)));
const answersOf = (waits) => Promise.all(waits.map((wait) => answerWithin(wait, APPROVAL_TIMEOUT_MS)));
async function approveAll(pairId) {
  const p = reviewing && pairOf(pairId || reviewedPairs()[0]), group = p ? tickedNow().filter((r) => r.pairId === p.pairId) : [];
  if (busy || (pairId ? !groupRead(pairId) : gate) || !group.length || bulkGuarded()) return;
  busy = true; allAct = 'approve'; allPair = p.pairId; reviewNote = ''; render();
  // One alone is answered as on its own card: a list is two requests or more.
  const single = group.length === 1;
  const text = single ? group[0].raw : BATCH_CHALLENGE_PREFIX + group.map((r) => r.raw).join('\n'), held = standingOf(p);
  let proof;
  try { proof = held ? { standing: true, grant: held.grant, digest: await digestOf(text) } : signed(await assertion(p, text)); }
  catch (e) { return batchEnded(e && e.name === 'NotAllowedError' ? 'Cancelled' : 'Failed'); }
  const waits = waitAll(group);
  try { await sendMsg(p, single ? { type: 'approval', id: group[0].id, ...proof } : { type: 'approval-batch', ids: group.map((r) => r.id), ...proof }); }
  catch { for (const r of group) waiters.delete(r.key); return batchEnded('Offline'); }
  fast = true; schedulePoll(0);
  const results = await answersOf(waits);
  if (held && results.some((m) => m && m.reason === 'proof')) { p.standing = null; busy = false; allAct = ''; for (const r of group) waiters.delete(r.key); return approveAll(pairId); }
  settleBatch(group, results);
}
// Reject all turns down every request listed, ticked or not, and asks for no proof: each goes by its own message and ends only when the Vault says so.
async function rejectAll() {
  const group = reviewed(), ids = reviewedPairs();
  if (busy || !group.length || bulkGuarded()) return;
  busy = true; allAct = 'deny'; allPair = ids.length === 1 ? ids[0] : ''; reviewNote = ''; render();
  const waits = waitAll(group);
  try { for (const r of group) await sendMsg(pairOf(r.pairId), { type: 'deny', id: r.id }); }
  catch { for (const r of group) waiters.delete(r.key); return batchEnded('Offline'); }
  fast = true; schedulePoll(0);
  settleBatch(group, await answersOf(waits));
}
// "Already answered" says less than news of the same request heard while this phone answered it (another phone's `ended`, or this phone's own
// earlier answer that came late): that news is what the screen shows. Either way the Vault has the answer; the phone applies nothing.
function withNews(r, res) {
  const d = deferred.get(r.key);
  deferred.delete(r.key);
  return res.reason === 'replay' && !ownAnswer(res) && d && (ownAnswer(d) || d.ended) ? d : res;
}
function requestFailed(r, text, retry = true) {
  if (!queue.includes(r)) return;
  busy = false; if (retry) retryLabel = true;
  if (focused() !== r || view !== 'focus') { released(r); return; }
  focusNote = text;
  showFocusNote(text);
  syncApprove();
  released(r);
}
// A denial is shown as done only once the Vault says so: it may have locked, or another answer may have won.
async function deny() {
  const r = focused(), p = r && pairOf(r.pairId);
  if (busy || !r || !p || view !== 'focus' || guarded()) return;
  if (r.expiresAt <= Date.now()) { tick(); return; }
  busy = true; focusNote = ''; sendAct = 'deny';
  syncApprove(); showFocusNote('');
  const wait = new Promise((resolve) => waiters.set(r.key, resolve));
  try { await (r.kind === 'unlock' ? sendUnlockMsg : sendMsg)(p, { type: 'deny', id: r.id }); }
  catch { waiters.delete(r.key); return requestFailed(r, 'offline', false); }
  if (!queue.includes(r)) return;
  focusNote = 'Sending'; showFocusNote('Sending'); syncApprove();
  fast = true; schedulePoll(0);
  const res = await answerWithin(wait, APPROVAL_TIMEOUT_MS);
  if (!queue.includes(r)) return;
  fast = false;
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
          pairedId = p.pairId; notifyNote = '';
          view = 'paired'; tab = 'requests';
          // The relay gave this batch once: what came with 'paired' (requests already waiting) is taken now, not dropped.
          for (const rest of msgs.slice(at + 1)) await handleMessage(p, rest);
          render();
          // The switches of this screen wait on what the computer says of them.
          schedulePoll(0);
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
  if (reviewedPairs().includes(pairId)) reviewing = null;
  dropRequests(old);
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
  if (view === 'settings' || view === 'paired') render();
}
async function notifyOff() {
  push = { off: true, at: choiceAt(push) };
  await kvSet({ push }).catch(() => {});
  tellAll();
  if (view === 'settings' || view === 'paired') render();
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
// ---------- code entry ----------
const fieldEls = () => [...root.querySelectorAll('.field')];
const codeValue = () => fieldEls().map((f) => f.value).join('');
function spreadCode(text) {
  const c = normalizeCode(text).slice(0, 12);
  const fs = fieldEls();
  fs.forEach((f, i) => { f.value = c.slice(i * 4, i * 4 + 4); });
  const next = fs.find((f) => f.value.length < 4) || fs[2];
  if (next) next.focus();
  codeEdited();
}
// A box changed in a code already sent: what is left of that code in the boxes after it goes. Otherwise the first box of a new code would make a full
// one with the old rest, which would send itself, and the Vault would drop the new code for it.
function dropSent(i) {
  if (sentCode) fieldEls().forEach((f, j) => { if (j > i && f.value === sentCode.slice(j * 4, j * 4 + 4)) f.value = ''; });
}
// The code sends itself once its 12 characters are in. One that failed is sent again only after a character changes (or by Enter).
function codeEdited() {
  const now = codeValue();
  if (now === codeText) return;
  codeText = now;
  if (codeNote === 'invalid' || codeNote === 'offline') setCodeState('');
  if (isCode(normalizeCode(now))) submitCode();
}
const checkingCode = () => view === 'pair' && !!codeRun && codeRun.seq === pairSeq;
async function submitCode() {
  const code = normalizeCode(codeValue());
  if (pairing || !isCode(code)) return;
  setCodeState('checking');
  sentCode = code;
  // The same code still on its way from before this screen was left: that answer is the one waited for, as the Vault takes a code once.
  if (codeRun && codeRun.code === code) { codeRun.seq = pairSeq; return; }
  // Any other one on its way is given up: its answer is not for this code.
  const run = codeRun = { code, seq: pairSeq };
  let got = null, why = 'invalid';
  try { got = await codePair(code, () => codeRun === run); } catch (e) { if (e instanceof RelayError && e.status === 0) why = 'offline'; }
  const mine = codeRun === run && view === 'pair' && run.seq === pairSeq;
  if (codeRun === run) codeRun = null;
  if (!mine) return;
  if (got) {
    link = { ...got, fromCode: true };
    confirmNote = ''; codeNote = '';
    view = 'confirm';
    render();
    return;
  }
  setCodeState(why);
  const first = fieldEls()[0];
  if (why === 'invalid' && first) { first.focus(); first.select(); }
}
// What a redraw of the pair screen puts back: the code, its note and the camera. A field takes the focus by itself only where no keyboard would
// cover the camera.
function restorePair(entering) {
  const fs = fieldEls();
  fs.forEach((f, i) => { f.value = codeText.slice(i * 4, i * 4 + 4); });
  paintCode();
  paintScan();
  if (scanStream) attachScan();
  if (entering && !navigator.maxTouchPoints && !('ontouchstart' in window)) fs[0].focus();
}
// SPAKE2 over the code slot (phone is side B). The first 4 characters are the public slot, the last 8 the password that never leaves the phone.
// Returns { pairId, accessToken, encKey } of the main slot, or null when the Vault did not confirm. The main slot is
// pairId = b64u(first 16 bytes of SHA-256(utf8('vault-remote-v1 main|' + b64u(S)))), keys from deriveKeys(S) as for a QR pairing.
// `wanted()` is false once another code took its place.
async function codePair(code, wanted) {
  const { slot, password } = splitCode(code);
  const id = await slotIdentity(slot);
  const query = '&pairId=' + encodeURIComponent(id.pairId) + '&to=phone';
  const send = (body) => relay('send', { method: 'POST', token: id.accessToken, body: { pairId: id.pairId, to: 'vault', body } });
  const wait = async (type) => {
    const end = Date.now() + PAKE_STEP_MS;
    while (Date.now() < end && wanted()) {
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
let scanStream = null, scanTimer = null, scanRun = 0, camOpening = false, camFailed = false;
function stopScan() {
  scanRun++;
  camOpening = false;
  clearTimeout(scanTimer); scanTimer = null;
  if (scanStream) { for (const track of scanStream.getTracks()) track.stop(); scanStream = null; }
  paintScan();
}
// The camera card changes in place: the video in it while the camera is open, the words to open it otherwise.
function paintScan() {
  const card = $('pair-scan');
  if (!card) return;
  const open = !!scanStream, video = $('scan-video');
  card.setAttribute('aria-label', t(camFailed ? 'scanNoCam' : 'scanQr'));
  card.classList.toggle('live', open);
  card.setAttribute('aria-pressed', String(open));
  video.hidden = !open;
  if (!open) video.srcObject = null;
  card.querySelector('.camin').hidden = open;
  $('scan-hint').hidden = !open;
  $('scan-note').textContent = t(camFailed ? 'scanNoCam' : 'scanQr');
}
function attachScan() {
  const video = $('scan-video');
  video.srcObject = scanStream;
  video.play().catch(() => { /* drawn again meanwhile */ });
}
// The browser's own QR detector where there is one that works (Safari has none), otherwise ours: the centre square of the frame, dark on light and
// inverted by turns, one reading a frame.
async function qrReader() {
  const canvas = document.createElement('canvas'), pen = canvas.getContext('2d', { willReadFrequently: true });
  let inverted = false;
  const ours = (video) => {
    const side = Math.min(video.videoWidth, video.videoHeight), size = Math.min(SCAN_PX, side);
    if (!size) return [];
    canvas.width = canvas.height = size;
    pen.drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, size, size);
    const { data } = pen.getImageData(0, 0, size, size);
    if (inverted) for (let i = 0; i < data.length; i += 4) { data[i] = 255 - data[i]; data[i + 1] = 255 - data[i + 1]; data[i + 2] = 255 - data[i + 2]; }
    inverted = !inverted;
    const text = readQr(data, size, size);
    return text === null ? [] : [text];
  };
  try {
    if ('BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats()).includes('qr_code')) {
      const detector = new BarcodeDetector({ formats: ['qr_code'] });
      return async (video) => { try { return (await detector.detect(video)).map((c) => c.rawValue); } catch { return ours(video); } };
    }
  } catch { /* ours */ }
  return ours;
}
async function startScan() {
  if (scanStream || camOpening) { stopScan(); return; }
  camFailed = false;
  paintScan();
  const run = ++scanRun;
  camOpening = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    if (run !== scanRun || view !== 'pair' || document.hidden) { for (const track of stream.getTracks()) track.stop(); return; }
    camOpening = false;
    scanStream = stream;
    // Taken away by the system or by another app: the card says so instead of keeping a still picture.
    for (const track of stream.getTracks()) track.onended = () => { if (run === scanRun) { camFailed = true; stopScan(); } };
    paintScan();
    attachScan();
    const read = await qrReader();
    // One read at a time, the next one a moment after it.
    const again = () => {
      if (run !== scanRun) return;
      scanTimer = setTimeout(async () => {
        try {
          if (!checkingCode()) for (const text of await read($('scan-video'))) if (run !== scanRun || await tryScanValue(text)) return;
        } catch { /* try again */ }
        again();
      }, SCAN_MS);
    };
    again();
  } catch {
    if (run !== scanRun) return;
    camFailed = true;
    stopScan();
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
async function signIn() {
  if (signingIn) return;
  signingIn = true; signNote = ''; render();
  try {
    location.assign(await auth.start(link ? { pairId: link.pairId, accessToken: link.accessToken, encKey: link.encKey, unlockKey: link.unlockKey } : null));
  } catch { signingIn = false; signNote = 'signinFailed'; render(); }
}
const ACT = {
  signin() {
    if (signingIn) return;
    // What Safari stores is not shared with the installed app, so on iPhone and iPad installing comes before signing in; asked once.
    if (installPlatform() === 'ios' && !standalone() && !flag(INSTALL_KEY)) { setFlag(INSTALL_KEY); openSheet('install', '', true); return; }
    signIn();
  },
  'install-skip'() { closeSheet(); signIn(); },
  async signout() {
    clearTimeout(pollTimer);
    await auth.signOut();
    session = null; tab = 'requests'; signNote = ''; link = null;
    route();
  },
  'pair-scan'() { startScan(); },
  'pair-back'() { link = null; view = 'pair'; render(); },
  // Back from the first screen of pairing: Settings, which also holds the account when no computer is paired yet.
  'pair-home'() { tab = 'settings'; route(); },
  confirm() { doConfirm(); },
  'paired-done'() { route(); },
  open(el) { if (busy) return; byTap = true; focusKey = keyOf(el.dataset.pair, el.dataset.id); focusNote = ''; retryLabel = false; view = 'focus'; render(); },
  back() { if (busy) return; stayed.add(focusKey); byTap = true; view = 'list'; render(); },
  approve() { approve(); },
  deny() { deny(); },
  'sheet-close'() { closeSheet(); },
  'sheet-bg'() { closeSheet(); },
  'result-done'() { closeResult(); },
  tab(el) { if (busy) return; tab = el.dataset.tab; notifyNote = ''; sheet = null; renderSheet(); route(); },
  filter(el) { histFilter = el.dataset.f; render(); },
  device(el) { openSheet('device', el.dataset.pair); },
  unpair(el) { openSheet('unpair', el.dataset.pair); },
  'unlock-on'(el) { const p = pairOf(el.dataset.pair); if (p) unlockOn(p); },
  'unlock-off'(el) { const p = pairOf(el.dataset.pair); if (p) unlockOff(p); },
  'unpair-confirm'() { const pairId = sheet && sheet.pairId; closeSheet(); unpair(pairId); },
  'settings-pair'() { view = 'pair'; render(); },
  install() { openSheet('install'); },
  async 'install-go'() {
    const p = deferredPrompt; deferredPrompt = null;
    if (sheet) closeSheet();
    if (p) { try { await p.prompt(); } catch { /* ignore */ } }
    if (view === 'settings' || view === 'paired') render();
  },
  'notify-on'() { notifyOn(); },
  'notify-off'() { notifyOff(); },
  'view-all'() { openReview(); },
  // From the first that waits, the ones gone back from included: each answer then opens the next.
  'resolve-all'() { if (busy || !queue.length) return; stayed.clear(); byTap = true; focusKey = queue[0].key; focusNote = ''; retryLabel = false; view = 'focus'; render(); },
  tick(el) { tick_(el); },
  'review-approve'(el) { approveAll(el.dataset.pair); },
  'review-back'() { if (busy) return; byTap = true; reviewing = null; view = focused() ? 'focus' : 'list'; render(); },
  'reject-all'() { rejectAll(); },
  'allow-open'() { const r = focused(); if (r && !busy && !guarded()) openSheet('allow', r.key); },
  'allow-pick'(t) { choose(t.dataset.value); },
  'allow-custom'() { if (sheet && sheet.kind === 'allow') { sheet.custom = true; renderSheet(); } },
  'allow-custom-done'() {
    const hours = $('allow-hours'), minutes = $('allow-minutes');
    if (!hours || !minutes) return;
    const total = ui.customMinutes(hours.value, minutes.value);
    minutes.setCustomValidity(total === null ? t('allowRange') : '');
    if (total === null) { minutes.reportValidity(); return; }
    choose(`all:${total}`);
  },
  'allow-stop'(t) { stopAll(pairOf(t.dataset.pair)); },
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
  const i = +f.dataset.i;
  if (codeValue() !== codeText) dropSent(i - 1);
  if (f.value.length === 4 && i < 3) fieldEls()[i].focus();
  codeEdited();
});
root.addEventListener('paste', (e) => {
  if (!e.target.classList.contains('field') || e.target.readOnly) return;
  const text = (e.clipboardData && e.clipboardData.getData('text')) || '';
  if (normalizeCode(text).length > 4) { e.preventDefault(); spreadCode(text); }
});
root.addEventListener('keydown', (e) => {
  const f = e.target;
  if (!f.classList || !f.classList.contains('field') || f.readOnly) return;
  const i = +f.dataset.i;
  if (e.key === 'Backspace' && !f.value && i > 1) { e.preventDefault(); const p = fieldEls()[i - 2]; p.focus(); p.value = p.value.slice(0, -1); dropSent(i - 2); codeEdited(); }
  // A code the Vault refused is not sent again: it takes each code once.
  else if (e.key === 'Enter' && codeNote !== 'invalid') submitCode();
});
root.addEventListener('scroll', (e) => {
  const c = e.target.classList;
  if (!c) return;
  if (c.contains('chips')) markChips();
  else if (c.contains('fx')) recheckRead();
  else if (c.contains('scroll')) markFades();
}, true);
window.addEventListener('resize', () => { markChips(); markFades(); if (view === 'focus' || view === 'review') recheckRead(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheet) closeSheet(); });
// The row that installs comes and goes with what the browser offers.
const installChanged = () => { if (view === 'settings' || view === 'paired') render(); };
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; if (sheet && sheet.kind === 'install') renderSheet(); installChanged(); });
window.addEventListener('appinstalled', () => { deferredPrompt = null; if (sheet && sheet.kind === 'install') closeSheet(); installChanged(); });

document.addEventListener('touchstart', () => {}, { passive: true }); // lets :active pressed states fire on iOS

// ---------- boot ----------
async function boot() {
  const supported = window.isSecureContext && window.crypto && crypto.subtle && window.PublicKeyCredential && window.indexedDB;
  if (!supported) { view = 'unsupported'; render(); return; }

  const mq = matchMedia('(max-width: 389px)');
  const mqNarrow = matchMedia('(max-width: 359px)');
  const applySmall = () => {
    const { wide, low } = layout(), c = document.body.classList;
    c.toggle('small', mq.matches); c.toggle('narrow', mqNarrow.matches); c.toggle('wide', wide); c.toggle('low', low);
  };
  applySmall();
  // A turn or a change of size redraws the screen; the chosen request, the scroll and the code typed stay.
  // Nothing moves on a turn, and a tap on its way as the screen changes under it is not an answer.
  const redraw = () => { applySmall(); quiet = true; holdAnswers(); render(); if (sheet) renderSheet(); };
  mq.addEventListener('change', redraw);
  mqNarrow.addEventListener('change', redraw);
  const relayout = () => { const { wide, low } = layout(), c = document.body.classList; if (wide !== c.contains('wide') || low !== c.contains('low')) redraw(); };
  window.addEventListener('resize', relayout);
  window.addEventListener('orientationchange', relayout);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { clearTimeout(pollTimer); stopScan(); holdResult(); runResult(); }
    // What is on the screen may have changed out of sight: a tap on its way as the page comes back is not an answer to it.
    else { holdAnswers(); closeSlots(); runResult(); if (session) takeStored().then(() => { autoOpen(); schedulePoll(0); checkAccount(); syncPush(); }); }
  });
  window.addEventListener('online', closeSlots);
  window.addEventListener('hashchange', async () => {
    const raw = takeLink();
    let ok = false;
    try { ok = await adoptLink(raw); } catch { codeNote = 'invalid'; }
    if (ok && (view !== 'paired' && view !== 'result' && !busy)) route();
  });
  // A tap on a notification opens the list, or the one request that waits.
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => {
    if (!e.data || e.data.type !== 'open-list' || !session || busy) return;
    const covered = !!sheet;
    tab = 'requests'; reviewing = null; resultState = null; route();
    if (!covered) autoOpen();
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
  autoOpen();
  setInterval(tick, 250);

  if ('serviceWorker' in navigator) {
    try { await navigator.serviceWorker.register('/sw.js', { type: 'module' }); } catch { /* no offline copy and no notifications */ }
  }
  closeSlots();
  checkAccount();
  syncPush();
}
boot();
