'use strict';

// The settings `/aac` can change: how each one is named, parsed, shown and offered in the menu.

const { DEFAULT_CONFIG, loadConfig } = require('./config');
const { readJson, writeJsonAtomic } = require('./store');
const { TERMINAL_KINDS } = require('./terminals');

const MAX_CONTEXT_TOKENS = 1_000_000;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_WORDS = [
  ['sun', 'sunday', 'dim', 'dimanche'],
  ['mon', 'monday', 'lun', 'lundi'],
  ['tue', 'tuesday', 'mar', 'mardi'],
  ['wed', 'wednesday', 'mer', 'mercredi'],
  ['thu', 'thursday', 'jeu', 'jeudi'],
  ['fri', 'friday', 'ven', 'vendredi'],
  ['sat', 'saturday', 'sam', 'samedi'],
];
const DAY_PRESETS = [
  [0, 1, 2, 3, 4, 5, 6],
  [1, 2, 3, 4, 5],
  [1, 2, 3, 4, 5, 6],
];

const SETTINGS = [
  { name: 'enabled', aliases: ['enable'], path: ['enabled'], help: 'Turns the plugin on or off.', label: 'Plugin enabled', kind: 'bool' },
  { name: 'dry-run', aliases: ['dryrun'], path: ['dryRun'], help: 'Logs decisions without freezing or compacting.', label: 'Dry run (log only)', kind: 'bool' },
  {
    name: 'context', aliases: ['min-context'], path: ['minContextTokens'], help: 'No compaction below this context size: small sessions are cheap to resume.', label: 'Minimum context', kind: 'tokens',
    min: 0, max: MAX_CONTEXT_TOKENS, step: 10_000, bigStep: 100_000,
  },
  { name: '5h', aliases: ['five-hour'], path: ['fiveHourThreshold'], help: 'Compact once the 5-hour window reaches this percentage.', label: '5-hour threshold', kind: 'int', unit: '%', min: 1, max: 100, step: 1, bigStep: 5 },
  { name: 'weekly', aliases: ['week'], path: ['weeklyThreshold'], help: 'Compact once the weekly window reaches this percentage.', label: 'Weekly threshold', kind: 'int', unit: '%', min: 1, max: 100, step: 1, bigStep: 5 },
  { name: 'work-start', aliases: ['start'], path: ['workHours', 'start'], help: 'Start of your working hours (local time).', label: 'Work hours start', kind: 'time', step: 30, bigStep: 120 },
  { name: 'work-end', aliases: ['end'], path: ['workHours', 'end'], help: 'End of your working hours; before the start means it crosses midnight.', label: 'Work hours end', kind: 'time', step: 30, bigStep: 120 },
  { name: 'work-days', aliases: ['days'], path: ['workHours', 'days'], help: 'Days your working hours apply to.', label: 'Work days', kind: 'days' },
  { name: 'auto-resume', aliases: ['resume'], path: ['autoResume'], help: 'Type the resume prompt after the limit resets (supported terminals).', label: 'Auto resume', kind: 'bool' },
  { name: 'resume-delay', aliases: [], path: ['resumeDelayMinutes'], help: 'Minutes after the reset before resuming.', label: 'Resume delay', kind: 'int', unit: 'min', min: 0, max: 60, step: 1, bigStep: 5 },
  { name: 'resume-prompt', aliases: ['prompt'], path: ['resumePrompt'], help: 'Text typed to resume. Change it with /aac resume-prompt <text>.', label: 'Resume prompt', kind: 'text' },
  { name: 'terminal', aliases: ['injector'], path: ['injector'], help: 'Terminal to type into; auto detects it.', label: 'Terminal', kind: 'enum', options: ['auto', ...TERMINAL_KINDS, 'none'] },
  { name: 'inject-delay', aliases: [], path: ['injectDelaySeconds'], help: 'Seconds before typing /compact.', label: 'Delay before /compact', kind: 'int', unit: 's', min: 0, max: 60, step: 1, bigStep: 5 },
  { name: 'cache-margin', aliases: [], path: ['cacheMarginMinutes'], help: 'Required margin between the reset and the cache expiry.', label: 'Cache margin', kind: 'int', unit: 'min', min: 0, max: 60, step: 1, bigStep: 5 },
  { name: 'reading-age', aliases: [], path: ['maxReadingAgeMinutes'], help: 'Ignore usage readings older than this.', label: 'Max reading age', kind: 'int', unit: 'min', min: 1, max: 120, step: 1, bigStep: 10 },
  { name: 'summary', aliases: ['summary-instructions'], path: ['summaryInstructions'], help: 'Add summary instructions to the plugin\'s own compactions.', label: 'Summary instructions', kind: 'bool' },
  { name: 'guard-others', aliases: ['guard'], path: ['guardOtherSessions'], help: 'While one session waits for its compaction, stop other sessions at the threshold too.', label: 'Guard other sessions', kind: 'bool' },
];

