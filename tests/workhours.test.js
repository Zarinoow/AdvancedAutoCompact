'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isWithinWorkHours } = require('../lib/workhours');

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
// 2026-12-21 is a Monday (getDay() === 1).
const at = (hour, minute = 0, day = 21) => new Date(2026, 11, day, hour, minute);

test('inside a same-day range', () => {
  const hours = { start: '08:00', end: '23:00', days: ALL_DAYS };
  assert.equal(isWithinWorkHours(at(8, 0), hours), true);
  assert.equal(isWithinWorkHours(at(22, 59), hours), true);
});

test('outside a same-day range', () => {
  const hours = { start: '08:00', end: '23:00', days: ALL_DAYS };
  assert.equal(isWithinWorkHours(at(3, 0), hours), false);
  assert.equal(isWithinWorkHours(at(23, 0), hours), false);
});

test('range spanning midnight', () => {
  const hours = { start: '20:00', end: '02:00', days: ALL_DAYS };
  assert.equal(isWithinWorkHours(at(23, 30), hours), true);
  assert.equal(isWithinWorkHours(at(1, 59), hours), true);
  assert.equal(isWithinWorkHours(at(2, 0), hours), false);
  assert.equal(isWithinWorkHours(at(12, 0), hours), false);
});

test('excluded day', () => {
  const hours = { start: '08:00', end: '23:00', days: [2, 3, 4, 5] };
  assert.equal(isWithinWorkHours(at(10, 0), hours), false);
});

test('after midnight belongs to the day the range started on', () => {
  // Sunday 20:00 to 02:00 only: Monday 01:00 is still part of Sunday's range.
  const hours = { start: '20:00', end: '02:00', days: [0] };
  assert.equal(isWithinWorkHours(at(1, 0), hours), true);
  assert.equal(isWithinWorkHours(at(21, 0), hours), false);
});
