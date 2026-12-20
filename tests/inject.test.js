'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { detectInjector, buildInjectCommands, scheduleInjection, shellQuote } = require('../lib/inject');

const auto = { injector: 'auto' };

test('auto picks kitty when the window id and socket are known', () => {
  const env = { KITTY_WINDOW_ID: '5', KITTY_LISTEN_ON: 'unix:/tmp/kitty-1', TMUX_PANE: '%1' };
  assert.deepEqual(detectInjector(env, auto), { kind: 'kitty', target: '5', socket: 'unix:/tmp/kitty-1' });
});

test('auto skips kitty without a remote control socket', () => {
  assert.deepEqual(detectInjector({ KITTY_WINDOW_ID: '5' }, auto), { kind: 'none' });
});

test('auto picks tmux when inside a tmux pane', () => {
  assert.deepEqual(detectInjector({ TMUX_PANE: '%3' }, auto), { kind: 'tmux', target: '%3' });
});

test('auto falls back to none', () => {
  assert.deepEqual(detectInjector({}, auto), { kind: 'none' });
});

test('forced kitty works without a socket', () => {
  assert.deepEqual(detectInjector({ KITTY_WINDOW_ID: '5' }, { injector: 'kitty' }), { kind: 'kitty', target: '5', socket: null });
});

test('forced none disables injection', () => {
  assert.deepEqual(detectInjector({ TMUX_PANE: '%3' }, { injector: 'none' }), { kind: 'none' });
});

test('kitty commands send the text then a carriage return', () => {
  const commands = buildInjectCommands({ kind: 'kitty', target: '5', socket: 'unix:/tmp/k' }, '/compact');
  assert.deepEqual(commands, [
    { cmd: 'kitty', args: ['@', '--to', 'unix:/tmp/k', 'send-text', '--match', 'id:5', '/compact'] },
    { cmd: 'kitty', args: ['@', '--to', 'unix:/tmp/k', 'send-text', '--match', 'id:5', '\\r'] },
  ]);
});

test('kitty commands without a socket omit --to', () => {
  const [first] = buildInjectCommands({ kind: 'kitty', target: '5', socket: null }, '/compact');
  assert.deepEqual(first.args, ['@', 'send-text', '--match', 'id:5', '/compact']);
});

test('tmux commands send literal text then Enter', () => {
  assert.deepEqual(buildInjectCommands({ kind: 'tmux', target: '%3' }, '/compact'), [
    { cmd: 'tmux', args: ['send-keys', '-t', '%3', '-l', '/compact'] },
    { cmd: 'tmux', args: ['send-keys', '-t', '%3', 'Enter'] },
  ]);
});

test('shellQuote escapes single quotes', () => {
  assert.equal(shellQuote("it's"), "'it'\\''s'");
});

test('scheduleInjection spawns one detached shell', () => {
  const calls = [];
  const fakeSpawn = (cmd, args, options) => {
    calls.push({ cmd, args, options });
    return { unref() {} };
  };
  const ok = scheduleInjection({ kind: 'tmux', target: '%3' }, '/compact', 2, fakeSpawn);
  assert.equal(ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'sh');
  assert.equal(calls[0].options.detached, true);
  assert.match(calls[0].args[1], /^sleep 2; 'tmux' 'send-keys' '-t' '%3' '-l' '\/compact'; sleep 0\.3; 'tmux' 'send-keys' '-t' '%3' 'Enter'$/);
});

test('scheduleInjection does nothing without an injector', () => {
  let called = false;
  assert.equal(scheduleInjection({ kind: 'none' }, '/compact', 2, () => { called = true; }), false);
  assert.equal(called, false);
});
