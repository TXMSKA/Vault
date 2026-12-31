// The phone app's request parsing, without a browser: what the passkey signs is what the person can see, whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRequest, answerWithin } from '../web/core.js';

test('an answer clears its timer and a missing answer times out', async (t) => {
  const clear = t.mock.method(globalThis, 'clearTimeout');
  assert.equal(await answerWithin(Promise.resolve('done'), 5000), 'done');
  assert.equal(clear.mock.callCount(), 1);
  assert.equal(await answerWithin(new Promise(() => {}), 1), null);
});

const base = { id: 'a'.repeat(32), kind: 'run', action: 'Run 1 command', detail: 'Agent · project', createdAt: 1, expiresAt: Date.now() + 60000, nonce: 'n' };

test('a long command and long fields are kept whole', () => {
  const command = `node -e "${'x'.repeat(1000)}" --and-then-this`, folder = `C:\\${'d'.repeat(500)}`;
  const r = parseRequest(JSON.stringify({ ...base, fields: { agent: 'Agent', project: 'p', folder, commands: [command, 'npm test'] } }));
  assert.deepEqual(r.fields.commands, [command, 'npm test']);
  assert.equal(r.fields.folder, folder);
});

test('a request with a command that cannot be shown is not taken', () => {
  assert.equal(parseRequest(JSON.stringify({ ...base, fields: { commands: ['npm test', 42] } })), null);
  assert.equal(parseRequest(JSON.stringify({ ...base, fields: { commands: 'npm test' } })), null);
});

test('a signing key request shows its label', () => {
  const r = parseRequest(JSON.stringify({ ...base, kind: 'mk', action: 'Create signing key', fields: { caller: 'Agent', label: 'release-key' } }));
  assert.equal(r.fields.label, 'release-key');
});

test('a new app request keeps what it reads, and an unknown kind is still taken as generic', () => {
  const r = parseRequest(JSON.stringify({ ...base, kind: 'app', action: 'Allow Edge', detail: 'Edge', fields: { app: 'Edge', reads: 'browser', computer: 'PC' } }));
  assert.deepEqual([r.kind, r.fields.app, r.fields.reads], ['app', 'Edge', 'browser']);
  assert.equal(parseRequest(JSON.stringify({ ...base, kind: 'future', fields: {} })).kind, 'generic');
});
