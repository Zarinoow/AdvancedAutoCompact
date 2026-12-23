'use strict';

const childProcess = require('node:child_process');
const path = require('node:path');

const TYPER_SCRIPT = path.join(__dirname, '..', 'scripts', 'typer.js');

/**
 * Start a detached process that types `job.text` into the terminal at `job.at`.
 * `job` = { label, at, terminal, claude, text, sessionId, scheduledAt }.
 */
function scheduleTyper(job, env, spawnFn = childProcess.spawn) {
  const child = spawnFn(process.execPath, [TYPER_SCRIPT, JSON.stringify(job)], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env,
  });
  if (child && typeof child.unref === 'function') child.unref();
}

const SCHEDULE_KEYS = { compact: 'injectionScheduledAt', resume: 'resumeScheduledAt' };

/**
 * Why the typer must not type, or null when it may.
 * Typed text must reach Claude Code, never a shell, and only for the session's latest schedule.
 */
function skipReason(job, session, isForegroundFn) {
  if (!session || session[SCHEDULE_KEYS[job.label]] !== job.scheduledAt) return `${job.label}-cancelled`;
  if (job.label === 'resume' && session.turn) return 'turn-in-progress';
  if (!job.claude) return job.label === 'resume' ? 'claude-process-unknown' : null;
  return isForegroundFn(job.claude) ? null : 'claude-not-in-foreground';
}

module.exports = { scheduleTyper, skipReason };
