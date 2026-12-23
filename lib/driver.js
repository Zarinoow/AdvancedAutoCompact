'use strict';

const fs = require('node:fs');
const store = require('./store');
const { DEFAULT_CONFIG } = require('./config');
const { isWithinWorkHours } = require('./workhours');

// hooks/driver.ts beats every 20 seconds.
const HEARTBEAT_TTL_SECONDS = 60;

const MAX_RESUME_FAILURES = 3;
const RESUME_RETRY_SECONDS = 30;

const DUE_KEYS = { compact: 'compactDueAt', resume: 'resumeDueAt' };

function isPluginAllowed(config) {
  return config.injector === 'auto' || config.injector === 'plugin';
}

function driverFiles(paths, sessionId) {
  return {
    sessionFile: store.sessionFile(paths, sessionId),
    heartbeatFile: store.sessionFile(paths, sessionId, 'alive'),
  };
}

function isDriven(paths, sessionId, now) {
  try {
    const beatAt = Number(fs.readFileSync(driverFiles(paths, sessionId).heartbeatFile, 'utf8'));
    return now - beatAt < HEARTBEAT_TTL_SECONDS;
  } catch {
    return false;
  }
}

function dropReason({ config, now }, session, label, since) {
  if (session[DUE_KEYS[label]] < since) return 'session-reopened';
  if (!config.enabled || config.dryRun || config.injector === 'none') return 'disabled';
  if (label === 'compact') return null;
  if (!config.autoResume) return 'disabled';
  if (session.turn === 'user') return 'turn-in-progress';
  // The computer may wake up long after the reset.
  return isWithinWorkHours(new Date(now * 1000), config.workHours) ? null : 'outside-work-hours';
}

function takeJob(ctx, sessionId, label, since) {
  const key = DUE_KEYS[label];
  let isDue = false;
  let reason = null;
  store.updateSession(ctx.paths, sessionId, (session) => {
    isDue = Number.isFinite(session[key]) && session[key] <= ctx.now;
    if (!isDue) return {};
    reason = dropReason(ctx, session, label, since);
    // A compaction can be refused: it stays due until it is settled.
    return reason || label === 'resume' ? { [key]: null } : {};
  });
  if (reason) store.appendLog(ctx.paths, { sessionId, label, action: 'plugin-job-dropped', reason });
  if (!isDue || reason) return { isTaken: false };
  if (label === 'compact') return { isTaken: true };
  return { isTaken: true, text: ctx.config.resumePrompt, fallback: DEFAULT_CONFIG.resumePrompt };
}

function failResume(ctx, sessionId, error) {
  let retryAt = null;
  store.updateSession(ctx.paths, sessionId, (session) => {
    const isUserBack = !Number.isFinite(session.resumeScheduledFor);
    if (isUserBack || Number.isFinite(session.resumeDueAt)) return {};
    const resumeFailures = (session.resumeFailures || 0) + 1;
    if (resumeFailures < MAX_RESUME_FAILURES) retryAt = ctx.now + RESUME_RETRY_SECONDS * 2 ** (resumeFailures - 1);
    return { resumeFailures, resumeDueAt: retryAt };
  });
  store.appendLog(ctx.paths, { sessionId, action: 'plugin-resume-failed', error, retryAt });
}

module.exports = { DUE_KEYS, driverFiles, failResume, isDriven, isPluginAllowed, takeJob };
