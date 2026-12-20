#!/usr/bin/env node
'use strict';

// Detached process started by the hooks: waits until `job.at`, checks that Claude Code
// still owns the terminal (and, for a resume, that the user has not come back), then types
// the text and presses Enter. Wall-clock checks keep it correct across a machine suspend.

const { execFileSync } = require('node:child_process');
const { getPaths } = require('../lib/paths');
const { buildTypeCommands } = require('../lib/terminals');
const { isForeground } = require('../lib/claude-process');
const { skipReason } = require('../lib/typer');
const store = require('../lib/store');

const CHECK_INTERVAL_SECONDS = 30;

const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
const nowSeconds = () => Date.now() / 1000;

async function main() {
  const job = JSON.parse(process.argv[2]);
  const paths = getPaths(process.env);
  const entry = { sessionId: job.sessionId, label: job.label, terminal: job.terminal.kind };

  while (nowSeconds() < job.at) {
    await sleep(Math.min(CHECK_INTERVAL_SECONDS, job.at - nowSeconds()));
  }

  const reason = skipReason(job, store.readSession(paths, job.sessionId), (claude) => isForeground(claude));
  if (reason) {
    store.appendLog(paths, { ...entry, action: 'type-skipped', reason });
    return;
  }

  try {
    for (const [index, { cmd, args }] of buildTypeCommands(job.terminal, job.text).entries()) {
      if (index > 0) await sleep(0.3);
      execFileSync(cmd, args, { stdio: 'ignore', timeout: 15000, windowsHide: true });
    }
    store.appendLog(paths, { ...entry, action: 'typed' });
  } catch (error) {
    store.appendLog(paths, { ...entry, action: 'type-failed', error: String(error && error.message || error) });
  }
}

main().catch(() => {}).finally(() => process.exit(0));
