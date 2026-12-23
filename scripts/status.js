#!/usr/bin/env node
'use strict';

// Print the current reading, the decision for each recent session and the last log lines.

const fs = require('node:fs');
const { getPaths } = require('../lib/paths');
const { loadConfig } = require('../lib/config');
const { decide } = require('../lib/decide');
const { isDriven } = require('../lib/driver');
const { findClaudeProcess } = require('../lib/claude-process');
const { detectTerminal } = require('../lib/terminals');
const store = require('../lib/store');

const RECENT_SECONDS = 24 * 3600;

function formatTime(epoch) {
  return Number.isFinite(epoch) ? new Date(epoch * 1000).toLocaleString() : '-';
}

function formatWindow(label, window) {
  return window ? `${label}: ${window.usedPercentage}% (resets ${formatTime(window.resetsAt)})` : `${label}: -`;
}

function buildStatus(env = process.env) {
  const paths = getPaths(env);
  const config = loadConfig(paths);
  const now = Math.floor(Date.now() / 1000);
  const limits = store.readLimits(paths);
  const sessions = store.listSessions(paths).filter((s) => now - (s.observedAt || s.frozenAt || 0) < RECENT_SECONDS);
  const lines = [];

  lines.push(`Advanced Auto Compact ${config.enabled ? 'enabled' : 'disabled'}${config.dryRun ? ' (dry run)' : ''}`);
  lines.push(`Status line recorder: ${fs.existsSync(paths.shimFile) ? 'installed' : 'NOT installed (run /aac setup)'}`);
  lines.push(`Thresholds: 5h ${config.fiveHourThreshold}%, weekly ${config.weeklyThreshold}%, min context ${config.minContextTokens} tokens`);
  lines.push(`Work hours: ${config.workHours.start}-${config.workHours.end} on days ${config.workHours.days.join(',')}`);
  const terminal = detectTerminal(env, config, process.platform, findClaudeProcess());
  lines.push(`Terminal: ${terminal.kind === 'none' ? 'none (without the plugin API: idle compaction, no auto-resume)' : terminal.kind}`);
  if (limits) {
    lines.push(`Usage (observed ${formatTime(limits.observedAt)}): ${formatWindow('5h', limits.fiveHour)}; ${formatWindow('weekly', limits.sevenDay)}`);
  } else {
    lines.push('Usage: no reading yet (rate limits appear after the first reply of a session, on Pro/Max/Ultra plans).');
  }

  for (const session of sessions) {
    const decision = decide({ config, limits, session, otherSessions: sessions, now });
    const api = isDriven(paths, session.sessionId, now) ? ' (plugin API active)' : '';
    lines.push(`Session ${session.sessionId}${api}: ${session.phase || 'running'}, context ${session.contextTokens || 0} tokens, cache until ${formatTime(session.cacheExpiresAt)} -> ${decision.action} (${decision.reason})`);
  }

  try {
    const log = fs.readFileSync(paths.logFile, 'utf8').trim().split('\n').slice(-10);
    lines.push('Last log entries:', ...log);
  } catch {
    lines.push('Log: empty');
  }
  return lines.join('\n');
}

if (require.main === module) console.log(buildStatus());

module.exports = { buildStatus };
