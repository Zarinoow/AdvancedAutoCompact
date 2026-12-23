'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { TERMINAL_KINDS, detectTerminal, buildTypeCommands } = require('../lib/terminals');

const SCRIPTS = path.join(__dirname, '..', 'scripts', 'terminals');
const auto = { injector: 'auto' };
const claude = { pid: 100, pgid: 100, tty: 'ttys004' };

test('lists every supported terminal', () => {
  assert.deepEqual(TERMINAL_KINDS, ['tmux', 'wezterm', 'kitty', 'konsole', 'iterm2', 'apple-terminal', 'windows-console']);
});

test('a multiplexer wins over the terminal that hosts it', () => {
  const env = { TMUX_PANE: '%3', KITTY_WINDOW_ID: '5', KITTY_LISTEN_ON: 'unix:/tmp/k', KONSOLE_DBUS_SERVICE: ':1.2', KONSOLE_DBUS_SESSION: '/Sessions/1' };
  assert.deepEqual(detectTerminal(env, auto, 'linux', claude), { kind: 'tmux', target: '%3' });
});

test('detects each terminal from its environment', () => {
  assert.deepEqual(detectTerminal({ WEZTERM_PANE: '7' }, auto, 'linux', claude), { kind: 'wezterm', target: '7' });
  assert.deepEqual(detectTerminal({ KITTY_WINDOW_ID: '5', KITTY_LISTEN_ON: 'unix:/tmp/k' }, auto, 'linux', claude), { kind: 'kitty', target: '5', socket: 'unix:/tmp/k' });
  assert.deepEqual(
    detectTerminal({ KONSOLE_DBUS_SERVICE: ':1.2', KONSOLE_DBUS_SESSION: '/Sessions/1' }, auto, 'linux', claude),
    { kind: 'konsole', service: ':1.2', session: '/Sessions/1' },
  );
  assert.deepEqual(
    detectTerminal({ TERM_PROGRAM: 'iTerm.app', ITERM_SESSION_ID: 'w0t1p0:ABC-123' }, auto, 'darwin', claude),
    { kind: 'iterm2', target: 'ABC-123' },
  );
  assert.deepEqual(detectTerminal({ TERM_PROGRAM: 'Apple_Terminal' }, auto, 'darwin', claude), { kind: 'apple-terminal', tty: '/dev/ttys004' });
  assert.deepEqual(detectTerminal({}, auto, 'win32', { pid: 42, pgid: null, tty: null }), { kind: 'windows-console', pid: 42 });
});

test('kitty needs a remote control socket unless forced', () => {
  assert.deepEqual(detectTerminal({ KITTY_WINDOW_ID: '5' }, auto, 'linux', claude), { kind: 'none' });
  assert.deepEqual(detectTerminal({ KITTY_WINDOW_ID: '5' }, { injector: 'kitty' }, 'linux', claude), { kind: 'kitty', target: '5', socket: null });
});

test('Terminal.app and the Windows console need the Claude process', () => {
  assert.deepEqual(detectTerminal({ TERM_PROGRAM: 'Apple_Terminal' }, auto, 'darwin', null), { kind: 'none' });
  assert.deepEqual(detectTerminal({}, auto, 'win32', null), { kind: 'none' });
});

test('unknown terminals (IDE terminal, desktop app) give none', () => {
  assert.deepEqual(detectTerminal({ TERMINAL_EMULATOR: 'JetBrains-JediTerm' }, auto, 'linux', claude), { kind: 'none' });
});

test('a forced kind is used only when available; none disables typing', () => {
  const env = { TMUX_PANE: '%3', WEZTERM_PANE: '7' };
  assert.deepEqual(detectTerminal(env, { injector: 'wezterm' }, 'linux', claude), { kind: 'wezterm', target: '7' });
  assert.deepEqual(detectTerminal(env, { injector: 'konsole' }, 'linux', claude), { kind: 'none' });
  assert.deepEqual(detectTerminal(env, { injector: 'none' }, 'linux', claude), { kind: 'none' });
  assert.deepEqual(detectTerminal(env, { injector: 'plugin' }, 'linux', claude), { kind: 'none' });
});

test('type commands for each terminal end with Enter', () => {
  assert.deepEqual(buildTypeCommands({ kind: 'tmux', target: '%3' }, '/compact'), [
    { cmd: 'tmux', args: ['send-keys', '-t', '%3', '-l', '/compact'] },
    { cmd: 'tmux', args: ['send-keys', '-t', '%3', 'Enter'] },
  ]);
  assert.deepEqual(buildTypeCommands({ kind: 'wezterm', target: '7' }, '/compact'), [
    { cmd: 'wezterm', args: ['cli', 'send-text', '--pane-id', '7', '--no-paste', '/compact'] },
    { cmd: 'wezterm', args: ['cli', 'send-text', '--pane-id', '7', '--no-paste', '\r'] },
  ]);
  assert.deepEqual(buildTypeCommands({ kind: 'kitty', target: '5', socket: 'unix:/tmp/k' }, '/compact'), [
    { cmd: 'kitty', args: ['@', '--to', 'unix:/tmp/k', 'send-text', '--match', 'id:5', '/compact'] },
    { cmd: 'kitty', args: ['@', '--to', 'unix:/tmp/k', 'send-text', '--match', 'id:5', '\\r'] },
  ]);
  const konsole = ['dbus-send', '--session', '--type=method_call', '--dest=:1.2', '/Sessions/1', 'org.kde.konsole.Session.sendText'];
  assert.deepEqual(buildTypeCommands({ kind: 'konsole', service: ':1.2', session: '/Sessions/1' }, '/compact'), [
    { cmd: 'dbus-send', args: [...konsole.slice(1), 'string:/compact'] },
    { cmd: 'dbus-send', args: [...konsole.slice(1), 'string:\r'] },
  ]);
  assert.deepEqual(buildTypeCommands({ kind: 'iterm2', target: 'ABC' }, '/compact'), [
    { cmd: 'osascript', args: [path.join(SCRIPTS, 'iterm2-type.applescript'), 'ABC', '/compact'] },
  ]);
  assert.deepEqual(buildTypeCommands({ kind: 'apple-terminal', tty: '/dev/ttys004' }, '/compact'), [
    { cmd: 'osascript', args: [path.join(SCRIPTS, 'terminal-app-type.applescript'), '/dev/ttys004', '/compact'] },
  ]);
  assert.deepEqual(buildTypeCommands({ kind: 'windows-console', pid: 42 }, '/compact'), [
    {
      cmd: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS, 'windows-type.ps1'), '-TargetPid', '42', '-Text', '/compact'],
    },
  ]);
  assert.deepEqual(buildTypeCommands({ kind: 'none' }, '/compact'), []);
});