function findSetting(name) {
  const wanted = String(name || '').trim().toLowerCase();
  return SETTINGS.find((s) => s.name === wanted || s.aliases.includes(wanted)) || null;
}

function getPath(object, path) {
  return path.reduce((value, key) => (value && typeof value === 'object' ? value[key] : undefined), object);
}

/* ---------- parsing: raw text -> { value } or { error } ---------- */

function parseBool(raw) {
  const word = raw.trim().toLowerCase();
  if (['on', 'true', 'yes', 'y', '1', 'enable', 'enabled', 'oui'].includes(word)) return { value: true };
  if (['off', 'false', 'no', 'n', '0', 'disable', 'disabled', 'non'].includes(word)) return { value: false };
  return { error: `expected on or off, got "${raw}"` };
}

/**
 * Read a token count. A bare number up to 1000 counts in thousands (`300` is 300k),
 * a larger one in tokens (`300000`); `k` and `m` suffixes are understood.
 */
function parseTokens(raw) {
  const text = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]/g, '')
    .replace(/tokens?$/, '')
    .replace(/[.,](?=\d{3}(?!\d))/g, '')
    .replace(',', '.');
  const match = /^(\d+(?:\.\d+)?)([km])?$/.exec(text);
  if (!match) return { error: `expected a token count such as 300, 300k or 300000, got "${raw}"` };
  const number = Number(match[1]);
  const multiplier = match[2] === 'm' ? 1_000_000 : match[2] === 'k' || number <= 1000 ? 1000 : 1;
  const value = Math.round(number * multiplier);
  if (value > MAX_CONTEXT_TOKENS) return { error: `at most ${formatTokens(MAX_CONTEXT_TOKENS)} tokens` };
  return { value };
}

function parseInteger(raw, setting) {
  const match = /^(\d+)\s*(%|s|sec|secs|seconds?|m|min|mins|minutes?)?$/i.exec(raw.trim());
  if (!match) return { error: `expected a whole number, got "${raw}"` };
  const value = Number(match[1]);
  if (value < setting.min || value > setting.max) {
    const unit = !setting.unit ? '' : setting.unit === '%' ? '%' : ` ${setting.unit}`;
    return { error: `between ${setting.min}${unit} and ${setting.max}${unit}` };
  }
  return { value };
}

function parseTime(raw) {
  const match = /^(\d{1,2})(?:[:h](\d{2})?)?$/i.exec(raw.trim());
  if (!match) return { error: `expected a time such as 08:00 or 8h30, got "${raw}"` };
  const hours = Number(match[1]);
  const minutes = Number(match[2] || 0);
  if (hours > 23 || minutes > 59) return { error: `"${raw}" is not a time of day` };
  return { value: `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}` };
}

function parseDay(word) {
  if (/^[0-6]$/.test(word)) return Number(word);
  const index = DAY_WORDS.findIndex((words) => words.includes(word));
  return index === -1 ? null : index;
}

/** Read days as `all`, `weekdays`, names (`mon,tue`), numbers (`1,2`, 0 = Sunday) or ranges (`mon-fri`). */
function parseDays(raw) {
  const text = raw.trim().toLowerCase();
  if (['all', 'every', 'everyday', 'every-day', '*', 'tous'].includes(text)) return { value: [...DAY_PRESETS[0]] };
  if (['weekdays', 'week', 'semaine'].includes(text)) return { value: [...DAY_PRESETS[1]] };
  const days = new Set();
  for (const part of text.split(/[\s,]+/).filter(Boolean)) {
    const [from, to, extra] = part.split('-');
    const start = parseDay(from);
    const end = to === undefined ? start : parseDay(to);
    if (start === null || end === null || extra !== undefined) return { error: `unknown day "${part}"` };
    for (let day = start; ; day = (day + 1) % 7) {
      days.add(day);
      if (day === end) break;
    }
  }
  if (days.size === 0) return { error: 'expected at least one day' };
  return { value: [...days].sort((a, b) => a - b) };
}

function parseValue(setting, raw) {
  const text = String(raw ?? '');
  switch (setting.kind) {
    case 'bool':
      return parseBool(text);
    case 'tokens':
      return parseTokens(text);
    case 'int':
      return parseInteger(text, setting);
    case 'time':
      return parseTime(text);
    case 'days':
      return parseDays(text);
    case 'enum':
      return setting.options.includes(text.trim().toLowerCase())
        ? { value: text.trim().toLowerCase() }
        : { error: `one of ${setting.options.join(', ')}` };
    case 'text':
      return text.trim() ? { value: text.trim() } : { error: 'expected some text' };
    default:
      return { error: 'unknown setting kind' };
  }
}

