'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const settings = require('../lib/settings');
const { loadConfig, DEFAULT_CONFIG } = require('../lib/config');
const { makeTempPaths } = require('./helpers');

const setting = (name) => settings.findSetting(name);

test('every config key except chainStatusLine has a setting', () => {
  const covered = new Set(settings.SETTINGS.map((s) => s.path[0]));
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    if (key !== 'chainStatusLine') assert.ok(covered.has(key), key);
  }
});

test('a bare token count up to 1000 is read in thousands, a larger one in tokens', () => {
  assert.deepEqual(settings.parseTokens('300'), { value: 300_000 });
  assert.deepEqual(settings.parseTokens('300000'), { value: 300_000 });
  assert.deepEqual(settings.parseTokens('300k'), { value: 300_000 });
  assert.deepEqual(settings.parseTokens('300 000'), { value: 300_000 });
  assert.deepEqual(settings.parseTokens('300,000'), { value: 300_000 });
  assert.deepEqual(settings.parseTokens('0.5m'), { value: 500_000 });
  assert.deepEqual(settings.parseTokens('1000'), { value: 1_000_000 });
  assert.deepEqual(settings.parseTokens('0'), { value: 0 });
  assert.ok(settings.parseTokens('3M').error);
  assert.ok(settings.parseTokens('lots').error);
});

test('days, times, booleans and ranges are parsed and checked', () => {
  assert.deepEqual(settings.parseDays('mon-fri'), { value: [1, 2, 3, 4, 5] });
  assert.deepEqual(settings.parseDays('fri-mon'), { value: [0, 1, 5, 6] });
  assert.deepEqual(settings.parseDays('all'), { value: [0, 1, 2, 3, 4, 5, 6] });
  assert.deepEqual(settings.parseDays('lun, mer'), { value: [1, 3] });
  assert.ok(settings.parseDays('someday').error);
  assert.deepEqual(settings.parseValue(setting('start'), '8h30'), { value: '08:30' });
  assert.ok(settings.parseValue(setting('start'), '25:00').error);
  assert.deepEqual(settings.parseValue(setting('auto-resume'), 'off'), { value: false });
  assert.deepEqual(settings.parseValue(setting('5h'), '95%'), { value: 95 });
  assert.ok(settings.parseValue(setting('5h'), '101').error);
  assert.ok(settings.parseValue(setting('terminal'), 'xterm').error);
});

test('applyValues changes one key and keeps the rest of the file', () => {
  const paths = makeTempPaths();
  fs.writeFileSync(paths.configFile, JSON.stringify({ chainStatusLine: 'my-line.sh', workHours: { end: '22:00' } }));
  const config = settings.applyValues(paths, [
    { setting: setting('context'), value: 300_000 },
    { setting: setting('work-start'), value: '09:00' },
  ]);
  assert.equal(config.minContextTokens, 300_000);
  assert.deepEqual(JSON.parse(fs.readFileSync(paths.configFile, 'utf8')), {
    chainStatusLine: 'my-line.sh',
    workHours: { end: '22:00', start: '09:00' },
    minContextTokens: 300_000,
  });
});

test('resetValues restores defaults but keeps the chained status line', () => {
  const paths = makeTempPaths();
  fs.writeFileSync(paths.configFile, JSON.stringify({ chainStatusLine: 'my-line.sh', enabled: false, fiveHourThreshold: 90 }));
  settings.resetValues(paths, setting('5h'));
  assert.equal(loadConfig(paths).fiveHourThreshold, 98);
  assert.equal(loadConfig(paths).enabled, false);
  settings.resetValues(paths, null);
  assert.deepEqual(loadConfig(paths), { ...DEFAULT_CONFIG, chainStatusLine: 'my-line.sh' });
});

test('describeSettings offers the current value even off the grid', () => {
  const paths = makeTempPaths();
  fs.writeFileSync(paths.configFile, JSON.stringify({ minContextTokens: 255_000, workHours: { days: [2, 4] } }));
  const described = settings.describeSettings(loadConfig(paths));
  const context = described.find((s) => s.name === 'context');
  assert.equal(context.value, '255000');
  assert.equal(context.display, '255k tokens');
  assert.ok(context.isSlider);
  assert.ok(context.choices.some((c) => c.value === '255000'));
  assert.equal(context.bigStep, 10);
  const days = described.find((s) => s.name === 'work-days');
  assert.equal(days.display, 'Tue, Thu');
  assert.ok(days.choices.some((c) => c.value === '2,4'));
  assert.equal(described.find((s) => s.name === 'resume-prompt').choices, null);
});

const group = (name) => settings.findGroup(name);
const values = (parsed) => parsed.entries.map((e) => [e.setting.name, e.value]);

test('every setting belongs to a known group', () => {
  for (const s of settings.SETTINGS) assert.ok(group(s.group), s.name);
});

