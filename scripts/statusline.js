#!/usr/bin/env node
'use strict';

// Status line recorder. Claude Code only gives usage limits to the status line, so this
// stores them for the hooks, then prints the user's previous status line (or a default one).

const { spawnSync } = require('node:child_process');
const { getPaths } = require('../lib/paths');
const { loadConfig } = require('../lib/config');
const { recordStatus, renderDefaultLine } = require('../lib/recorder');
const store = require('../lib/store');

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
  });
}

/** Run the user's previous status line command with the same input and return its output. */
function runChained(command, raw) {
  const result = spawnSync('sh', ['-c', command], { input: raw, encoding: 'utf8', timeout: 5000, env: process.env });
  return result.status === 0 || result.stdout ? (result.stdout || '').replace(/\n+$/, '') : '';
}

async function run() {
  const raw = await readStdin();
  let input = {};
  let paths;
  try {
    input = JSON.parse(raw);
    paths = getPaths(process.env);
    recordStatus(input, paths, Math.floor(Date.now() / 1000));
  } catch {
    // Recording is best effort: the status line must still print.
  }

  let config = null;
  let session = null;
  try {
    config = loadConfig(paths || getPaths(process.env));
    session = input.session_id ? store.readSession(paths, input.session_id) : null;
  } catch {
    // Fall through to the default line.
  }

  const paused = session && (session.phase === 'frozen' || session.phase === 'freezing');
  if (config && config.chainStatusLine) {
    const chained = runChained(config.chainStatusLine, raw);
    process.stdout.write(paused ? `${chained} · AAC paused` : chained);
    return;
  }
  process.stdout.write(renderDefaultLine(input, session));
}

if (require.main === module) {
  run().finally(() => process.exit(0));
}

module.exports = { run };
