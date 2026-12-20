'use strict';

const childProcess = require('node:child_process');

const MAX_DEPTH = 12;

function execText(cmd, args) {
  return childProcess.execFileSync(cmd, args, {
    encoding: 'utf8',
    timeout: 8000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

/** Tell whether a command line is Claude Code (native binary or npm package). */
function looksLikeClaude(commandLine) {
  const text = String(commandLine || '').trim();
  const program = text.split(/\s+/)[0] || '';
  const base = program.split(/[\\/]/).pop().toLowerCase();
  return base === 'claude'
    || base === 'claude.exe'
    || /[\\/]claude[\\/]versions[\\/]/.test(program)
    || text.includes('@anthropic-ai/claude-code');
}

/** Read one process with `ps` (Linux and macOS). */
function readUnixProcess(pid, exec) {
  const line = exec('ps', ['-o', 'ppid=,pgid=,tpgid=,tty=,args=', '-p', String(pid)]).trim();
  const match = line.match(/^(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(.*)$/);
  if (!match) return null;
  return { pid, ppid: Number(match[1]), pgid: Number(match[2]), tpgid: Number(match[3]), tty: match[4], args: match[5] };
}

const WINDOWS_WALK = [
  '$p = [int]$args[0]',
  'for ($i = 0; $i -lt 12; $i++) {',
  '  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$p"',
  '  if (-not $proc) { break }',
  "  if ($proc.Name -ieq 'claude.exe' -or $proc.CommandLine -match '@anthropic-ai[\\\\/]claude-code') { $proc.ProcessId; exit }",
  '  $p = $proc.ParentProcessId',
  '}',
].join('\n');

/**
 * Find the Claude Code process this hook runs under, by walking up the process tree.
 * Returns `{ pid, pgid, tty }` (pgid and tty are null on Windows), or null.
 */
function findClaudeProcess({ startPid = process.pid, platform = process.platform, exec = execText } = {}) {
  try {
    if (platform === 'win32') {
      const output = exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `& {${WINDOWS_WALK}} ${Number(startPid)}`]);
      const pid = Number(String(output).trim());
      return Number.isInteger(pid) && pid > 0 ? { pid, pgid: null, tty: null } : null;
    }
    let pid = startPid;
    for (let depth = 0; depth < MAX_DEPTH && pid > 1; depth++) {
      const info = readUnixProcess(pid, exec);
      if (!info) return null;
      if (looksLikeClaude(info.args)) return { pid: info.pid, pgid: info.pgid, tty: info.tty === '?' ? null : info.tty };
      pid = info.ppid;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Tell whether Claude Code still owns its terminal, so typed text reaches it and never a shell.
 * Unix: the process still runs Claude Code and its group is the terminal's foreground group.
 * Windows: the process is still alive (the text goes to its own console).
 */
function isForeground(claude, platform = process.platform, exec = execText) {
  if (!claude || !Number.isInteger(claude.pid)) return false;
  try {
    if (platform === 'win32') {
      process.kill(claude.pid, 0);
      return true;
    }
    const info = readUnixProcess(claude.pid, exec);
    return Boolean(info && looksLikeClaude(info.args) && info.tpgid > 0 && info.tpgid === info.pgid);
  } catch {
    return false;
  }
}

module.exports = { looksLikeClaude, findClaudeProcess, isForeground };
