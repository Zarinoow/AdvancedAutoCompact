'use strict';

const { readJson } = require('./store');
const { TERMINAL_KINDS } = require('./terminals');

const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  dryRun: false,
  fiveHourThreshold: 98,
  weeklyThreshold: 99,
  minContextTokens: 250000,
  cacheMarginMinutes: 5,
  maxReadingAgeMinutes: 15,
  workHours: Object.freeze({ start: '08:00', end: '23:00', days: Object.freeze([0, 1, 2, 3, 4, 5, 6]) }),
  injector: 'auto',
  injectDelaySeconds: 3,
  autoResume: true,
  resumeDelayMinutes: 2,
  resumePrompt: 'The usage limit has reset. Continue the task you were working on.',
  summaryInstructions: true,
  guardOtherSessions: true,
  chainStatusLine: null,
});

/** Below this context size a compaction saves too little to be worth it: smaller values are raised to it. */
const MIN_CONTEXT_TOKENS = 50000;

const TIME_PATTERN = /^([01]?\d|2[0-3]):[0-5]\d$/;

/** Return `value` when it has the same kind as `fallback`, otherwise `fallback`. */
function pick(value, fallback, validate = () => true) {
  if (value === undefined) return fallback;
  if (fallback === null) return typeof value === 'string' || value === null ? value : fallback;
  if (Array.isArray(fallback)) return Array.isArray(value) && validate(value) ? [...value] : [...fallback];
  if (typeof value !== typeof fallback) return fallback;
  if (typeof value === 'number' && !Number.isFinite(value)) return fallback;
  return validate(value) ? value : fallback;
}

function mergeWorkHours(user, defaults) {
  const source = user && typeof user === 'object' && !Array.isArray(user) ? user : {};
  return {
    start: pick(source.start, defaults.start, (v) => TIME_PATTERN.test(v)),
    end: pick(source.end, defaults.end, (v) => TIME_PATTERN.test(v)),
    days: pick(source.days, defaults.days, (v) => v.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)),
  };
}

/** Load the user config and merge it over the defaults, dropping invalid values. */
function loadConfig(paths) {
  const user = readJson(paths.configFile, {});
  const source = user && typeof user === 'object' && !Array.isArray(user) ? user : {};
  const config = {};
  for (const [key, fallback] of Object.entries(DEFAULT_CONFIG)) {
    if (key === 'workHours') {
      config.workHours = mergeWorkHours(source.workHours, fallback);
    } else if (key === 'injector') {
      config.injector = pick(source.injector, fallback, (v) => ['auto', 'none', ...TERMINAL_KINDS].includes(v));
    } else if (key === 'minContextTokens') {
      config.minContextTokens = Math.max(MIN_CONTEXT_TOKENS, pick(source.minContextTokens, fallback));
    } else {
      config[key] = pick(source[key], fallback);
    }
  }
  return config;
}

module.exports = { DEFAULT_CONFIG, MIN_CONTEXT_TOKENS, loadConfig };
