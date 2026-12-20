#!/usr/bin/env node
'use strict';

// Detached process started by the hooks: waits until the usage limit has reset, then types
// the resume prompt into the terminal, if Claude Code still runs there and the user has not
// already resumed by hand. Wall-clock checks keep it correct across a machine suspend.

const { spawnSync } = require('node:child_process');
const { getPaths } = require('../lib/paths');
const { buildInjectCommands } = require('../lib/inject');
const { isClaudeForeground, shouldResume } = require('../lib/resume');
const store = require('../lib/store');

const CHECK_INTERVAL_SECONDS = 30;

const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
const nowSeconds = () => Math.floor(Date.now() / 1000);

async function main() {
  const job = JSON.parse(process.argv[2]);
  const paths = getPaths(process.env);

  while (nowSeconds() < job.at) {
    await sleep(Math.min(CHECK_INTERVAL_SECONDS, job.at - nowSeconds()));
  }

  const session = store.readSession(paths, job.sessionId);
  if (!shouldResume(session, job.scheduledAt)) {
    store.appendLog(paths, { sessionId: job.sessionId, action: 'auto-resume-skipped', reason: 'user-already-resumed' });
    return;
  }
  if (!isClaudeForeground(job.injector)) {
    store.appendLog(paths, { sessionId: job.sessionId, action: 'auto-resume-skipped', reason: 'claude-not-in-foreground' });
    return;
  }

  const commands = buildInjectCommands(job.injector, job.text);
  for (const [index, { cmd, args }] of commands.entries()) {
    if (index > 0) await sleep(0.3);
    spawnSync(cmd, args, { stdio: 'ignore', timeout: 5000 });
  }
  store.appendLog(paths, { sessionId: job.sessionId, action: 'auto-resume-sent', injector: job.injector.kind });
}

main().catch(() => {}).finally(() => process.exit(0));
