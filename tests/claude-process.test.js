'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { looksLikeClaude, findClaudeProcess, isForeground } = require('../lib/claude-process');

/** Fake `ps -o ppid=,pgid=,tpgid=,tty=,args= -p PID` over a process table. */
function fakePs(table) {
  return (cmd, args) => {
    assert.equal(cmd, 'ps');
    const pid = Number(args[args.length - 1]);
    const row = table[pid];
    if (!row) throw new Error('no such process');
    return `${row.ppid} ${row.pgid} ${row.tpgid} ${row.tty} ${row.args}\n`;
  };
}

const TABLE = {
  300: { ppid: 200, pgid: 300, tpgid: 100, tty: 'pts/4', args: 'node /plugin/scripts/hook.js PostToolUse' },
  200: { ppid: 100, pgid: 200, tpgid: 100, tty: 'pts/4', args: '/bin/sh -c node "/plugin/scripts/hook.js" PostToolUse' },
  100: { ppid: 50, pgid: 100, tpgid: 100, tty: 'pts/4', args: 'claude --model opus' },
  50: { ppid: 1, pgid: 50, tpgid: 100, tty: 'pts/4', args: '-zsh' },
};

test('recognizes native and npm installs of Claude Code', () => {
  assert.equal(looksLikeClaude('claude --resume'), true);
  assert.equal(looksLikeClaude('/home/u/.local/share/claude/versions/2.1.346 --x'), true);
  assert.equal(looksLikeClaude('node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js'), true);
  assert.equal(looksLikeClaude('C:\\Users\\u\\.local\\bin\\claude.exe'), true);
  assert.equal(looksLikeClaude('/bin/zsh'), false);
  assert.equal(looksLikeClaude('vim claude.md'), false);
});

test('walks up from the hook to the Claude Code process', () => {
  const found = findClaudeProcess({ startPid: 300, platform: 'linux', exec: fakePs(TABLE) });
  assert.deepEqual(found, { pid: 100, pgid: 100, tty: 'pts/4' });
});

test('returns null when no ancestor is Claude Code', () => {
  const table = { 300: { ...TABLE[300], ppid: 1 } };
  assert.equal(findClaudeProcess({ startPid: 300, platform: 'linux', exec: fakePs(table) }), null);
});

test('uses PowerShell on Windows', () => {
  const exec = (cmd, args) => {
    assert.equal(cmd, 'powershell.exe');
    assert.ok(args.includes('-Command'));
    return '4242\r\n';
  };
  assert.deepEqual(findClaudeProcess({ startPid: 7, platform: 'win32', exec }), { pid: 4242, pgid: null, tty: null });
});

test('foreground means Claude owns the terminal foreground process group', () => {
  assert.equal(isForeground({ pid: 100 }, 'linux', fakePs(TABLE)), true);
  const busy = { ...TABLE, 100: { ...TABLE[100], tpgid: 999 } };
  assert.equal(isForeground({ pid: 100 }, 'darwin', fakePs(busy)), false);
  const replaced = { ...TABLE, 100: { ...TABLE[100], args: '/bin/zsh' } };
  assert.equal(isForeground({ pid: 100 }, 'linux', fakePs(replaced)), false);
  assert.equal(isForeground({ pid: 123 }, 'linux', fakePs(TABLE)), false);
});

test('on Windows, foreground means the process is still alive', () => {
  assert.equal(isForeground({ pid: process.pid }, 'win32'), true);
  assert.equal(isForeground({ pid: 2 ** 22 + 12345 }, 'win32'), false);
});
