#!/usr/bin/env node
'use strict';

// Back end of hooks/driver.ts:
//   driver.js files <sessionId>
//   driver.js take <sessionId> <compact|resume> <since>
//   driver.js log <sessionId> <json>
//   driver.js settle <sessionId> <json>     log, and end the compaction job

const { getPaths } = require('../lib/paths');
const { loadConfig } = require('../lib/config');
const { DUE_KEYS, driverFiles, takeJob } = require('../lib/driver');
const store = require('../lib/store');

function main([command, sessionId, ...rest]) {
  const paths = getPaths(process.env);
  if (!sessionId) throw new Error('missing session id');
  if (command === 'files') return driverFiles(paths, sessionId);
  if (command === 'settle') store.updateSession(paths, sessionId, { compactDueAt: null });
  if (command === 'log' || command === 'settle') return store.appendLog(paths, { sessionId, ...JSON.parse(rest[0]) });
  if (command === 'take' && DUE_KEYS[rest[0]]) {
    const ctx = { paths, config: loadConfig(paths), now: Math.floor(Date.now() / 1000) };
    return takeJob(ctx, sessionId, rest[0], Number(rest[1]) || 0);
  }
  throw new Error(`unknown command "${command}"`);
}

try {
  const answer = main(process.argv.slice(2));
  if (answer) process.stdout.write(JSON.stringify(answer));
} catch (error) {
  console.error(String(error.message || error));
  process.exitCode = 1;
}
