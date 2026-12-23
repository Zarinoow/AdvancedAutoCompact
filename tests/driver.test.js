'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const store = require('../lib/store');
const { DEFAULT_CONFIG } = require('../lib/config');
const { driverFiles, failResume, isDriven, settleJob, takeJob } = require('../lib/driver');
const { makeTempPaths } = require('./helpers');

const NOW = 1_000_000;
const ALL_DAY = { start: '00:00', end: '00:00', days: [0, 1, 2, 3, 4, 5, 6] };
const CONFIG = { ...DEFAULT_CONFIG, workHours: ALL_DAY };
const SCRIPT = path.join(__dirname, '..', 'scripts', 'driver.js');

function setup(session) {
  const paths = makeTempPaths();
  store.updateSession(paths, 's1', session);
  const take = (label, { config = {}, now = NOW, since = 0 } = {}) => takeJob({ paths, config: { ...CONFIG, ...config }, now }, 's1', label, since);
  return { paths, take, session: () => store.readSession(paths, 's1') };
}

test('a session is driven while its heartbeat is recent', () => {
  const paths = makeTempPaths();
  assert.equal(isDriven(paths, 's1', NOW), false);
  const { heartbeatFile } = driverFiles(paths, 's1');
  fs.mkdirSync(path.dirname(heartbeatFile), { recursive: true });
  fs.writeFileSync(heartbeatFile, String(NOW - 30));
  assert.equal(isDriven(paths, 's1', NOW), true);
  assert.equal(isDriven(paths, 's2', NOW), false);
  assert.equal(isDriven(paths, 's1', NOW + 60), false);
  fs.writeFileSync(heartbeatFile, '');
  assert.equal(isDriven(paths, 's1', NOW), false);
});

test('a compaction stays due until it is settled', () => {
  const { take, session } = setup({ phase: 'frozen', compactDueAt: NOW });
  assert.deepEqual(take('compact'), { isTaken: true });
  assert.equal(session().compactDueAt, NOW);
});

test('a taken resume lifts the freeze, and comes back if nobody says it was sent', () => {
  const { take, session } = setup({ phase: 'frozen', freezeAction: 'hold', compactDueAt: NOW, resumeDueAt: NOW });
  assert.deepEqual(take('resume'), { isTaken: true, text: DEFAULT_CONFIG.resumePrompt, fallback: DEFAULT_CONFIG.resumePrompt, lease: NOW + 120 });
  assert.equal(session().phase, 'running');
  assert.equal(session().freezeAction, null);
  assert.equal(session().compactDueAt, null);
  assert.deepEqual(take('resume'), { isTaken: false });
  assert.equal(take('resume', { now: NOW + 120 }).isTaken, true);
});

test('a sent resume is settled, but not the one scheduled meanwhile', () => {
  const { paths, session } = setup({ resumeDueAt: NOW + 120 });
  const settle = () => settleJob({ paths }, 's1', 'resume', { action: 'resumed-by-plugin' }, NOW + 120);
  settle();
  assert.equal(session().resumeDueAt, null);
  store.updateSession(paths, 's1', { resumeDueAt: NOW + 7200 });
  settle();
  assert.equal(session().resumeDueAt, NOW + 7200);
});

test('a job that is not due yet stays scheduled', () => {
  const { take, session } = setup({ resumeDueAt: NOW + 1 });
  assert.deepEqual(take('resume'), { isTaken: false });
  assert.equal(session().resumeDueAt, NOW + 1);
});

test('a job due while the session was closed is dropped when it is reopened', () => {
  const { paths, take, session } = setup({ phase: 'frozen', compactDueAt: NOW - 100, resumeDueAt: NOW - 100 });
  assert.deepEqual(take('compact', { since: NOW - 50 }), { isTaken: false });
  assert.deepEqual(take('resume', { since: NOW - 50 }), { isTaken: false });
  assert.equal(session().compactDueAt, null);
  assert.equal(session().resumeDueAt, null);
  assert.match(fs.readFileSync(paths.logFile, 'utf8'), /session-reopened/);
});

