// Quantum 048 fixture, adjusted to the server's December 13 wire behavior.
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const DAY = 86_400_000;
const MIB = 1024 * 1024;
const MAX_OBJECTS = 16;
const MAX_DISK_BYTES = 8 * MIB;
const MAX_META = 256 * 1024;
const MAX_OBJECT_BYTES = 64 * MIB;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const NUMBER = /^(0|[1-9][0-9]{0,14})$/;
const SITE = 'https://cosmic.example';
const ALGORITHMS = {
  password: 'QNT_PASSWORD_PBKDF2_SHA256_AES256GCM_V1',
  phrase: 'QNT_PBKDF2_SHA256_AES256GCM_V1',
};
const MESSAGES = {
  dataset_erased: 'Cloud copy erased',
  app_upgrade_required: 'App update required',
  account_key_changed: 'Account key changed',
};

class ReplyError extends Error {
  constructor(status, code, fields = {}, headers = {}) {
    super(code);
    Object.assign(this, { status, code, fields, headers });
  }
}

function fail(status, code, fields, headers) {
  throw new ReplyError(status, code, fields, headers);
}

function emptyBody(body) {
  return body == null || body === '' || (body instanceof Uint8Array && body.length === 0);
}

function envelope(value, recipient) {
  if (!value || Object.keys(value).sort().join(',') !== 'algorithm,wrapped' ||
      typeof value.algorithm !== 'string' || typeof value.wrapped !== 'string') return false;
  if (recipient === 'password' && value.algorithm !== ALGORITHMS.password) return false;
  if (recipient === 'phrase' && value.algorithm !== ALGORITHMS.phrase) return false;
  const decoded = Buffer.from(value.wrapped, 'base64');
  if (decoded.toString('base64') !== value.wrapped || decoded[0] !== 1 || decoded.length > 4096) return false;
  if (recipient === 'password') return decoded.length === 81 && decoded.readUInt32BE(1) === 600_000;
  return recipient !== 'public' || decoded.length >= 33;
}

function objectRule(appId, path) {
  const writer = 'writers/([A-Za-z0-9_-]{1,64})/[A-Za-z0-9_-]{1,64}';
  const part = 'parts/[A-Za-z0-9_-]{1,64}/(?:0|[1-9][0-9]{0,2}|[1-3][0-9]{3}|40[0-8][0-9]|409[0-5])';
  const file = 'files/[A-Za-z0-9_-]{1,64}';
  const objectId = '[A-Za-z0-9_-]{1,64}';
  const descriptorExt = { vault: 'vsync', lyra: 'lsync', horizon: 'hzs' }[appId];
  if (descriptorExt && path === 'dataset.' + descriptorExt) return { max: 8 * MIB, deletion: 'none' };
  const partMatch = new RegExp('^' + writer + '/(' + part + '|' + file + ')\\.enc$').exec(path);
  if (partMatch) return { writer: partMatch[1], max: partMatch[2].startsWith('parts/') ? MAX_OBJECT_BYTES : MIB };
  const ext = { vault: 'vsync', horizon: 'hzs' }[appId] ?? 'enc';
  const item = new RegExp('^' + writer + '/(blobs|batches|checkpoints|envelopes)/(.+)\\.' + ext + '$').exec(path);
  if (item && (item[2] !== 'envelopes' || ['vault', 'lyra'].includes(appId))) {
    const seq = '[0-9]{1,20}';
    let pattern = seq + '-' + objectId;
    if (item[2] === 'blobs') pattern = objectId;
    if (appId === 'vault' && item[2] === 'checkpoints') pattern += '-' + seq + '-' + seq;
    if (new RegExp('^' + pattern + '$').test(item[3])) {
      return { writer: item[1], max: item[2] === 'blobs' ? (appId === 'vault' ? 64 * 1024 : MAX_OBJECT_BYTES) : 8 * MIB };
    }
  }
  if (appId === 'nebula' && new RegExp('^(blobs|checkpoints)/' + objectId + '\\.enc$').test(path)) {
    return { max: path.startsWith('blobs/') ? MAX_OBJECT_BYTES : 8 * MIB };
  }
  return null;
}

