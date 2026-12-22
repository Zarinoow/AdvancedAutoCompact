'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { DEFAULT_CONFIG, loadConfig } = require('../lib/config');
const { makeTempPaths } = require('./helpers');

test('loadConfig returns defaults when no file exists', () => {
  const paths = makeTempPaths();
  assert.deepEqual(loadConfig(paths), DEFAULT_CONFIG);
});

test('loadConfig deep-merges user values over defaults', () => {
  const paths = makeTempPaths();
  fs.writeFileSync(paths.configFile, JSON.stringify({ fiveHourThreshold: 95, workHours: { start: '09:00' } }));
  const config = loadConfig(paths);
  assert.equal(config.fiveHourThreshold, 95);
  assert.equal(config.workHours.start, '09:00');
  assert.equal(config.workHours.end, '23:00');
  assert.deepEqual(config.workHours.days, [0, 1, 2, 3, 4, 5, 6]);
});

test('loadConfig ignores values of the wrong type', () => {
  const paths = makeTempPaths();
  fs.writeFileSync(paths.configFile, JSON.stringify({ fiveHourThreshold: 'x', autoResume: 'yes', workHours: { days: 'all' } }));
  const config = loadConfig(paths);
  assert.equal(config.fiveHourThreshold, 98);
  assert.equal(config.autoResume, true);
  assert.deepEqual(config.workHours.days, [0, 1, 2, 3, 4, 5, 6]);
});

test('loadConfig keeps optional string values such as chainStatusLine', () => {
  const paths = makeTempPaths();
  fs.writeFileSync(paths.configFile, JSON.stringify({ chainStatusLine: 'echo hi' }));
  assert.equal(loadConfig(paths).chainStatusLine, 'echo hi');
});

test('loadConfig falls back to defaults on invalid JSON', () => {
  const paths = makeTempPaths();
  fs.writeFileSync(paths.configFile, '{ not json');
  assert.deepEqual(loadConfig(paths), DEFAULT_CONFIG);
});

test('loadConfig raises a minimum context below 50k to 50k', () => {
  const paths = makeTempPaths();
  fs.writeFileSync(paths.configFile, JSON.stringify({ minContextTokens: 1000 }));
  assert.equal(loadConfig(paths).minContextTokens, 50000);
});
