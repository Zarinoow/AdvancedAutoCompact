'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { scheduleTyper, skipReason } = require('../lib/typer');

const JOB = { label: 'resume', at: 200, terminal: { kind: 'tmux', target: '%3' }, claude: { pid: 9 }, text: 'go', sessionId: 's1', scheduledAt: 100 };
const COMPACT = { ...JOB, label: 'compact' };
const SESSION = { resumeScheduledAt: 100, injectionScheduledAt: 100 };

test('a job is typed only while the session still expects it', () => {
  assert.equal(skipReason(JOB, SESSION, () => true), null);
  assert.equal(skipReason(JOB, { resumeScheduledAt: null }, () => true), 'resume-cancelled');
  assert.equal(skipReason(JOB, { resumeScheduledAt: 150 }, () => true), 'resume-cancelled');
  assert.equal(skipReason(JOB, null, () => true), 'resume-cancelled');
  assert.equal(skipReason(COMPACT, SESSION, () => true), null);
  assert.equal(skipReason(COMPACT, { injectionScheduledAt: null }, () => true), 'compact-cancelled');
});

test('a resume is not typed into a running turn', () => {
  assert.equal(skipReason(JOB, { ...SESSION, turn: 'user' }, () => true), 'turn-in-progress');
  assert.equal(skipReason(JOB, { ...SESSION, turn: null }, () => true), null);
});

test('nothing is typed when Claude Code no longer owns the terminal', () => {
  assert.equal(skipReason(JOB, SESSION, () => false), 'claude-not-in-foreground');
});

test('a resume needs a known Claude process; /compact does not', () => {
  assert.equal(skipReason({ ...JOB, claude: null }, SESSION, () => true), 'claude-process-unknown');
  assert.equal(skipReason({ ...COMPACT, claude: null }, SESSION, () => true), null);
});

test('scheduleTyper spawns one detached, hidden node process with the job', () => {
  const calls = [];
  scheduleTyper(JOB, { AAC_HOME: '/tmp/aac' }, (cmd, args, options) => { calls.push({ cmd, args, options }); return { unref() {} }; });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, process.execPath);
  assert.match(calls[0].args[0], /typer\.js$/);
  assert.deepEqual(JSON.parse(calls[0].args[1]), JOB);
  assert.equal(calls[0].options.detached, true);
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(calls[0].options.env.AAC_HOME, '/tmp/aac');
});
