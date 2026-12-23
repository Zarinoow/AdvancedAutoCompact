'use strict';

const store = require('./store');

const TTL_SECONDS = { '5m': 300, '1h': 3600 };

function mapWindow(window) {
  if (!window || !Number.isFinite(window.used_percentage) || !Number.isFinite(window.resets_at)) return null;
  return { usedPercentage: window.used_percentage, resetsAt: window.resets_at };
}

function isSame(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function recordLimits(rateLimits, paths, sessionId, now) {
  const reported = { fiveHour: mapWindow(rateLimits.five_hour), sevenDay: mapWindow(rateLimits.seven_day) };
  const { observedAt, ...known } = store.readLimits(paths) || {};
  const keep = (window) => (window && window.resetsAt > now ? window : null);
  const windows = {
    fiveHour: reported.fiveHour || keep(known.fiveHour),
    sevenDay: reported.sevenDay || keep(known.sevenDay),
  };
  const previous = sessionId ? store.readSession(paths, sessionId) : null;
  // An idle session keeps repeating its last reading: whatever differs from it is newer.
  const isOld = observedAt && previous && isSame(previous.reportedLimits, reported) && !isSame(known, windows);
  if (!isOld) store.writeLimits(paths, { observedAt: now, ...windows });
  if (sessionId) store.updateSession(paths, sessionId, { reportedLimits: reported });
}

/**
 * Store what the status line receives: the account-wide usage windows and,
 * per session, the context size and when its prompt cache expires.
 * Only the status line gets this data; hooks read it back from disk.
 */
function recordStatus(input, paths, now) {
  const rateLimits = input.rate_limits;
  if (rateLimits && (rateLimits.five_hour || rateLimits.seven_day)) {
    recordLimits(rateLimits, paths, input.session_id, now);
  }

  if (!input.session_id) return;
  const contextWindow = input.context_window || {};
  const promptCache = input.prompt_cache || {};
  const ttl = promptCache.ttl || null;
  const cacheExpiresAt = Number.isFinite(promptCache.expires_at)
    ? promptCache.expires_at
    : now + (TTL_SECONDS[ttl] || TTL_SECONDS['5m']);

  store.updateSession(paths, input.session_id, {
    contextTokens: Number.isFinite(contextWindow.total_input_tokens) ? contextWindow.total_input_tokens : 0,
    cacheTtl: ttl,
    cacheExpiresAt,
    observedAt: now,
    model: input.model && input.model.id ? input.model.id : null,
  });
}

function percent(window) {
  return window && Number.isFinite(window.used_percentage) ? `${Math.round(window.used_percentage)}%` : null;
}

/** Status line text used when the user had no status line of their own. */
function renderDefaultLine(input, session) {
  if (session && session.phase === 'frozen') return 'AAC · paused';
  const parts = ['AAC'];
  const rateLimits = input.rate_limits || {};
  const fiveHour = percent(rateLimits.five_hour);
  const sevenDay = percent(rateLimits.seven_day);
  if (fiveHour) parts.push(`5h ${fiveHour}`);
  if (sevenDay) parts.push(`7d ${sevenDay}`);
  const tokens = input.context_window && input.context_window.total_input_tokens;
  if (Number.isFinite(tokens)) parts.push(`ctx ${Math.round(tokens / 1000)}k`);
  return parts.join(' · ');
}

module.exports = { recordStatus, renderDefaultLine };
