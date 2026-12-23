'use strict';

const fs = require('node:fs');
const store = require('./store');
const { isWithinWorkHours } = require('./workhours');

// hooks/driver.ts beats every 20 seconds.
const HEARTBEAT_TTL_SECONDS = 60;

const DUE_KEYS = { compact: 'compactDueAt', resume: 'resumeDueAt' };

function driverFiles(paths, sessionId) {
  return {
    sessionFile: store.sessionFile(paths, sessionId),
    heartbeatFile: store.sessionFile(paths, sessionId, 'alive'),
  };
}

/** Whether the hooks module can compact and prompt this session itself. */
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
  if (!config.enabled) return 'disabled';
  if (label === 'compact') return null;
  if (!config.autoResume) return 'disabled';
  if (session.turn === 'user') return 'turn-in-progress';
  // The computer may wake up long after the reset.
  return isWithinWorkHours(new Date(now * 1000), config.workHours) ? null : 'outside-work-hours';
}

/**
 * Take a due job off the session, so that it runs once. `since` is when the module
 * started watching the session: an older job was missed while it was closed.
 */
function takeJob(ctx, sessionId, label, since) {
  const key = DUE_KEYS[label];
  let isDue = false;
  let reason = null;
  store.updateSession(ctx.paths, sessionId, (session) => {
    isDue = Number.isFinite(session[key]) && session[key] <= ctx.now;
    if (!isDue) return {};
    reason = dropReason(ctx, session, label, since);
    return { [key]: null };
  });
  if (reason) store.appendLog(ctx.paths, { sessionId, label, action: 'plugin-job-dropped', reason });
  if (!isDue || reason) return { isTaken: false };
  return label === 'resume' ? { isTaken: true, text: ctx.config.resumePrompt } : { isTaken: true };
}

module.exports = { DUE_KEYS, driverFiles, isDriven, takeJob };