test('work hours are read in one go: a time range, days, or both', () => {
  assert.deepEqual(values(settings.parseGroup(group('work'), ['8h-23h', 'mon-fri'])), [
    ['work-start', '08:00'],
    ['work-end', '23:00'],
    ['work-days', [1, 2, 3, 4, 5]],
  ]);
  assert.deepEqual(values(settings.parseGroup(group('work'), ['22:00-2h'])), [['work-start', '22:00'], ['work-end', '02:00']]);
  assert.deepEqual(values(settings.parseGroup(group('work'), ['thu-sat'])), [['work-days', [4, 5, 6]]]);
  assert.deepEqual(values(settings.parseGroup(group('hours'), ['always'])), [
    ['work-start', '00:00'],
    ['work-end', '00:00'],
    ['work-days', [0, 1, 2, 3, 4, 5, 6]],
  ]);
  assert.match(settings.parseGroup(group('work'), ['8-23']).error, /hours need h or :/);
  assert.ok(settings.parseGroup(group('work'), ['8h-25h']).error);
  assert.ok(settings.parseGroup(group('work'), []).error);
});

test('limits take the 5-hour then the weekly threshold', () => {
  assert.deepEqual(values(settings.parseGroup(group('limits'), ['95', '98'])), [['5h', 95], ['weekly', 98]]);
  assert.deepEqual(values(settings.parseGroup(group('limits'), ['90%'])), [['5h', 90]]);
  assert.ok(settings.parseGroup(group('limits'), ['95', '101']).error);
  assert.ok(settings.parseGroup(group('limits'), ['1', '2', '3']).error);
});

test('resume takes on or off and a delay in minutes, in any order', () => {
  assert.deepEqual(values(settings.parseGroup(group('resume'), ['on', '5'])), [['auto-resume', true], ['resume-delay', 5]]);
  assert.deepEqual(values(settings.parseGroup(group('resume'), ['off'])), [['auto-resume', false]]);
  assert.deepEqual(values(settings.parseGroup(group('resume'), ['10min'])), [['resume-delay', 10]]);
  assert.ok(settings.parseGroup(group('resume'), ['later']).error);
});

test('groups without a parser point to their settings', () => {
  assert.match(settings.parseGroup(group('advanced'), ['x']).error, /\/aac cache-margin/);
});

test('formatGroup sums a group up', () => {
  const config = { ...DEFAULT_CONFIG, workHours: { start: '00:00', end: '00:00', days: [1, 2, 3, 4, 5] }, autoResume: false };
  assert.equal(settings.formatGroup(group('work'), config), 'all day, Mon-Fri');
  assert.equal(settings.formatGroup(group('limits'), config), '5-hour 98%, weekly 99%');
  assert.equal(settings.formatGroup(group('resume'), config), 'off');
});

test('a config file that does not parse is never overwritten', () => {
  const paths = makeTempPaths();
  const broken = '{ "fiveHourThreshold": 90, }';
  fs.writeFileSync(paths.configFile, broken);
  assert.throws(() => settings.applyValues(paths, [{ setting: setting('weekly'), value: 95 }]), /Cannot parse/);
  assert.throws(() => settings.resetValues(paths, null), /Cannot parse/);
  assert.equal(fs.readFileSync(paths.configFile, 'utf8'), broken);
});

test('a tokens suffix is an exact count', () => {
  assert.deepEqual(settings.parseTokens('500 tokens'), { value: 500 });
  assert.deepEqual(settings.parseTokens('250000tokens'), { value: 250_000 });
  assert.deepEqual(settings.parseTokens('500'), { value: 500_000 });
});

test('every menu choice reads back as the value it shows', () => {
  const paths = makeTempPaths();
  fs.writeFileSync(paths.configFile, JSON.stringify({ minContextTokens: 55_000, workHours: { start: '8:00', end: '9:30', days: [2, 4] } }));
  for (const described of settings.describeSettings(loadConfig(paths))) {
    const s = setting(described.name);
    for (const choice of described.choices || []) {
      assert.equal(settings.formatValue(s, settings.parseValue(s, choice.value).value), choice.label, `${s.name} ${choice.value}`);
    }
    if (described.choices) assert.ok(described.choices.some((c) => c.value === described.value), `${s.name} current value is a choice`);
  }
});

test('a one-digit hour is shown and offered zero-padded', () => {
  const paths = makeTempPaths();
  fs.writeFileSync(paths.configFile, JSON.stringify({ workHours: { start: '8:00' } }));
  const start = settings.describeSettings(loadConfig(paths)).find((s) => s.name === 'work-start');
  assert.equal(start.value, '08:00');
  assert.equal(start.display, '08:00');
});

test('a context below the 50k minimum is raised to it', () => {
  assert.deepEqual(settings.parseValue(setting('context'), '10'), { value: 50_000, note: 'raised to the 50k-token minimum' });
  assert.deepEqual(settings.parseValue(setting('context'), '500 tokens'), { value: 50_000, note: 'raised to the 50k-token minimum' });
  assert.deepEqual(settings.parseValue(setting('context'), '50'), { value: 50_000 });
  const context = settings.describeSettings(loadConfig(makeTempPaths())).find((s) => s.name === 'context');
  assert.equal(context.choices[0].value, '50000');
});
