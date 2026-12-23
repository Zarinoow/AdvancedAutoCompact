'use strict';

const { isWithinWorkHours } = require('./workhours');

const WINDOWS = [
  { name: 'five_hour', key: 'fiveHour', threshold: 'fiveHourThreshold' },
  { name: 'seven_day', key: 'sevenDay', threshold: 'weeklyThreshold' },
];

/** Another session frozen more recently than this is still waiting for its compaction. */
const FREEZE_GUARD_SECONDS = 6 * 3600;

const FROZEN_PHASES = new Set(['frozen']);

function result(action, reason, hotWindows = [], resumeAt = null) {
  return { action, reason, hotWindows, resumeAt };
}

/** Return the usage windows that reached their threshold and have not reset yet. */
function findHotWindows(config, limits, now) {
  return WINDOWS.filter(({ key, threshold }) => {
    const window = limits[key];
    return window
      && Number.isFinite(window.usedPercentage)
      && Number.isFinite(window.resetsAt)
      && window.resetsAt > now
      && window.usedPercentage >= config[threshold];
  });
}

function anotherSessionAwaitsCompaction(session, otherSessions, now) {
  return otherSessions.some((other) => other
    && other.sessionId !== session.sessionId
    && FROZEN_PHASES.has(other.phase)
    && other.freezeAction !== 'hold'
    && Number.isFinite(other.frozenAt)
    && now - other.frozenAt < FREEZE_GUARD_SECONDS);
}

/**
 * Decide what to do with a session given the latest usage reading.
 * Pure function: every input is passed in, `now` is in epoch seconds.
 *
 * - `compact`: freeze the session and compact it while the cache is warm.
 * - `wait`: the limit resets before the cache expires, inside work hours: keep going.
 * - `hold`: freeze without compacting, to keep the budget for another session's compaction.
 * - `none`: nothing to do.
 */
function decide({ config, limits, session, otherSessions = [], now }) {
  if (!config.enabled) return result('none', 'disabled');
  if (!limits) return result('none', 'no-rate-limits');
  if (!session) return result('none', 'no-session-reading');
  if (!Number.isFinite(limits.observedAt) || now - limits.observedAt > config.maxReadingAgeMinutes * 60) {
    return result('none', 'stale-rate-limits');
  }

  const hot = findHotWindows(config, limits, now);
  if (hot.length === 0) return result('none', 'below-thresholds');

  const hotWindows = hot.map((w) => w.name);
  const resumeAt = Math.max(...hot.map((w) => limits[w.key].resetsAt));
  const guarded = config.guardOtherSessions && anotherSessionAwaitsCompaction(session, otherSessions, now);

  const contextTokens = Number.isFinite(session.contextTokens) ? session.contextTokens : 0;
  if (contextTokens < config.minContextTokens) {
    return guarded
      ? result('hold', 'small-context-but-another-session-awaits-compaction', hotWindows, resumeAt)
      : result('none', 'context-below-minimum', hotWindows, resumeAt);
  }

  const cacheExpiresAt = Number.isFinite(session.cacheExpiresAt) ? session.cacheExpiresAt : 0;
  const warmResume = resumeAt + config.cacheMarginMinutes * 60 <= cacheExpiresAt;
  if (warmResume && isWithinWorkHours(new Date(resumeAt * 1000), config.workHours)) {
    return guarded
      ? result('hold', 'warm-resume-but-another-session-awaits-compaction', hotWindows, resumeAt)
      : result('wait', 'warm-resume-possible', hotWindows, resumeAt);
  }

  return result('compact', warmResume ? 'reset-outside-work-hours' : 'cache-expires-before-reset', hotWindows, resumeAt);
}

module.exports = { decide, findHotWindows };
