// The phone app's request parsing, without a browser: what the passkey signs is what the person can see, whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRequest } from '../web/core.js';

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
