'use strict';

// The settings `/aac` can change: how each one is named, parsed, shown and offered in the menu.

const fs = require('node:fs');
const { DEFAULT_CONFIG, MIN_CONTEXT_TOKENS, loadConfig } = require('./config');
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

const GROUPS = [
  { name: 'general', aliases: [], label: 'General' },
  { name: 'limits', aliases: ['thresholds', 'threshold'], label: 'Usage limits' },
  { name: 'work', aliases: ['work-hours', 'hours'], label: 'Work hours' },
  { name: 'resume', aliases: [], label: 'Auto resume' },
  { name: 'compaction', aliases: ['compact'], label: 'Compaction' },
  { name: 'advanced', aliases: [], label: 'Advanced' },
];

const SETTINGS = [
  { group: 'general', name: 'enabled', aliases: ['enable'], path: ['enabled'], label: 'Plugin enabled', kind: 'bool', help: 'Turns the plugin on or off.' },
  { group: 'general', name: 'dry-run', aliases: ['dryrun'], path: ['dryRun'], label: 'Dry run (log only)', kind: 'bool', help: 'Logs decisions without freezing or compacting.' },
  {
    group: 'general', name: 'context', aliases: ['min-context'], path: ['minContextTokens'], label: 'Minimum context', kind: 'tokens',
    min: MIN_CONTEXT_TOKENS, max: MAX_CONTEXT_TOKENS, step: 10_000, bigStep: 100_000,
    help: 'No compaction below this context size (50k at least): small sessions are cheap to resume.',
  },
  {
    group: 'limits', name: '5h', aliases: ['five-hour'], path: ['fiveHourThreshold'], label: '5-hour threshold', kind: 'int', unit: '%',
    min: 1, max: 100, step: 1, bigStep: 5, help: 'Compact once the 5-hour window reaches this percentage.',
  },
  {
    group: 'limits', name: 'weekly', aliases: ['week'], path: ['weeklyThreshold'], label: 'Weekly threshold', kind: 'int', unit: '%',
    min: 1, max: 100, step: 1, bigStep: 5, help: 'Compact once the weekly window reaches this percentage.',
  },
  {
    group: 'work', name: 'work-start', aliases: ['start'], path: ['workHours', 'start'], label: 'Work start', kind: 'time',
    step: 30, bigStep: 120, help: 'Start of your working hours (local time). Same as the end: the whole day.',
  },
  {
    group: 'work', name: 'work-end', aliases: ['end'], path: ['workHours', 'end'], label: 'Work end', kind: 'time',
    step: 30, bigStep: 120, help: 'End of your working hours; before the start means the range crosses midnight.',
  },
  { group: 'work', name: 'work-days', aliases: ['days'], path: ['workHours', 'days'], label: 'Work days', kind: 'days', help: 'Days your working hours apply to.' },
  {
    group: 'resume', name: 'auto-resume', aliases: [], path: ['autoResume'], label: 'Auto resume', kind: 'bool',
    help: 'Type the resume prompt after the limit resets (supported terminals).',
  },
  {
    group: 'resume', name: 'resume-delay', aliases: [], path: ['resumeDelayMinutes'], label: 'Resume delay', kind: 'int', unit: 'min',
    min: 0, max: 60, step: 1, bigStep: 5, help: 'Minutes after the reset before resuming.',
  },
  {
    group: 'resume', name: 'resume-prompt', aliases: ['prompt'], path: ['resumePrompt'], label: 'Resume prompt', kind: 'text',
    help: 'Text typed to resume. Change it with /aac resume-prompt <text>.',
  },
  {
    group: 'compaction', name: 'terminal', aliases: ['injector'], path: ['injector'], label: 'Terminal', kind: 'enum',
    options: ['auto', ...TERMINAL_KINDS, 'none'], help: 'Terminal to type into; auto detects it, none never types.',
  },
  {
    group: 'compaction', name: 'inject-delay', aliases: [], path: ['injectDelaySeconds'], label: 'Delay before /compact', kind: 'int', unit: 's',
    min: 0, max: 60, step: 1, bigStep: 5, help: 'Seconds between the freeze and typing /compact.',
  },
  {
    group: 'compaction', name: 'summary', aliases: ['summary-instructions'], path: ['summaryInstructions'], label: 'Summary instructions', kind: 'bool',
    help: "Add summary instructions to the plugin's own compactions.",
  },
  {
    group: 'advanced', name: 'cache-margin', aliases: [], path: ['cacheMarginMinutes'], label: 'Cache margin', kind: 'int', unit: 'min',
    min: 0, max: 60, step: 1, bigStep: 5, help: 'Required margin between the reset and the cache expiry.',
  },
  {
    group: 'advanced', name: 'reading-age', aliases: [], path: ['maxReadingAgeMinutes'], label: 'Max reading age', kind: 'int', unit: 'min',
    min: 1, max: 120, step: 1, bigStep: 10, help: 'Ignore usage readings older than this.',
  },
  {
    group: 'advanced', name: 'guard-others', aliases: ['guard'], path: ['guardOtherSessions'], label: 'Guard other sessions', kind: 'bool',
    help: 'While one session waits for its compaction, stop other sessions at the threshold too.',
  },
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
 * a larger one in tokens (`300000`); `k` and `m` suffixes are understood, and a
 * `tokens` suffix makes it an exact count (`500 tokens`).
 */
function parseTokens(raw) {
  const compact = raw.trim().toLowerCase().replace(/[\s_]/g, '');
  const isExact = /tokens?$/.test(compact);
  const text = compact
    .replace(/tokens?$/, '')
    .replace(/[.,](?=\d{3}(?!\d))/g, '')
    .replace(',', '.');
  const match = /^(\d+(?:\.\d+)?)([km])?$/.exec(text);
  if (!match) return { error: `expected a token count such as 300, 300k or 300000, got "${raw}"` };
  const number = Number(match[1]);
  const multiplier = match[2] === 'm' ? 1_000_000 : match[2] === 'k' || (number <= 1000 && !isExact) ? 1000 : 1;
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
    case 'tokens': {
      const parsed = parseTokens(text);
      if (parsed.error || parsed.value >= setting.min) return parsed;
      return { value: setting.min, note: `raised to the ${formatTokens(setting.min)}-token minimum` };
    }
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

/** `8:00` as `08:00`, the way the menu's choices spell times. */
function normalizeTime(time) {
  const [hours, minutes] = String(time).split(':');
  return `${hours.padStart(2, '0')}:${minutes}`;
}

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
    case 'time':
      return normalizeTime(value);
    default:
      return String(value);
  }
}

