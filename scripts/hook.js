#!/usr/bin/env node
'use strict';

// Entry point for every hook event: `node hook.js <EventName>` with the hook JSON on stdin.
// It always exits 0 and prints nothing on error, so a plugin bug never blocks Claude Code.

const { getPaths } = require('../lib/paths');
const { loadConfig } = require('../lib/config');
const { handleEvent } = require('../lib/handlers');
const { findClaudeProcess } = require('../lib/claude-process');
const { detectTerminal } = require('../lib/terminals');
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

async function main() {
  const raw = await readStdin();
  let paths;
  try {
    const input = JSON.parse(raw);
    paths = getPaths(process.env);
    const event = process.argv[2] || input.hook_event_name;
    const config = loadConfig(paths);
    const ctx = {
      config,
      paths,
      now: Math.floor(Date.now() / 1000),
      env: process.env,
      locate: () => {
        const claude = findClaudeProcess();
        return { claude, terminal: detectTerminal(process.env, config, process.platform, claude) };
      },
    };
    const output = handleEvent(event, input, ctx);
    if (output && output.stdout) process.stdout.write(output.stdout);
  } catch (error) {
    if (paths && raw.trim()) store.appendLog(paths, { action: 'hook-error', error: String(error && error.stack || error) });
  }
}

main().finally(() => process.exit(0));
