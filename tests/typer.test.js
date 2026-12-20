'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { scheduleTyper, skipReason } = require('../lib/typer');

const JOB = { label: 'resume', at: 200, terminal: { kind: 'tmux', target: '%3' }, claude: { pid: 9 }, text: 'go', sessionId: 's1', scheduledAt: 100, requireNoUserPrompt: true };

test('a resume is skipped when the user already sent a prompt', () => {
  assert.equal(skipReason(JOB, { lastUserPromptAt: 150 }, () => true), 'user-already-resumed');
  assert.equal(skipReason(JOB, { lastUserPromptAt: 50 }, () => true), null);
  assert.equal(skipReason(JOB, null, () => true), null);
});

test('nothing is typed when Claude Code no longer owns the terminal', () => {
  assert.equal(skipReason(JOB, null, () => false), 'claude-not-in-foreground');
});

test('a resume needs a known Claude process; /compact does not', () => {
  assert.equal(skipReason({ ...JOB, claude: null }, null, () => true), 'claude-process-unknown');
  assert.equal(skipReason({ ...JOB, claude: null, requireNoUserPrompt: false }, { lastUserPromptAt: 150 }, () => true), null);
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
