'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { cronForEpoch, buildResumeInstruction } = require('../lib/resume');

test('cronForEpoch pins minute, hour, day and month in local time', () => {
  const epoch = new Date(2026, 11, 21, 9, 7).getTime() / 1000;
  assert.equal(cronForEpoch(epoch), '7 9 21 12 *');
});

test('buildResumeInstruction asks for one CronCreate call and to stop', () => {
  const text = buildResumeInstruction({ cron: '7 9 21 12 *', prompt: 'Say "go"', stopAfter: true });
  assert.match(text, /CronCreate/);
  assert.match(text, /"7 9 21 12 \*"/);
  assert.match(text, /recurring.*false/);
  assert.ok(text.includes(JSON.stringify('Say "go"')));
  assert.match(text, /end your turn/i);
});

test('buildResumeInstruction lets the work continue when not stopping', () => {
  const text = buildResumeInstruction({ cron: '7 9 21 12 *', prompt: 'go', stopAfter: false });
  assert.match(text, /continue/i);
  assert.doesNotMatch(text, /end your turn/i);
});