/** The value as text `parseValue` reads back. */
function rawValue(setting, value) {
  if (setting.kind === 'bool') return value ? 'on' : 'off';
  if (setting.kind === 'days') return value.join(',');
  if (setting.kind === 'time') return normalizeTime(value);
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
      group: setting.group,
      groupLabel: GROUPS.find((g) => g.name === setting.group).label,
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

/* ---------- groups: several settings in one command ---------- */

function findGroup(name) {
  const wanted = String(name || '').trim().toLowerCase();
  return GROUPS.find((g) => g.name === wanted || g.aliases.includes(wanted)) || null;
}

function settingsOf(group) {
  return SETTINGS.filter((s) => s.group === group.name);
}

const entry = (name, value) => ({ setting: findSetting(name), value });

/** `8h-23h`, `08:00-17:30`, `22h-2h`: a token is a time range when it holds a digit and `h` or `:`. */
function parseTimeRange(token) {
  if (!/\d/.test(token) || !/[h:]/.test(token)) return null;
  const parts = token.split('-');
  if (parts.length !== 2) return { error: `"${token}" is not a time range such as 8h-23h` };
  const start = parseTime(parts[0]);
  const end = parseTime(parts[1]);
  if (start.error || end.error) return { error: start.error || end.error };
  return { start: start.value, end: end.value };
}

/** `/aac work 8h-23h mon-fri`, `/aac work 9:00-18:00`, `/aac work weekdays`, `/aac work always`. */
function parseWork(args) {
  const text = args.join(' ').trim().toLowerCase().replace(/[–—]/g, '-');
  if (!text) return { error: 'expected hours and/or days, such as 8h-23h mon-fri' };
  if (['always', '24/7', 'anytime', 'toujours'].includes(text)) {
    return { entries: [entry('work-start', '00:00'), entry('work-end', '00:00'), entry('work-days', [...DAY_PRESETS[0]])] };
  }
  const entries = [];
  const dayWords = [];
  for (const token of text.split(/\s+/)) {
    const range = parseTimeRange(token);
    if (range && range.error) return range;
    if (range) entries.push(entry('work-start', range.start), entry('work-end', range.end));
    else dayWords.push(token);
  }
  if (dayWords.length > 0) {
    const days = parseDays(dayWords.join(' '));
    if (days.error) return { error: `${days.error} (hours need h or :, such as 8h-23h)` };
    entries.push(entry('work-days', days.value));
  }
  return { entries };
}

/** `/aac limits 95 98`: the 5-hour threshold, then optionally the weekly one. */
function parseLimits(args) {
  if (args.length === 0 || args.length > 2) return { error: 'expected the 5-hour threshold and optionally the weekly one, such as 95 98' };
  const entries = [];
  for (const [index, name] of ['5h', 'weekly'].entries()) {
    if (args[index] === undefined) continue;
    const parsed = parseValue(findSetting(name), args[index]);
    if (parsed.error) return { error: `${findSetting(name).label}: ${parsed.error}` };
    entries.push(entry(name, parsed.value));
  }
  return { entries };
}

/** `/aac resume on 5`, `/aac resume off`, `/aac resume 10`: on or off, and the delay in minutes. */
function parseResume(args) {
  if (args.length === 0) return { error: 'expected on, off and/or a delay in minutes, such as on 5' };
  const entries = [];
  for (const token of args) {
    const toggle = parseBool(token);
    const delay = parseInteger(token, findSetting('resume-delay'));
    if (!toggle.error && !/^\d/.test(token)) entries.push(entry('auto-resume', toggle.value));
    else if (!delay.error) entries.push(entry('resume-delay', delay.value));
    else return { error: `expected on, off or a delay in minutes (0-60), got "${token}"` };
  }
  return { entries };
}

const GROUP_PARSERS = { work: parseWork, limits: parseLimits, resume: parseResume };

/** Read a group command's arguments into `{ entries }`, or `{ error }`. */
function parseGroup(group, args) {
  const parser = GROUP_PARSERS[group.name];
  if (!parser) return { error: `set its settings one by one: ${settingsOf(group).map((s) => `/aac ${s.name}`).join(', ')}` };
  return parser(args);
}

/** One line summing up a group's values. */
function formatGroup(group, config) {
  const value = (name) => getPath(config, findSetting(name).path);
  const show = (name) => formatValue(findSetting(name), value(name));
  switch (group.name) {
    case 'work': {
      const hours = value('work-start') === value('work-end') ? 'all day' : `${value('work-start')}-${value('work-end')}`;
      return `${hours}, ${show('work-days')}`;
    }
    case 'limits':
      return `5-hour ${show('5h')}, weekly ${show('weekly')}`;
    case 'resume':
      return value('auto-resume') ? `on, ${show('resume-delay')} after the reset` : 'off';
    default:
      return settingsOf(group).map((s) => `${s.label} ${show(s.name)}`).join(', ');
  }
}

function describeGroups() {
  return GROUPS.map((group) => ({ ...group, settings: settingsOf(group).map((s) => s.name) }));
}

/* ---------- writing ---------- */

/** The config file as written, `{}` when absent; throws rather than lose a file that does not parse. */
function readUserConfig(paths) {
  if (!fs.existsSync(paths.configFile)) return {};
  const user = readJson(paths.configFile, undefined);
  if (!user || typeof user !== 'object' || Array.isArray(user)) {
    throw new Error(`Cannot parse ${paths.configFile}: fix the file first (or delete it), nothing was changed.`);
  }
  return user;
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
  GROUPS,
  findSetting,
  findGroup,
  settingsOf,
  parseGroup,
  formatGroup,
  describeGroups,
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
