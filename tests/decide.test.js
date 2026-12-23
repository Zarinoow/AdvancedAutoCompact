'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { decide } = require('../lib/decide');
const { DEFAULT_CONFIG } = require('../lib/config');

const NOW = 1_000_000;

function scenario(overrides = {}) {
  return {
    config: { ...DEFAULT_CONFIG, workHours: { start: '00:00', end: '00:00', days: [0, 1, 2, 3, 4, 5, 6] }, ...overrides.config },
    limits: overrides.limits !== undefined ? overrides.limits : {
      observedAt: NOW - 30,
      fiveHour: { usedPercentage: 98.5, resetsAt: NOW + 7200 },
      sevenDay: { usedPercentage: 40, resetsAt: NOW + 86400 },
      ...overrides.limitsPatch,
    },
    session: { sessionId: 'me', contextTokens: 300000, cacheExpiresAt: NOW + 3600, phase: 'running', ...overrides.session },
    otherSessions: overrides.otherSessions || [],
    now: NOW,
  };
}

test('compacts when the 5h window is hot and the cache would expire before the reset', () => {
  const result = decide(scenario());
  assert.equal(result.action, 'compact');
  assert.deepEqual(result.hotWindows, ['five_hour']);
  assert.equal(result.resumeAt, NOW + 7200);
});

test('does nothing below the 5h threshold', () => {
  const result = decide(scenario({ limitsPatch: { fiveHour: { usedPercentage: 97.9, resetsAt: NOW + 7200 } } }));
  assert.equal(result.action, 'none');
  assert.equal(result.resumeAt, null);
});

test('does nothing when the context is below the minimum', () => {
  assert.equal(decide(scenario({ session: { contextTokens: 249999 } })).action, 'none');
});

test('waits when the reset comes before the cache expires, inside work hours', () => {
  const result = decide(scenario({ limitsPatch: { fiveHour: { usedPercentage: 99, resetsAt: NOW + 1800 } } }));
  assert.equal(result.action, 'wait');
  assert.equal(result.resumeAt, NOW + 1800);
});

test('compacts anyway when the warm reset falls outside work hours', () => {
  const result = decide(scenario({
    config: { workHours: { start: '08:00', end: '23:00', days: [] } },
    limitsPatch: { fiveHour: { usedPercentage: 99, resetsAt: NOW + 1800 } },
  }));
  assert.equal(result.action, 'compact');
});

test('respects the cache margin', () => {
  // Reset 3400 s from now + 5 min margin = 3700 > cache expiry at 3600.
  const result = decide(scenario({ limitsPatch: { fiveHour: { usedPercentage: 99, resetsAt: NOW + 3400 } } }));
  assert.equal(result.action, 'compact');
});

test('compacts when the weekly window reaches its threshold', () => {
  const result = decide(scenario({
    limitsPatch: {
      fiveHour: { usedPercentage: 50, resetsAt: NOW + 7200 },
      sevenDay: { usedPercentage: 99, resetsAt: NOW + 86400 },
    },
  }));
  assert.equal(result.action, 'compact');
  assert.deepEqual(result.hotWindows, ['seven_day']);
});

test('does nothing just under the weekly threshold', () => {
  const result = decide(scenario({
    limitsPatch: {
      fiveHour: { usedPercentage: 50, resetsAt: NOW + 7200 },
      sevenDay: { usedPercentage: 98.9, resetsAt: NOW + 86400 },
    },
  }));
  assert.equal(result.action, 'none');
});

test('resumeAt is the latest reset among hot windows', () => {
  const result = decide(scenario({
    limitsPatch: {
      fiveHour: { usedPercentage: 99, resetsAt: NOW + 1800 },
      sevenDay: { usedPercentage: 99.5, resetsAt: NOW + 86400 },
    },
  }));
  assert.equal(result.resumeAt, NOW + 86400);
  assert.equal(result.action, 'compact');
});

test('ignores stale readings', () => {
  const result = decide(scenario({ limitsPatch: { observedAt: NOW - 16 * 60 } }));
  assert.equal(result.action, 'none');
});

test('ignores windows that already reset', () => {
  const result = decide(scenario({ limitsPatch: { fiveHour: { usedPercentage: 100, resetsAt: NOW } } }));
  assert.equal(result.action, 'none');
});

test('holds a small session while another session waits for its compaction', () => {
  const result = decide(scenario({
    session: { contextTokens: 50000 },
    otherSessions: [{ sessionId: 'other', phase: 'frozen', frozenAt: NOW - 60 }],
  }));
  assert.equal(result.action, 'hold');
});

test('holds a waiting session while another session waits for its compaction', () => {
  const result = decide(scenario({
    limitsPatch: { fiveHour: { usedPercentage: 99, resetsAt: NOW + 1800 } },
    otherSessions: [{ sessionId: 'other', phase: 'frozen', frozenAt: NOW - 60 }],
  }));
  assert.equal(result.action, 'hold');
});

test('does not hold when guardOtherSessions is off', () => {
  const result = decide(scenario({
    config: { guardOtherSessions: false },
    session: { contextTokens: 50000 },
    otherSessions: [{ sessionId: 'other', phase: 'frozen', frozenAt: NOW - 60 }],
  }));
  assert.equal(result.action, 'none');
});

test('ignores its own entry and old freezes in otherSessions', () => {
  const result = decide(scenario({
    session: { contextTokens: 50000 },
    otherSessions: [
      { sessionId: 'me', phase: 'frozen', frozenAt: NOW - 60 },
      { sessionId: 'old', phase: 'frozen', frozenAt: NOW - 7 * 3600 },
    ],
  }));
  assert.equal(result.action, 'none');
});

test('does nothing when disabled', () => {
  assert.equal(decide(scenario({ config: { enabled: false } })).action, 'none');
});

test('does nothing without rate limits', () => {
  assert.equal(decide(scenario({ limits: null })).action, 'none');
});

test('does nothing without a session reading', () => {
  const input = scenario();
  input.session = null;
  assert.equal(decide(input).action, 'none');
});

test('a held session does not hold the others', () => {
  const result = decide(scenario({
    session: { contextTokens: 1000 },
    otherSessions: [{ sessionId: 'other', phase: 'frozen', freezeAction: 'hold', frozenAt: NOW - 60 }],
  }));
  assert.equal(result.action, 'none');
});