export function createFake({ clock = 0, placement = 'disk', recentProof = true, sliceClock, site = SITE } = {}) {
  const accounts = new Map();
  const credentials = new Map();
  const intents = new Map();
  const cursors = new Map();
  const events = [];
  const layouts = new Set(['vault', 'nebula', 'horizon', 'lyra', 'nova', 'blueprint', 'hivem1nd']);
  const journal = [];
  const metrics = { objects: 0, bytes: 0, metadata: 0, payloadReads: 0 };
  let now = clock;
  let sequence = 0;
  let floor = 0;
  let request = 0;
  let fault;
  let uploadHook;

  function account(id) {
    if (!accounts.has(id)) {
      accounts.set(id, { id, apps: new Map(), epoch: 0, keyState: 'ready', resets: new Map(),
        usage: 0, keys: [], approvals: [], spaces: [], pending: false, deleted: false, quota: Infinity });
    }
    return accounts.get(id);
  }

  function app(owner, appId) {
    if (!owner.apps.has(appId)) owner.apps.set(appId, { owner, appId, revision: 0, copies: new Map() });
    return owner.apps.get(appId);
  }

  function emit(scope, kind, copy, extra = {}) {
    events.push({ scope, at: now, value: { seq: ++sequence, type: kind, ownerType: 'account',
      ownerId: scope.owner.id, appId: scope.appId, datasetId: copy.id, ...extra } });
  }

  function addCopy(scope, id, copyId = randomUUID()) {
    const copy = { id, copyId, state: 'active', objects: new Map(), createdAt: now, next: 0,
      eraseRevision: null, epoch: scope.owner.epoch };
    scope.copies.set(id, copy);
    emit(scope, 'dataset_created', copy);
    return copy;
  }

  function addObject(scope, copy, { path, size, sha256 = '0'.repeat(64), payload = null }) {
    const row = { path, size, sha256, payload, createdAt: now, seq: ++copy.next, remaining: size, gone: false };
    copy.objects.set(path, row);
    scope.owner.usage += size;
    emit(scope, 'object_added', copy, { path, size, sha256 });
    return row;
  }

  function trip(stage) {
    if (fault?.stage !== stage) return;
    const { status, code } = fault;
    fault = undefined;
    fail(status, code, {}, status === 503 ? { 'Retry-After': '1' } : {});
  }

  function status(scope, id) {
    const copy = scope.copies.get(id);
    return { id, copyId: copy?.copyId ?? null, state: copy?.state ?? 'empty', eraseRevision: String(scope.revision) };
  }

  function begin(scope, copy) {
    copy.state = 'erasing';
    copy.eraseRevision = ++scope.revision;
    journal.push({ kind: 'erase', owner: scope.owner.id, app: scope.appId, copyId: copy.copyId });
    emit(scope, 'dataset_deleted', copy);
  }

  function drain(scope, copy, budget) {
    if (copy.state !== 'erasing') return;
    const start = budget.start;
    for (const [path, row] of copy.objects) {
      if (metrics.objects >= MAX_OBJECTS || (sliceClock?.() ?? 0) - start >= 2000 ||
          metrics.metadata + Buffer.byteLength(path) + 256 > MAX_META) break;
      metrics.metadata += Buffer.byteLength(path) + 256;
      if (!row.gone) {
        if (placement === 'disk') {
          const removed = Math.min(row.remaining, MAX_DISK_BYTES - metrics.bytes);
          row.remaining -= removed;
          metrics.bytes += removed;
          if (row.remaining > 0) break;
        }
        row.gone = true;
        row.payload = null;
        trip('afterBytes');
      }
      copy.objects.delete(path);
      scope.owner.usage -= row.size;
      metrics.objects++;
      trip('afterRow');
    }
    if (copy.objects.size === 0 && budget.bookkeeping < 16 && (sliceClock?.() ?? 0) - start < 2000) {
      budget.bookkeeping++;
      copy.state = 'erased';
      trip('afterComplete');
    }
  }

  function clearMetrics() {
    Object.assign(metrics, { objects: 0, bytes: 0, metadata: 0, payloadReads: 0 });
    return { bookkeeping: 0, start: sliceClock?.() ?? 0 };
  }

  const success = (body, statusCode = 200, headers = {}) => ({ status: statusCode, headers, body });

  function authenticate(headers, kind, mutation) {
    const bearer = headers.get('Authorization')?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1];
    const cookie = headers.get('Cookie')?.match(/^session=([A-Za-z0-9_-]+)$/)?.[1];
    const type = kind === 'either' ? (bearer ? 'app' : 'site') : kind;
    const cred = credentials.get(type === 'app' ? bearer : cookie);
    if (!cred || cred.kind !== type || cred.owner.deleted || cred.expiresAt <= now ||
        (type === 'app' && (cred.owner.pending || cred.revoked))) {
      fail(401, 'unauthorized', {}, cred?.revoked && cred.expiresAt > now && !cred.owner.pending &&
        !cred.owner.deleted ? { reason: 'device_revoked' } : {});
    }
    const origin = headers.get('Origin');
    if ((type === 'site' && mutation && origin !== site) || (type === 'app' && origin && origin !== site)) {
      fail(403, 'origin_forbidden');
    }
    if (type === 'site' && cred.factorPending) fail(403, 'second_factor_required');
    if (type === 'site' && mutation && headers.get('X-Quantum-Csrf') !== cred.csrf) fail(403, 'csrf_forbidden');
    if (type === 'site' && cred.owner.pending) fail(403, 'account_deletion_pending');
    if (cred.policy === false) fail(403, 'acceptance_required');
    return cred;
  }

  function requireProof(cred) {
    if (now - cred.recentAt >= 600_000) fail(403, 'reauthentication_required');
    if (cred.freshFactor === false) fail(403, 'factor_required');
  }

  function epochGuard(owner, headers, site = false) {
    const raw = headers.get('X-Cosmic-Key-Epoch');
    if (raw !== null && !NUMBER.test(raw)) fail(400, 'invalid_request');
    const fields = { keyEpoch: String(owner.epoch), state: owner.keyState };
    if (raw === null && owner.epoch > 0 && !site) fail(409, 'app_upgrade_required', fields);
    if (raw !== null && Number(raw) < owner.epoch) fail(410, 'account_key_changed', { ...fields, bootstrap: true });
    if (raw !== null && Number(raw) > owner.epoch) fail(412, 'copy_mismatch');
    if (owner.keyState === 'resetting') fail(409, 'account_key_resetting', fields);
  }

  function copyGuard(scope, headers, id) {
    const value = headers.get('X-Cosmic-Erase-Revision');
    const fields = { eraseRevision: String(scope.revision) };
    if (value === null && scope.revision > 0) fail(409, 'app_upgrade_required', fields);
    if (value !== null && !NUMBER.test(value)) fail(400, 'invalid_request');
    if (value !== null && Number(value) > scope.revision) fail(412, 'copy_mismatch');
    const state = scope.copies.get(id)?.state;
    if (state === 'erasing' || state === 'erased') fail(410, 'dataset_erased', { ...fields, bootstrap: true, id, state });
    if (value !== null && Number(value) < scope.revision) fail(410, 'dataset_erased', { ...fields, bootstrap: true });
  }

  function validator(headers, allowed) {
    const value = headers.get('If-Match');
    if (value === null) fail(428, 'copy_precondition_required');
    if (value[0] !== '"' || value.at(-1) !== '"' || !allowed.test(value.slice(1, -1))) fail(400, 'invalid_request');
    return value.slice(1, -1);
  }

  function expireFeed() {
    while (events[0] && events[0].at < now - 30 * DAY) floor = events.shift().value.seq;
  }

  function aggregate(scope, url) {
    const raw = url.searchParams.get('after');
    const cursor = raw === null ? null : cursors.get(raw);
    if (raw !== null && (!cursor || cursor.scope !== scope || cursor.seq < floor)) {
      fail(410, 'cursor_expired', { bootstrap: true });
    }
    const limit = pageSize(url);
    const changes = events.filter((event) => event.scope === scope && event.value.seq > (cursor?.seq ?? 0))
      .filter(({ value }) => scope.copies.get(value.datasetId)?.state === 'active' || value.type === 'dataset_deleted')
      .slice(0, limit).map((event) => event.value);
    const next = 'c1_' + randomUUID().replaceAll('-', '') + randomUUID().slice(0, 12).replaceAll('-', '');
    cursors.set(next, { scope, seq: changes.length === limit ? changes.at(-1).seq : sequence });
    return success({ changes, cursor: next });
  }

  function pageSize(url) {
    const raw = url.searchParams.get('limit') ?? '100';
    if (!/^[1-9][0-9]{0,3}$/.test(raw) || Number(raw) > 1000) fail(400, 'invalid_request');
    return Number(raw);
  }

  function removeCopy(scope, id, method, headers, cred) {
    if (!layouts.has(cred.appId) || cred.relayOnly || cred.agent || (cred.appId === 'hivem1nd' && !cred.enrolled)) {
      fail(403, 'app_forbidden');
    }
    const expected = validator(headers, /^(?:none|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/);
    const copy = scope.copies.get(id);
    if (!copy && method === 'DELETE' && expected === 'none') return success(status(scope, id));
    if (!copy) fail(404, 'not_found');
    if (expected !== copy.copyId) fail(412, 'copy_mismatch');
    if (method === 'POST') {
      if (copy.state !== 'active') fail(412, 'copy_mismatch');
      const intentId = randomBytes(32).toString('base64url');
      const expiresAt = now + 600_000;
      intents.set(intentId, { scope, id, copyId: expected, chain: cred.chain, device: cred.device, expiresAt, approved: false });
      return success({ intentId, expiresAt, approveUrl: `${site}/account/copy-erase/${intentId}` }, 201);
    }
    const budget = clearMetrics();
    if (copy.state === 'active') {
      const proof = intents.get(headers.get('X-Cosmic-Erase-Intent'));
      if (!proof?.approved || proof.scope !== scope || proof.id !== id || proof.copyId !== expected ||
          proof.chain !== cred.chain || proof.device !== cred.device || proof.expiresAt <= now) {
        fail(403, 'erase_confirmation_required');
      }
      trip('beforeFence');
      begin(scope, copy);
      trip('afterFence');
    }
    drain(scope, copy, budget);
    const state = { ...status(scope, id), eraseRevision: String(copy.eraseRevision) };
    return copy.state === 'erasing' ? success(state, 202, { 'Retry-After': '1' }) : success(state);
  }

  function reset(owner, headers, body, cred) {
    const expected = validator(headers, NUMBER);
    if (!headers.get('Content-Type')?.startsWith('application/json')) fail(415, 'unsupported_media_type');
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch { fail(400, 'invalid_request'); }
    }
    if (!body || !UUID.test(body.resetId ?? '') || !/^\d{6}$/.test(body.code ?? '') ||
        Object.keys(body).some((key) => !['resetId', 'code', 'password', 'public', 'phrase'].includes(key)) ||
        !envelope(body.password, 'password') || !envelope(body.public, 'public') ||
        (body.phrase !== undefined && !envelope(body.phrase, 'phrase'))) fail(400, 'invalid_request');
    const canonical = JSON.stringify(body, ['resetId', 'code', 'password', 'public', 'phrase', 'algorithm', 'wrapped']);
    const digest = createHash('sha256').update(canonical).digest('hex');
    let receipt = owner.resets.get(body.resetId);
    if (receipt) {
      if (receipt.expected !== expected || receipt.digest !== digest) fail(412, 'copy_mismatch');
    } else {
      if (expected !== String(owner.epoch)) fail(412, 'copy_mismatch');
      if (owner.keyState === 'resetting') fail(409, 'account_key_resetting');
      requireProof(cred);
      if (cred.codeUntil <= now || cred.codeUntil === undefined || body.code !== '123456') fail(400, 'invalid_code');
      trip('beforeFence');
      cred.codeUntil = 0;
      receipt = { resetId: body.resetId, expected, digest, keyEpoch: String(++owner.epoch), state: 'resetting' };
      owner.resets.set(body.resetId, receipt);
      journal.push({ kind: 'reset', owner: owner.id, epoch: owner.epoch });
      owner.keyState = 'resetting';
      owner.keys = ['password', 'public', 'phrase'].filter((recipient) => body[recipient])
        .map((recipient) => ({ recipient, ...body[recipient], createdAt: now }));
      owner.approvals.length = 0;
      for (const space of owner.spaces) Object.assign(space, { memberEnvelopes: [], keyPending: true });
      for (const scope of owner.apps.values()) {
        for (const copy of scope.copies.values()) if (copy.state === 'active') begin(scope, copy);
      }
      trip('afterFence');
    }
    if (receipt.state !== 'ready') {
      const budget = clearMetrics();
      let pending = false;
      for (const scope of owner.apps.values()) {
        for (const copy of scope.copies.values()) {
          if (copy.state === 'erasing' && budget.bookkeeping < 16) drain(scope, copy, budget);
          pending ||= copy.state === 'erasing';
        }
      }
      if (!pending) owner.keyState = receipt.state = 'ready';
    }
    const result = { resetId: receipt.resetId, keyEpoch: receipt.keyEpoch, state: receipt.state };
    return receipt.state === 'resetting' ? success(result, 202, { 'Retry-After': '1' }) : success(result);
  }

  async function dispatch(method, url, headers, body) {
    const path = url.pathname;
    const mutation = !['GET', 'HEAD'].includes(method);
    let match = /^\/v1\/account\/copy-erase\/([^/]+)$/.exec(path);
    if (match && ['GET', 'POST'].includes(method)) {
      const cred = authenticate(headers, 'site', mutation);
      if (url.search || !emptyBody(body)) fail(400, 'invalid_request');
      const intent = intents.get(match[1]);
      if (!intent || intent.expiresAt <= now || intent.scope.owner !== cred.owner) fail(404, 'not_found');
      const { id, copyId, expiresAt, approved } = intent;
      if (method === 'GET') return success({ appId: intent.scope.appId, id, copyId, expiresAt, approved });
      if (recentProof) requireProof(cred);
      intent.approved = true;
      return success({ approved: true });
    }
    if (path === '/v1/account/content-key' && method === 'GET') {
      const { owner } = authenticate(headers, 'either', false);
      return success({ keyEpoch: String(owner.epoch), state: owner.keyState });
    }
    if (path === '/v1/account/content-key/reset/send' && method === 'POST') {
      const cred = authenticate(headers, 'site', true);
      if (url.search || !emptyBody(body)) fail(400, 'invalid_request');
      requireProof(cred);
      cred.codeUntil = now + 300_000;
      return success({ sent: true });
    }
    if (path === '/v1/account/content-key/reset' && method === 'POST') {
      if (url.search) fail(400, 'invalid_request');
      const cred = authenticate(headers, 'site', true);
      return reset(cred.owner, headers, body, cred);
    }
    if (path === '/v1/keys' && method === 'GET') {
      const cred = authenticate(headers, 'either', false);
      epochGuard(cred.owner, headers, cred.kind === 'site');
      return success({ keys: cred.owner.keys });
    }
    if (/^\/v1\/(?:keys\/|key-approvals(?:\/|$)|spaces(?:\/|$))/.test(path)) {
      const cred = authenticate(headers, 'app', mutation);
      epochGuard(cred.owner, headers);
      fail(404, 'not_found');
    }
    const cred = authenticate(headers, 'app', mutation);
    const scope = app(cred.owner, cred.appId);
    const target = url.searchParams.get('app');
    match = /^\/v1\/datasets\/([^/]+)(?:\/(copy|erase-intents|changes|objects)(?:\/(.+))?)?$/.exec(path);
    const id = match?.[1];
    const branch = match?.[2];
    const objectPath = match?.[3];
    const specificErase = (branch === 'copy' && method === 'GET') ||
      (branch === 'erase-intents' && method === 'POST') || (match && !branch && method === 'DELETE');
    if (specificErase && (url.search || !emptyBody(body) || objectPath)) fail(400, 'invalid_request');
    if (id && !ID.test(id)) fail(400, 'invalid_request');
    if (branch === 'copy' && method === 'GET') return success(status(scope, id));
    epochGuard(cred.owner, headers);
    if (specificErase) return removeCopy(scope, id, method, headers, cred);
    if (target !== null && target !== cred.appId) fail(403, 'app_forbidden');
    if (path === '/v1/changes' && method === 'GET') {
      copyGuard(scope, headers);
      return aggregate(scope, url);
    }
    if (path === '/v1/datasets' && method === 'GET') {
      copyGuard(scope, headers);
      const limit = pageSize(url);
      const after = url.searchParams.get('after') ?? '';
      const datasets = [...scope.copies.values()].filter((copy) => copy.state === 'active' && copy.id > after)
        .sort((a, b) => a.id < b.id ? -1 : Number(a.id !== b.id)).slice(0, limit)
        .map((copy) => ({ id: copy.id, appId: scope.appId, createdAt: copy.createdAt }));
      return success({ datasets, after: datasets.length === limit ? datasets.at(-1).id : null });
    }
    if (!match) fail(404, 'not_found');
    copyGuard(scope, headers, id);
    let copy = scope.copies.get(id);
    if (!branch && method === 'PUT') {
      if (copy) return success({ id, appId: scope.appId, createdAt: copy.createdAt });
      const pending = [...scope.copies.values()].find((value) => value.state === 'erasing');
      if (scope.revision > 0 && pending) {
        fail(409, 'dataset_erase_in_progress', { id: pending.id, copyId: pending.copyId });
      }
      if (scope.revision > 0 && headers.get('X-Cosmic-Create') !== 'confirmed') fail(409, 'creation_confirmation_required');
      if ([...scope.copies.values()].filter((value) => value.state === 'active').length >= 20) fail(409, 'dataset_limit', { maxDatasets: '20' });
      copy = addCopy(scope, id);
      return success({ id, appId: scope.appId, createdAt: copy.createdAt }, 201, { Location: path });
    }
    if (!copy) fail(404, 'not_found');
    const view = ({ path: name, size, sha256, createdAt }) => ({ path: name, size, sha256, createdAt });
    if (branch === 'changes' && method === 'GET' && !objectPath) {
      const after = url.searchParams.get('after') ?? '0';
      if (!NUMBER.test(after)) fail(400, 'invalid_request');
      const changes = [...copy.objects.values()].filter((row) => row.seq > Number(after)).slice(0, pageSize(url))
        .map((row) => ({ ...view(row), seq: row.seq }));
      return success({ changes, cursor: String(changes.at(-1)?.seq ?? after) });
    }
    if (branch !== 'objects') fail(404, 'not_found');
    if (!objectPath && method === 'GET') {
      const limit = pageSize(url);
      const prefix = url.searchParams.get('prefix') ?? '';
      const after = url.searchParams.get('after') ?? '';
      if (prefix.length > 255 || !/^[A-Za-z0-9_./-]*$/.test(prefix)) fail(400, 'invalid_request');
      const objects = [...copy.objects.keys()].filter((key) => key.startsWith(prefix) && key > after)
        .sort().slice(0, limit).map((key) => view(copy.objects.get(key)));
      return success({ objects, after: objects.length === limit ? objects.at(-1).path : null });
    }
    const rule = objectPath && objectPath.length <= 255 && objectRule(scope.appId, objectPath);
    if (!rule) fail(400, 'invalid_path');
    const row = copy.objects.get(objectPath);
    if (['GET', 'HEAD'].includes(method)) {
      if (!row) fail(404, 'not_found');
      return success(row.payload, 200, { 'Content-Length': String(row.size), 'Content-Type': 'application/octet-stream',
        'X-Content-SHA256': row.sha256 });
    }
    if (!['PUT', 'DELETE'].includes(method)) fail(404, 'not_found');
    if ((scope.revision > 0 || headers.has('If-Match')) && validator(headers, UUID) !== copy.copyId) fail(412, 'copy_mismatch');
    if (method === 'DELETE' && rule.deletion === 'none') fail(403, 'delete_forbidden');
    if (rule.writer && rule.writer !== cred.device && rule.writer !== cred.computer) fail(403, 'writer_forbidden');
    if (method === 'DELETE') {
      if (!row) fail(404, 'not_found');
      copy.objects.delete(objectPath);
      scope.owner.usage -= row.size;
      emit(scope, 'object_deleted', copy, view(row));
      return success({ success: true });
    }
    if (headers.get('Content-Type') !== 'application/octet-stream') fail(415, 'unsupported_media_type');
    const raw = headers.get('Content-Length');
    if (raw === null) fail(411, 'length_required');
    if (!NUMBER.test(raw)) fail(400, 'invalid_request');
    const size = Number(raw);
    const sha256 = headers.get('X-Content-SHA256');
    if (!sha256 || !/^[0-9a-f]{64}$/.test(sha256)) fail(400, 'invalid_checksum');
    if (size > rule.max) fail(413, 'object_too_large');
    if (row && (row.size !== size || row.sha256 !== sha256)) fail(409, 'object_conflict');
    if (!row && Math.max(size, 1) > scope.owner.quota - scope.owner.usage) fail(409, 'pool_exceeded');
    if (!row && copy.objects.size >= 100_000) fail(409, 'object_limit', { maxObjects: '100000' });
    const payload = Buffer.from(body ?? '');
    if (payload.length !== size || createHash('sha256').update(payload).digest('hex') !== sha256) fail(400, 'invalid_object');
    await uploadHook?.({ id, path: objectPath });
    authenticate(headers, 'app', true);
    epochGuard(cred.owner, headers);
    copyGuard(scope, headers, id);
    const latest = copy.objects.get(objectPath);
    if (latest && (latest.size !== size || latest.sha256 !== sha256)) fail(409, 'object_conflict');
    if (!latest) {
      if (Math.max(size, 1) > scope.owner.quota - scope.owner.usage) fail(409, 'pool_exceeded');
      if (copy.objects.size >= 100_000) fail(409, 'object_limit', { maxObjects: '100000' });
      addObject(scope, copy, { path: objectPath, size, sha256, payload });
      trip('afterUpload');
    }
    return success({ success: true }, latest ? 200 : 201, latest ? {} : { Location: path });
  }

  async function answer(method, path, headers = {}, body) {
    const id = 'r' + ++request;
    method = method.toUpperCase();
    const common = { 'Cache-Control': 'no-store', 'X-Request-Id': id, 'Content-Type': 'application/json; charset=utf-8' };
    try {
      trip('beforeRequest');
      const response = await dispatch(method, new URL(path, 'http://fake.invalid'), new Headers(headers), body);
      return { ...response, headers: { ...common, ...response.headers }, body: method === 'HEAD' ? null : response.body };
    } catch (error) {
      if (!(error instanceof ReplyError)) throw error;
      const { status: codeStatus, code, fields, headers: extra } = error;
      const { reason, ...otherHeaders } = extra;
      const message = MESSAGES[code] ?? code.replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase());
      const syncError = ['app_upgrade_required', 'dataset_erased', 'copy_mismatch', 'copy_precondition_required', 'dataset_erase_in_progress', 'creation_confirmation_required', 'erase_confirmation_required'].includes(code);
      return { status: codeStatus, headers: { ...common, ...(syncError ? { 'X-Cosmic-Sync-Error': code } : {}), ...otherHeaders },
        body: method === 'HEAD' ? null : { error: { code, message, fields, ...(reason ? { reason } : {}), requestId: id } } };
    }
  }

  return {
    answer,
    grant(handle, options = {}) {
      const { accountId = 'person', appId = 'vault', device = handle, chain = handle, kind = 'app',
        expiresAt = Infinity, csrf = 'test-csrf', recentAt = now, ...flags } = options;
      credentials.set(handle, { owner: account(accountId), appId, device, chain, kind, expiresAt, csrf, recentAt, ...flags });
    },
    seed({ accountId = 'person', appId = 'vault', id, copyId, objects = [] }) {
      const scope = app(account(accountId), appId);
      const copy = addCopy(scope, id, copyId);
      for (const object of objects) addObject(scope, copy, object);
      return copy.copyId;
    },
    setClock(value) { now = value; },
    prune: expireFeed,
    cut(stage, { status = 503, code = 'busy' } = {}) { fault = { stage, status, code }; },
    beforeUploadCommit(hook) { uploadHook = hook; },
    scheduleAccountDeletion(accountId = 'person') { account(accountId).pending = true; },
    purge(accountId = 'person') {
      const owner = account(accountId);
      owner.deleted = true;
      owner.apps.clear();
      owner.keys.length = owner.approvals.length = owner.spaces.length = 0;
      owner.usage = 0;
    },
    inspect(accountId = 'person') { return { account: account(accountId), metrics: { ...metrics }, journal: [...journal] }; },
    captureArchive() {
      const copies = [];
      const keyEpochs = [];
      for (const owner of accounts.values()) {
        if (owner.deleted) continue;
        keyEpochs.push({ ownerId: owner.id, epoch: owner.epoch });
        for (const scope of owner.apps.values()) {
          for (const copy of scope.copies.values()) {
            if (copy.state === 'active') copies.push({ ownerId: owner.id, appId: scope.appId, copyId: copy.copyId,
              epoch: copy.epoch, objects: [...copy.objects.keys()] });
          }
        }
      }
      return { copies, keyEpochs, watermark: journal.length };
    },
    restoreArchive(archive, coverage = journal.length) {
      if (coverage !== journal.length || archive.watermark > coverage) return { fenced: true, reason: 'journal_gap' };
      const events = journal.slice(archive.watermark, coverage);
      const suppressed = [];
      const copies = archive.copies.filter((copy) => {
        const erased = events.some((event) => event.owner === copy.ownerId &&
          ((event.kind === 'erase' && event.app === copy.appId && event.copyId === copy.copyId) ||
            (event.kind === 'reset' && event.epoch > copy.epoch)));
        if (erased) suppressed.push(copy.copyId);
        return !erased;
      });
      const keyGaps = archive.keyEpochs.filter((key) =>
        events.some((event) => event.kind === 'reset' && event.owner === key.ownerId && event.epoch > key.epoch))
        .map((key) => key.ownerId);
      return { fenced: false, copies, suppressed, keyGaps, applied: events.length };
    },
    setQuota(bytes, accountId = 'person') { account(accountId).quota = bytes; },
    maintenance(accountId = 'person') {
      const owner = account(accountId);
      if (owner.deleted) return;
      const budget = clearMetrics();
      let pending = false;
      for (const scope of owner.apps.values()) {
        for (const copy of scope.copies.values()) {
          drain(scope, copy, budget);
          pending ||= copy.state === 'erasing';
        }
      }
      if (!pending && owner.keyState === 'resetting') {
        owner.keyState = 'ready';
        for (const receipt of owner.resets.values()) if (receipt.state === 'resetting') receipt.state = 'ready';
      }
    },
  };
}

export const answer = createFake().answer;
