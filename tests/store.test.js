'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const store = require('../lib/store');
const { makeTempPaths } = require('./helpers');

test('updateSession merges successive patches', () => {
  const paths = makeTempPaths();
  store.updateSession(paths, 'abc', { contextTokens: 10 });
  const merged = store.updateSession(paths, 'abc', { phase: 'frozen' });
  assert.deepEqual(merged, { sessionId: 'abc', contextTokens: 10, phase: 'frozen' });
  assert.deepEqual(store.readSession(paths, 'abc'), merged);
});

test('readSession returns null for unknown sessions', () => {
  assert.equal(store.readSession(makeTempPaths(), 'nope'), null);
});

test('listSessions returns every stored session', () => {
  const paths = makeTempPaths();
  store.updateSession(paths, 'a', { phase: 'running' });
  store.updateSession(paths, 'b', { phase: 'frozen' });
  const ids = store.listSessions(paths).map((s) => s.sessionId).sort();
  assert.deepEqual(ids, ['a', 'b']);
});

test('writeJsonAtomic leaves no temporary file behind', () => {
  const paths = makeTempPaths();
  store.writeLimits(paths, { observedAt: 1 });
  const leftovers = fs.readdirSync(path.dirname(paths.limitsFile)).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
  assert.deepEqual(store.readLimits(paths), { observedAt: 1 });
});

test('session ids cannot escape the sessions directory', () => {
  const paths = makeTempPaths();
  store.updateSession(paths, '../../evil', { phase: 'running' });
  assert.ok(fs.readdirSync(paths.sessionsDir).length === 1);
  assert.ok(!fs.existsSync(path.join(paths.home, '..', 'evil.json')));
});

test('appendLog writes one JSON line per entry', () => {
  const paths = makeTempPaths();
  store.appendLog(paths, { a: 1 });
  store.appendLog(paths, { b: 2 });
  const lines = fs.readFileSync(paths.logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[1].b, 2);
});

test('pruneSessions removes sessions not seen for the retention period', () => {
  const paths = makeTempPaths();
  store.updateSession(paths, 'old', { observedAt: 100 });
  store.updateSession(paths, 'recent', { observedAt: 900 });
  store.updateSession(paths, 'frozen-recently', { observedAt: 100, frozenAt: 950 });
  store.pruneSessions(paths, 1000, 500);
  const ids = store.listSessions(paths).map((s) => s.sessionId).sort();
  assert.deepEqual(ids, ['frozen-recently', 'recent']);
});