test('no resume over the turn of a user who came back, outside work hours, or once turned off', () => {
  const cases = [
    [{ turn: 'user' }, {}, /turn-in-progress/],
    [{}, { workHours: { ...ALL_DAY, days: [] } }, /outside-work-hours/],
    [{}, { autoResume: false }, /disabled/],
    [{}, { enabled: false }, /disabled/],
    [{}, { injector: 'none' }, /disabled/],
    [{}, { dryRun: true }, /disabled/],
  ];
  for (const [session, config, reason] of cases) {
    const s = setup({ resumeDueAt: NOW, ...session });
    assert.deepEqual(s.take('resume', { config }), { isTaken: false });
    assert.equal(s.session().resumeDueAt, null);
    assert.match(fs.readFileSync(s.paths.logFile, 'utf8'), reason);
  }
});

test('a compaction is dropped once the plugin may not act', () => {
  for (const config of [{ enabled: false }, { dryRun: true }, { injector: 'none' }]) {
    const { take, session } = setup({ phase: 'frozen', compactDueAt: NOW });
    assert.deepEqual(take('compact', { config }), { isTaken: false });
    assert.equal(session().compactDueAt, null);
  }
});

test('a job given to the module is finished after a terminal is chosen', () => {
  const { take } = setup({ phase: 'frozen', compactDueAt: NOW, resumeDueAt: NOW });
  assert.equal(take('compact', { config: { injector: 'tmux' } }).isTaken, true);
  assert.equal(take('resume', { config: { injector: 'tmux' } }).isTaken, true);
});

test('a failed resume is tried again twice, then logged as lost', () => {
  const { paths, session } = setup({ resumeDueAt: NOW + 120 });
  const fail = () => failResume({ paths, now: NOW }, 's1', 'host limit', session().resumeDueAt);
  fail();
  assert.equal(session().resumeDueAt, NOW + 30);
  fail();
  assert.equal(session().resumeDueAt, NOW + 60);
  fail();
  assert.equal(session().resumeDueAt, null);
  const log = fs.readFileSync(paths.logFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(log.map(({ action, error, retryAt }) => [action, error, retryAt]), [
    ['plugin-resume-failed', 'host limit', NOW + 30],
    ['plugin-resume-failed', 'host limit', NOW + 60],
    ['plugin-resume-failed', 'host limit', null],
  ]);
});

test('a failed resume is not tried again once the user is back', () => {
  const { paths, session } = setup({ resumeDueAt: null });
  failResume({ paths, now: NOW }, 's1', 'interrupted', NOW + 120);
  assert.equal(session().resumeDueAt, null);
});

test('a late compaction ignores work hours', () => {
  const { take } = setup({ phase: 'frozen', compactDueAt: NOW });
  assert.deepEqual(take('compact', { config: { workHours: { ...ALL_DAY, days: [] } } }), { isTaken: true });
});

test('driver.js answers the module in JSON', () => {
  const paths = makeTempPaths();
  const run = (...args) => {
    const { status, stdout } = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, AAC_HOME: paths.home } });
    assert.equal(status, 0);
    return stdout ? JSON.parse(stdout) : null;
  };
  assert.deepEqual(run('files', 's1'), driverFiles(paths, 's1'));
  const now = Math.floor(Date.now() / 1000);
  store.updateSession(paths, 's1', { phase: 'frozen', compactDueAt: now - 1 });
  assert.deepEqual(run('take', 's1', 'compact', String(now - 10)), { isTaken: true });
  assert.equal(run('settle', 's1', 'resume', JSON.stringify({ action: 'resumed-by-plugin' }), String(now)), null);
  assert.equal(store.readSession(paths, 's1').compactDueAt, now - 1);
  assert.equal(run('settle', 's1', 'compact', JSON.stringify({ action: 'compacted-by-plugin', after: 10 })), null);
  assert.equal(store.readSession(paths, 's1').compactDueAt, null);
  store.updateSession(paths, 's1', { resumeDueAt: now + 120 });
  assert.equal(run('retry', 's1', 'host limit', String(now + 120)), null);
  assert.ok(store.readSession(paths, 's1').resumeDueAt >= now + 30);
  assert.match(fs.readFileSync(paths.logFile, 'utf8'), /"sessionId":"s1","action":"compacted-by-plugin","after":10/);
});
