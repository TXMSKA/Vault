import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { COPIES, SOURCE, files } from '../sync-protocol.mjs';

test('the phone app and the Vault service hold byte-identical copies of the shared protocol modules', () => {
  const names = files();
  assert.deepEqual(names, ['b64u.js', 'code.js', 'envelope.js', 'labels.js', 'spake2.js', 'unlock.js']);
  for (const target of COPIES) {
    assert.deepEqual(readdirSync(target).filter((n) => n.endsWith('.js')).sort(), names, target);
    for (const name of names) assert.equal(Buffer.compare(readFileSync(join(SOURCE, name)), readFileSync(join(target, name))), 0, `${target} ${name}`);
  }
});
