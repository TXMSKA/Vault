// Vault phone app: crypto, relay and storage. WebCrypto only, no dependencies, no DOM.
import { b64u, unb64u, sha256, utf8 } from './protocol/b64u.js';
import { deriveKeys, seal, unseal, sealUnlock, unsealUnlock } from './protocol/envelope.js';
import { unlockKeyBytes, importUnlockKey } from './protocol/unlock.js';
import { normalizeCode, isCode } from './protocol/code.js';
export { b64u, unb64u, sha256, utf8, deriveKeys, seal, unseal, normalizeCode, isCode };

/** An answer or a withdrawn request leaves no timeout behind. */
export async function answerWithin(wait, ms) {
  let timer;
  try { return await Promise.race([wait, new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); })]); }
  finally { clearTimeout(timer); }
}

/** What a pairing keeps from its secret: the relay token and the envelope keys, the unlock one included; none of them can be read back. */
export async function pairKeys(S) {
  const bytes = await unlockKeyBytes(S);
  try { return { ...await deriveKeys(S), unlockKey: await importUnlockKey(bytes) }; } finally { bytes.fill(0); }
}

// ---------- pairing link ----------
// The secret travels only in the URL fragment, which never reaches a server.
export function parseLinkFragment(h) {
  const m = /^#p=([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(h || '');
  if (!m) return null;
  let S;
  try { S = unb64u(m[2]); } catch { return null; }
  if (S.length !== 32) return null;
  return { pairId: m[1], S };
}

// ---------- storage ----------
function openDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('vault-app', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function kvTx(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', mode);
    const store = tx.objectStore('kv');
    const out = fn(store);
    tx.oncomplete = () => { db.close(); resolve(out && 'result' in out ? out.result : undefined); };
    tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
  });
}
export const kvGet = (k) => kvTx('readonly', (s) => s.get(k));
export const kvSet = (obj) => kvTx('readwrite', (s) => { for (const [k, v] of Object.entries(obj)) s.put(v, k); });
export const kvDel = (keys) => kvTx('readwrite', (s) => { for (const k of keys) s.delete(k); });
/** Changes one stored value from what is stored at that moment, in one transaction, so two open copies of the app never write over each other. Resolves to the new value. */
export async function kvChange(k, change) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite'), store = tx.objectStore('kv'), held = store.get(k);
    let next;
    held.onsuccess = () => { next = change(held.result); store.put(next, k); };
    tx.oncomplete = () => { db.close(); resolve(next); };
    tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
  });
}
/** Writes and deletes in one transaction, so a move is whole or not at all. */
export const kvMove = (obj, keys) => kvTx('readwrite', (s) => { for (const [k, v] of Object.entries(obj)) s.put(v, k); for (const k of keys) s.delete(k); });

// ---------- relay ----------
export class RelayError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}
const relayUrl = () => location.origin + '/api/relay.php';
export async function relay(op, { method = 'GET', query = '', token, body } = {}) {
  const headers = {};
  if (token) headers['X-Relay-Token'] = token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(relayUrl() + '?op=' + op + query, {
      method, headers, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15000),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new RelayError('network', 0);
  }
  let data = null;
  try { data = await res.json(); } catch { /* not json */ }
  if (!res.ok) throw new RelayError((data && data.error && data.error.code) || 'http', res.status);
  return data;
}
export async function sendMsg(ctx, msg, seals = seal) {
  const body = await seals(ctx, 'vault', msg);
  await relay('send', { method: 'POST', token: ctx.accessToken, body: { pairId: ctx.pairId, to: 'vault', body } });
}
/** An answer to an unlock request, which a locked Vault can read. */
export const sendUnlockMsg = (ctx, msg) => sendMsg(ctx, msg, sealUnlock);
const kindOf = (msg) => { try { return JSON.parse(msg.req).kind; } catch { return undefined; } };
export async function recvMsgs(ctx) {
  const data = await relay('recv', {
    token: ctx.accessToken,
    query: '&pairId=' + encodeURIComponent(ctx.pairId) + '&to=phone',
  });
  const out = [];
  for (const m of (data && data.messages) || []) {
    // Each key has its own reach: an unlock request comes only under the unlock key, and that key brings nothing else but the end of one.
    try {
      const msg = await unseal(ctx, 'phone', m.body);
      if (msg && msg.type === 'request' && kindOf(msg) === 'unlock') continue;
      out.push(msg);
      continue;
    } catch { /* the unlock key */ }
    if (!ctx.unlockKey) continue;
    try {
      const msg = await unsealUnlock(ctx, 'phone', m.body);
      if (msg && (msg.type === 'result' || msg.type === 'request' && kindOf(msg) === 'unlock')) out.push(msg);
    } catch { /* undecryptable: dropped */ }
  }
  return out;
}

// ---------- requests ----------
export const KIND_IDS = ['run', 'ssh', 'key', 'perm', 'unlock', 'mk', 'sign', 'passkey', 'app'];
const str = (v, max) => (typeof v === 'string' && v.length <= max ? v : null);

// Parses the exact request string the Vault sent. The phone keeps `raw` and never re-serializes it.
export function parseRequest(raw, fallbackComputer) {
  if (typeof raw !== 'string' || raw.length > 16000) return null;
  let r;
  try { r = JSON.parse(raw); } catch { return null; }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const id = str(r.id, 64);
  const action = str(r.action, 120);
  const detail = str(r.detail, 200);
  if (!id || !action || detail === null || !Number.isFinite(r.expiresAt) || !Number.isFinite(r.createdAt)) return null;
  const kind = KIND_IDS.includes(r.kind) ? r.kind : 'generic';
  const f = {};
  if (r.fields && typeof r.fields === 'object' && !Array.isArray(r.fields)) {
    // Every field is kept whole, never cut: the passkey signs the whole request.
    for (const k of ['agent', 'project', 'folder', 'target', 'app', 'key', 'caller', 'label', 'sha256', 'computer', 'site', 'account', 'passkey', 'reason', 'waits', 'action', 'what', 'epk', 'about', 'whole', 'apart', 'once', 'reads']) {
      const v = str(r.fields[k], 16000);
      if (v !== null) f[k] = v;
    }
    if (r.fields.commands !== undefined) {
      // A command that could not be shown would still be signed: such a request is not taken at all.
      if (!Array.isArray(r.fields.commands) || !r.fields.commands.every((c) => typeof c === 'string')) return null;
      f.commands = r.fields.commands.slice();
    }
  }
  // An unlock answer is sealed for the key in the request: one without it cannot be answered.
  if (kind === 'unlock' && !f.epk) return null;
  return {
    id, kind, title: action, sub: detail, fields: f, mono: kind === 'ssh',
    // The name kept at pairing: a request cannot present itself as another computer's.
    comp: fallbackComputer || f.computer || 'Vault',
    nonce: str(r.nonce, 64) || '',
    createdAt: r.createdAt, expiresAt: r.expiresAt, raw,
  };
}
