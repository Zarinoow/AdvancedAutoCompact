'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runAac } = require('../scripts/aac');
const { loadConfig } = require('../lib/config');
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
