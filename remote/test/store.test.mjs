// The move from the single pairing of earlier builds to the list of computers, and how text from a request is shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readStore, PAIR_KEYS } from '../web/store.js';
import { shown, visible, cmdShort } from '../web/text.js';
import { VERSION, versionLabel } from '../web/version.js';

test('one old pairing moves into the list once, with its history and pending requests', () => {
  const old = { pairId: 'A', credentialId: 'c', accessToken: 't', encKey: {}, name: 'Desk', pairedAt: 5, pending: ['{"id":"1"}'], history: [{ id: '0', title: 'x', outcome: 'approved' }] };
  const moved = readStore(old);
  assert.equal(moved.pairs.length, 1);
  assert.equal(moved.pairs[0].name, 'Desk');
  assert.deepEqual(moved.pending, [{ pairId: 'A', raw: '{"id":"1"}' }]);
  assert.equal(moved.history[0].pairId, 'A');
  assert.deepEqual(moved.remove, PAIR_KEYS);
  const again = readStore(moved.write);
  assert.equal(again.write, null);
  assert.deepEqual(again.pairs, moved.pairs);
  assert.deepEqual(again.pending, moved.pending);
});

test('nothing stored is no computer', () => {
  assert.deepEqual(readStore({}).pairs, []);
  assert.equal(readStore({ history: [{ id: '0' }] }).history.length, 1);
});

test('hidden and direction characters are shown as the desktop shows them', () => {
  const desktop = readFileSync(new URL('../../packages/app/src/renderer/text.ts', import.meta.url), 'utf8');
  const set = /value\.replace\(\/(\[[^\]]+\])\/gu/.exec(desktop)[1];
  assert.ok(readFileSync(new URL('../web/text.js', import.meta.url), 'utf8').includes(set), 'the phone escapes the same set');
  assert.equal(shown('a‮b​c\n'), 'a\\u202eb\\u200bc\\u000a');
  assert.equal(visible('\u{e0041}'), '\\u{e0041}');
  assert.equal(shown('C:\\Users\\dev'), 'C:\\Users\\dev', 'a plain path keeps single separators');
  assert.equal(shown('C:\\a‮'), 'C:\\\\a\\u202e');
  assert.equal(shown(shown('x‮y')), shown('x‮y'));
  assert.equal(cmdShort('"C:\\Program Files\\node.exe" -e 1'), 'node.exe -e 1');
});

test('the version is read as the person reads it', () => {
  assert.equal(versionLabel('1.0.0-beta.3'), '1.0.0 beta (build 3)');
  assert.match(VERSION, /^\d+\.\d+\.\d+/);
});
