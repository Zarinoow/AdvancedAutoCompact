'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isClaudeForeground, shouldResume, scheduleResume } = require('../lib/resume');

test('tmux: resumes only when the pane runs claude', () => {
  const exec = (cmd, args) => {
    assert.deepEqual([cmd, ...args], ['tmux', 'display-message', '-p', '-t', '%3', '#{pane_current_command}']);
    return 'claude\n';
  };
  assert.equal(isClaudeForeground({ kind: 'tmux', target: '%3' }, exec), true);
  assert.equal(isClaudeForeground({ kind: 'tmux', target: '%3' }, () => 'bash\n'), false);
});

test('kitty: looks at the foreground processes of the window', () => {
  const listing = (cmdline) => JSON.stringify([{ tabs: [{ windows: [{ id: 5, foreground_processes: [{ cmdline }] }] }] }]);
  const injector = { kind: 'kitty', target: '5', socket: 'unix:/tmp/k' };
  const seen = [];
  const exec = (cmd, args) => { seen.push([cmd, ...args]); return listing(['claude', '--resume']); };
  assert.equal(isClaudeForeground(injector, exec), true);
  assert.deepEqual(seen[0], ['kitty', '@', '--to', 'unix:/tmp/k', 'ls', '--match', 'id:5']);
  assert.equal(isClaudeForeground(injector, () => listing(['/home/u/.local/share/claude/versions/2.1.346'])), true);
  assert.equal(isClaudeForeground(injector, () => listing(['/usr/bin/zsh'])), false);
});

test('a failing check means no resume', () => {
  assert.equal(isClaudeForeground({ kind: 'tmux', target: '%3' }, () => { throw new Error('gone'); }), false);
  assert.equal(isClaudeForeground({ kind: 'none' }, () => 'claude'), false);
});

test('skips the resume when the user already sent a prompt', () => {
  assert.equal(shouldResume({ lastUserPromptAt: 200 }, 100), false);
  assert.equal(shouldResume({ lastUserPromptAt: 50 }, 100), true);
  assert.equal(shouldResume(null, 100), true);
});

test('scheduleResume spawns one detached waiter with its job', () => {
  const calls = [];
  const spawnFn = (cmd, args, options) => { calls.push({ cmd, args, options }); return { unref() {} }; };
  const job = { at: 123, injector: { kind: 'tmux', target: '%3' }, text: 'go on', sessionId: 's1', scheduledAt: 100 };
  scheduleResume(job, { AAC_HOME: '/tmp/aac' }, spawnFn);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, process.execPath);
  assert.match(calls[0].args[0], /resume-waiter\.js$/);
  assert.deepEqual(JSON.parse(calls[0].args[1]), job);
  assert.equal(calls[0].options.detached, true);
  assert.equal(calls[0].options.env.AAC_HOME, '/tmp/aac');
});
