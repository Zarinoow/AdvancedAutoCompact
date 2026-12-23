'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const store = require('../lib/store');
const { recordStatus, renderDefaultLine } = require('../lib/recorder');
const { makeTempPaths } = require('./helpers');

const NOW = 1_000_000;

const INPUT = {
  session_id: 's1',
  model: { id: 'claude-opus-5-5' },
  context_window: { total_input_tokens: 312345 },
  prompt_cache: { ttl: '1h', expires_at: NOW + 3500 },
  rate_limits: {
    five_hour: { used_percentage: 41, resets_at: NOW + 7200 },
    seven_day: { used_percentage: 93.2, resets_at: NOW + 86400 },
  },
};

test('records limits and the session reading', () => {
  const paths = makeTempPaths();
  recordStatus(INPUT, paths, NOW);
  assert.deepEqual(store.readLimits(paths), {
    observedAt: NOW,
    fiveHour: { usedPercentage: 41, resetsAt: NOW + 7200 },
    sevenDay: { usedPercentage: 93.2, resetsAt: NOW + 86400 },
  });
  const session = store.readSession(paths, 's1');
  assert.equal(session.contextTokens, 312345);
  assert.equal(session.cacheTtl, '1h');
  assert.equal(session.cacheExpiresAt, NOW + 3500);
  assert.equal(session.observedAt, NOW);
  assert.equal(session.model, 'claude-opus-5-5');
});

test('keeps the previous limits when rate_limits is absent', () => {
  const paths = makeTempPaths();
  recordStatus(INPUT, paths, NOW);
  recordStatus({ ...INPUT, rate_limits: undefined }, paths, NOW + 10);
  assert.equal(store.readLimits(paths).observedAt, NOW);
});

function report(paths, sessionId, used, now) {
  recordStatus({ ...INPUT, session_id: sessionId, rate_limits: { five_hour: { used_percentage: used, resets_at: NOW + 7200 } } }, paths, now);
  return store.readLimits(paths);
}

test('an idle session repeating an old reading does not hide a newer one', () => {
  const paths = makeTempPaths();
  report(paths, 'idle', 96, NOW);
  report(paths, 'busy', 99, NOW + 10);
  assert.equal(report(paths, 'idle', 96, NOW + 20).fiveHour.usedPercentage, 99);
  assert.equal(report(paths, 'busy', 5, NOW + 30).fiveHour.usedPercentage, 5);
  assert.equal(report(paths, 'idle', 96, NOW + 40).fiveHour.usedPercentage, 5);
  assert.equal(report(paths, 'busy', 5, NOW + 50).observedAt, NOW + 50);
});

test('a window missing from a reading keeps its last value until it resets', () => {
  const paths = makeTempPaths();
  recordStatus(INPUT, paths, NOW);
  assert.equal(report(paths, 's1', 50, NOW + 10).sevenDay.usedPercentage, 93.2);
  assert.equal(report(paths, 's1', 51, NOW + 86401).sevenDay, null);
});

test('estimates the cache expiry from the TTL when expires_at is missing', () => {
  const paths = makeTempPaths();
  recordStatus({ ...INPUT, prompt_cache: { ttl: '5m' } }, paths, NOW);
  assert.equal(store.readSession(paths, 's1').cacheExpiresAt, NOW + 300);
});

test('keeps the hook-owned phase when recording', () => {
  const paths = makeTempPaths();
  store.updateSession(paths, 's1', { phase: 'frozen' });
  recordStatus(INPUT, paths, NOW);
  assert.equal(store.readSession(paths, 's1').phase, 'frozen');
});

test('renders a compact default line', () => {
  assert.equal(renderDefaultLine(INPUT, null), 'AAC · 5h 41% · 7d 93% · ctx 312k');
  assert.equal(renderDefaultLine({}, { phase: 'frozen' }), 'AAC · paused');
});
