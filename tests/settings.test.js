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
