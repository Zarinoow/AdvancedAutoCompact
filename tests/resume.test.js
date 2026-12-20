'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { cronForEpoch, buildResumeInstruction } = require('../lib/resume');

test('cronForEpoch pins minute, hour, day and month in local time', () => {
  const epoch = new Date(2026, 11, 21, 9, 7).getTime() / 1000;
  assert.equal(cronForEpoch(epoch), '7 9 21 12 *');
});

test('pause mode asks for one CronCreate call, no other tool, then to end the turn', () => {
  const text = buildResumeInstruction({ cron: '7 9 21 12 *', prompt: 'Say "go"', mode: 'pause' });
  assert.match(text, /CronCreate/);
  assert.match(text, /"7 9 21 12 \*"/);
  assert.match(text, /recurring false/);
  assert.ok(text.includes(JSON.stringify('Say "go"')));
  assert.match(text, /Do not call any other tool/);
  assert.match(text, /end your turn/i);
});

test('continue mode lets the work go on', () => {
  const text = buildResumeInstruction({ cron: '7 9 21 12 *', prompt: 'go', mode: 'continue' });
  assert.match(text, /continue your current work/i);
  assert.doesNotMatch(text, /end your turn/i);
});

test('end mode ends the turn without mentioning a compaction', () => {
  const text = buildResumeInstruction({ cron: '7 9 21 12 *', prompt: 'go', mode: 'end' });
  assert.match(text, /end your turn/i);
  assert.doesNotMatch(text, /compacted/);
});
