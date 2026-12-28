// The list of paired computers, and the move from the single pairing that earlier builds kept. No DOM.
export const PAIR_KEYS = ['pairId', 'credentialId', 'accessToken', 'encKey', 'name', 'pairedAt'];
const complete = (p) => !!p && typeof p.pairId === 'string' && typeof p.credentialId === 'string' && typeof p.accessToken === 'string' && !!p.encKey;
/**
 * `unlockKey` came with the pairing (a pair of an earlier build has none), `unlock` is what the computer last said of this phone ('on' or 'ready'), and `noPrf`
 * that this phone's passkey gives no key to unlock with.
 */
export const pairRecord = ({ pairId, credentialId, accessToken, encKey, name, pairedAt, unlockKey, unlock, noPrf }) => ({
  pairId, credentialId, accessToken, encKey, name: typeof name === 'string' && name ? name : 'Vault', pairedAt: Number.isFinite(pairedAt) ? pairedAt : 0,
  ...unlockKey ? { unlockKey } : {}, ...unlock === 'on' || unlock === 'ready' ? { unlock } : {}, ...noPrf ? { noPrf: true } : {},
});
/**
 * `held` is what storage has: { pairs, pending, history } and the old single-pairing keys. Returns { pairs, pending, history, write, remove }: the lists
 * as the app reads them, and, when an old pairing is there, what to write and delete once. Pending requests become { pairId, raw }.
 */
export function readStore(held) {
  const pending = Array.isArray(held.pending) ? held.pending : [], history = Array.isArray(held.history) ? held.history : [];
  if (Array.isArray(held.pairs)) {
    const pairs = held.pairs.filter(complete).map(pairRecord);
    return { pairs, pending: pending.filter((p) => p && typeof p.raw === 'string'), history, write: null, remove: [] };
  }
  if (!complete(held)) return { pairs: [], pending: [], history, write: null, remove: [] };
  const pair = pairRecord(held), { pairId } = pair;
  const moved = { pairs: [pair], pending: pending.filter((raw) => typeof raw === 'string').map((raw) => ({ pairId, raw })), history: history.map((h) => (h ? { ...h, pairId } : h)) };
  return { ...moved, write: moved, remove: PAIR_KEYS };
}
