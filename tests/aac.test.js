'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runAac } = require('../scripts/aac');
const { loadConfig } = require('../lib/config');
const fs = require('node:fs');
const { makeTempPaths } = require('./helpers');

test('/aac on and off toggle the plugin', () => {
  const paths = makeTempPaths();
  assert.equal(runAac(['off'], paths).output, 'Advanced Auto Compact disabled.');
  assert.equal(loadConfig(paths).enabled, false);
  assert.equal(runAac(['on'], paths).output, 'Advanced Auto Compact enabled.');
  assert.equal(loadConfig(paths).enabled, true);
});

test('/aac context 300 and /aac context 300000 both mean 300k tokens', () => {
  const paths = makeTempPaths();
  assert.match(runAac(['context', '300'], paths).output, /300k tokens/);
  assert.equal(loadConfig(paths).minContextTokens, 300_000);
  runAac(['context', '300000'], paths);
  assert.equal(loadConfig(paths).minContextTokens, 300_000);
});

test('a context under 200k mentions the idle compaction variable', () => {
  const paths = makeTempPaths();
  assert.match(runAac(['context', '150'], paths).output, /CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS=150000/);
});

test('a bad value or setting is an error and writes nothing', () => {
  const paths = makeTempPaths();
  assert.equal(runAac(['context', 'lots'], paths).isError, true);
  assert.equal(runAac(['nope', '1'], paths).isError, true);
  assert.equal(loadConfig(paths).minContextTokens, 250_000);
});

test('the resume prompt takes the rest of the line', () => {
  const paths = makeTempPaths();
  runAac(['resume-prompt', 'Keep', 'going'], paths);
  assert.equal(loadConfig(paths).resumePrompt, 'Keep going');
});

test('set (used by the menu) writes several values and reports errors as JSON', () => {
  const paths = makeTempPaths();
  const { output, isError } = runAac(['set', 'context', '400000', 'weekly', '95', '5h', '200'], paths);
  assert.equal(isError, undefined);
  assert.deepEqual(JSON.parse(output), { isSaved: true, errors: ['5h: between 1% and 100%'] });
  assert.equal(loadConfig(paths).minContextTokens, 400_000);
  assert.equal(loadConfig(paths).weeklyThreshold, 95);
  assert.equal(loadConfig(paths).fiveHourThreshold, 98);
});

test('json describes every setting for the menu', () => {
  const paths = makeTempPaths();
  const { settings } = JSON.parse(runAac(['json'], paths).output);
  assert.ok(settings.find((s) => s.name === 'context' && s.value === '250000'));
});

test('/aac work sets the hours and days in one command', () => {
  const paths = makeTempPaths();
  assert.equal(runAac(['work', '9h-18h', 'mon-fri'], paths).output, 'Work hours set to 09:00-18:00, Mon-Fri.');
  assert.deepEqual(loadConfig(paths).workHours, { start: '09:00', end: '18:00', days: [1, 2, 3, 4, 5] });
  assert.equal(runAac(['work'], paths).output, 'Work hours: 09:00-18:00, Mon-Fri');
  assert.match(runAac(['reset', 'work'], paths).output, /08:00-23:00, every day/);
  assert.deepEqual(loadConfig(paths).workHours, { start: '08:00', end: '23:00', days: [0, 1, 2, 3, 4, 5, 6] });
});

test('a bad group value is an error that shows the usage and writes nothing', () => {
  const paths = makeTempPaths();
  const { output, isError } = runAac(['work', '8-23'], paths);
  assert.equal(isError, true);
  assert.match(output, /Usage: \/aac work 8h-23h mon-fri/);
  assert.equal(loadConfig(paths).workHours.start, '08:00');
});

test('/aac limits and /aac resume set several values at once', () => {
  const paths = makeTempPaths();
  assert.equal(runAac(['limits', '95', '98'], paths).output, 'Usage limits set to 5-hour 95%, weekly 98%.');
  assert.equal(runAac(['resume', 'on', '5'], paths).output, 'Auto resume set to on, 5 min after the reset.');
  const config = loadConfig(paths);
  assert.deepEqual([config.fiveHourThreshold, config.weeklyThreshold, config.autoResume, config.resumeDelayMinutes], [95, 98, true, 5]);
});

test('/aac log shows the last lines of the log', () => {
  const paths = makeTempPaths();
  assert.equal(runAac(['log'], paths).output, 'The log is empty.');
  fs.writeFileSync(paths.logFile, ['one', 'two', 'three'].join('\n') + '\n');
  assert.equal(runAac(['log', '2'], paths).output, 'two\nthree');
});

test('/aac show lists the settings by group', () => {
  const output = runAac(['show'], makeTempPaths()).output;
  assert.match(output, /Work hours:\n {2}Work start {13}08:00/);
});

test('/aac status reports on the data root it is given', () => {
  const paths = makeTempPaths();
  runAac(['off'], paths);
  assert.match(runAac(['status'], paths).output, /^Advanced Auto Compact disabled/);
});

test('json lists the groups with their settings', () => {
  const { groups } = JSON.parse(runAac(['json'], makeTempPaths()).output);
  assert.deepEqual(groups.find((g) => g.name === 'work').settings, ['work-start', 'work-end', 'work-days']);
});

test('a broken config file stops /aac with an error instead of being replaced', () => {
  const paths = makeTempPaths();
  fs.writeFileSync(paths.configFile, '{ "weeklyThreshold": 90, }');
  assert.throws(() => runAac(['context', '300'], paths), /Cannot parse .*nothing was changed/);
  assert.throws(() => runAac(['set', 'context', '300'], paths), /Cannot parse/);
  assert.equal(fs.readFileSync(paths.configFile, 'utf8'), '{ "weeklyThreshold": 90, }');
});

test('/aac context below 50k sets the 50k minimum and says so', () => {
  const paths = makeTempPaths();
  assert.match(runAac(['context', '5'], paths).output, /^Minimum context set to 50k tokens \(50,000\), raised to the 50k-token minimum\./);
  assert.equal(loadConfig(paths).minContextTokens, 50_000);
});
