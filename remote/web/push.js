// Notifications: the phone makes the key pair (VAPID) and subscribes; each paired computer gets the subscription, sealed, and sends the pushes itself.
// Used by the app and by the service worker (when the browser replaces the subscription).
import { b64u, unb64u } from './protocol/b64u.js';
import { sendMsg } from './core.js';

async function subscribeWith(reg, publicKey) {
  const options = { userVisibleOnly: true, applicationServerKey: unb64u(publicKey) };
  try { return await reg.pushManager.subscribe(options); }
  catch (e) {
    // A subscription made with another key is in the way: it goes, and the new one is made.
    const old = await reg.pushManager.getSubscription();
    if (!old) throw e;
    await old.unsubscribe();
    return reg.pushManager.subscribe(options);
  }
}
const fields = (sub) => { const j = sub.toJSON(); return { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth }; };

/** When this choice was made, later than the one before it even if the clock went back: a computer ignores an older choice that is delivered again. */
export const choiceAt = (before) => Math.max(Date.now(), ((before && before.at) || 0) + 1);
/** A new subscription with its own key pair: what is kept as 'push'. */
export async function newPush(reg, before = null) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicKey = b64u(await crypto.subtle.exportKey('raw', pair.publicKey));
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { ...fields(await subscribeWith(reg, publicKey)), publicKey, key: { kty, crv, x, y, d }, at: choiceAt(before) };
}
/** The same record, or one with the browser's current subscription when it changed or went. */
export async function renewPush(reg, record) {
  const sub = (await reg.pushManager.getSubscription()) || (await subscribeWith(reg, record.publicKey));
  const now = fields(sub);
  return now.endpoint === record.endpoint && now.p256dh === record.p256dh && now.auth === record.auth ? record : { ...record, ...now, at: choiceAt(record) };
}
export const pushMessage = (record) => (record && record.endpoint
  ? { type: 'push', endpoint: record.endpoint, p256dh: record.p256dh, auth: record.auth, key: record.key, at: record.at || 1 }
  : { type: 'push-off', at: (record && record.at) || 1 });
/** Tells one computer; a failure is left for the next time the app hears from it. */
export const tellPush = (pair, record) => sendMsg(pair, pushMessage(record)).then(() => true, () => false);
