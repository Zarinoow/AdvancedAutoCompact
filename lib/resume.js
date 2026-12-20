'use strict';

const childProcess = require('node:child_process');
const path = require('node:path');

const WAITER_SCRIPT = path.join(__dirname, '..', 'scripts', 'resume-waiter.js');

function execText(cmd, args) {
  return childProcess.execFileSync(cmd, args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
}

function looksLikeClaude(cmdline) {
  const program = Array.isArray(cmdline) && cmdline.length > 0 ? String(cmdline[0]) : '';
  return path.basename(program) === 'claude' || program.includes(`${path.sep}claude${path.sep}versions${path.sep}`);
}

function findKittyWindow(listing, id) {
  for (const osWindow of listing) {
    for (const tab of osWindow.tabs || []) {
      for (const window of tab.windows || []) {
        if (String(window.id) === String(id)) return window;
      }
    }
  }
  return null;
}

/**
 * Tell whether Claude Code still runs in the foreground of the target terminal,
 * so that typed text reaches Claude and never a shell.
 */
function isClaudeForeground(injector, exec = execText) {
  try {
    if (injector.kind === 'tmux') {
      return exec('tmux', ['display-message', '-p', '-t', injector.target, '#{pane_current_command}']).trim() === 'claude';
    }
    if (injector.kind === 'kitty') {
      const args = ['@', ...(injector.socket ? ['--to', injector.socket] : []), 'ls', '--match', `id:${injector.target}`];
      const window = findKittyWindow(JSON.parse(exec('kitty', args)), injector.target);
      return Boolean(window && (window.foreground_processes || []).some((proc) => looksLikeClaude(proc.cmdline)));
    }
  } catch {
    return false;
  }
  return false;
}

/** The resume is skipped when the user already came back and typed something. */
function shouldResume(session, scheduledAt) {
  return !(session && Number.isFinite(session.lastUserPromptAt) && session.lastUserPromptAt > scheduledAt);
}

/**
 * Start a detached waiter that types the resume prompt once the limit has reset.
 * `job` = { at, injector, text, sessionId, scheduledAt } (epoch seconds).
 */
function scheduleResume(job, env, spawnFn = childProcess.spawn) {
  const child = spawnFn(process.execPath, [WAITER_SCRIPT, JSON.stringify(job)], { detached: true, stdio: 'ignore', env });
  if (child && typeof child.unref === 'function') child.unref();
}

module.exports = { isClaudeForeground, shouldResume, scheduleResume };