/* ---------- formatting ---------- */

function formatTokens(tokens) {
  if (tokens >= 1_000_000 && tokens % 1_000_000 === 0) return `${tokens / 1_000_000}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 100) / 10}k`;
  return String(tokens);
}

function formatDays(days) {
  const key = days.join(',');
  if (key === DAY_PRESETS[0].join(',')) return 'every day';
  if (key === DAY_PRESETS[1].join(',')) return 'Mon-Fri';
  if (key === DAY_PRESETS[2].join(',')) return 'Mon-Sat';
  return days.map((d) => DAY_NAMES[d]).join(', ');
}

function formatValue(setting, value) {
  switch (setting.kind) {
    case 'bool':
      return value ? 'on' : 'off';
    case 'tokens':
      return `${formatTokens(value)} tokens`;
    case 'int':
      return setting.unit === '%' ? `${value}%` : `${value}${setting.unit ? ` ${setting.unit}` : ''}`;
    case 'days':
      return formatDays(value);
    default:
      return String(value);
  }
}

/** The value as text `parseValue` reads back. */
function rawValue(setting, value) {
  if (setting.kind === 'bool') return value ? 'on' : 'off';
  if (setting.kind === 'days') return value.join(',');
  return String(value);
}

/* ---------- menu choices ---------- */

function minutesOf(time) {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

function timeOf(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Every value the menu offers for `setting`, the current one included, in order. */
function choiceValues(setting, current) {
  let values;
  switch (setting.kind) {
    case 'bool':
      return [false, true];
    case 'enum':
      return [...setting.options];
    case 'text':
      return null;
    case 'days':
      values = DAY_PRESETS.map((days) => [...days]);
      if (!values.some((days) => days.join(',') === current.join(','))) values.push([...current]);
      return values;
    case 'time': {
      values = [];
      for (let minutes = 0; minutes < 24 * 60; minutes += setting.step) values.push(minutes);
      const now = minutesOf(current);
      if (!values.includes(now)) values.push(now);
      return values.sort((a, b) => a - b).map(timeOf);
    }
    default: {
      values = [];
      for (let value = setting.min; value <= setting.max; value += setting.step) values.push(value);
      if (Number.isFinite(current) && !values.includes(current)) values.push(current);
      return values.sort((a, b) => a - b);
    }
  }
}

/** Describe every setting with its current value and choices, for the `/aac` menu. */
function describeSettings(config) {
  return SETTINGS.map((setting) => {
    const value = getPath(config, setting.path);
    const values = choiceValues(setting, value);
    const bigStep = setting.bigStep ? Math.max(1, Math.round(setting.bigStep / setting.step)) : 1;
    return {
      name: setting.name,
      aliases: setting.aliases,
      label: setting.label,
      help: setting.help,
      kind: setting.kind,
      value: rawValue(setting, value),
      display: formatValue(setting, value),
      isSlider: ['tokens', 'int', 'time'].includes(setting.kind),
      bigStep,
      choices: values && values.map((choice) => ({ value: rawValue(setting, choice), label: formatValue(setting, choice) })),
    };
  });
}

/* ---------- writing ---------- */

function readUserConfig(paths) {
  const user = readJson(paths.configFile, {});
  return user && typeof user === 'object' && !Array.isArray(user) ? user : {};
}

function setPath(object, path, value) {
  let target = object;
  for (const key of path.slice(0, -1)) {
    if (!target[key] || typeof target[key] !== 'object' || Array.isArray(target[key])) target[key] = {};
    target = target[key];
  }
  target[path[path.length - 1]] = value;
}

/** Write each `{ setting, value }` into the config file, keeping every other key. */
function applyValues(paths, entries) {
  const user = readUserConfig(paths);
  for (const { setting, value } of entries) setPath(user, setting.path, value);
  writeJsonAtomic(paths.configFile, user);
  return loadConfig(paths);
}

/** Put one setting, or with no setting all of them, back to the default. */
function resetValues(paths, setting) {
  if (setting) return applyValues(paths, [{ setting, value: getPath(DEFAULT_CONFIG, setting.path) }]);
  const user = readUserConfig(paths);
  const kept = user.chainStatusLine === undefined ? {} : { chainStatusLine: user.chainStatusLine };
  writeJsonAtomic(paths.configFile, { ...JSON.parse(JSON.stringify(DEFAULT_CONFIG)), ...kept });
  return loadConfig(paths);
}

module.exports = {
  SETTINGS,
  findSetting,
  getPath,
  parseValue,
  parseTokens,
  parseDays,
  formatValue,
  formatTokens,
  describeSettings,
  applyValues,
  resetValues,
};
