'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const store = require('../lib/store');
const { DEFAULT_CONFIG } = require('../lib/config');
const { handleEvent, SUMMARY_INSTRUCTIONS } = require('../lib/handlers');
const { cronForEpoch } = require('../lib/resume');
const { makeTempPaths } = require('./helpers');

const NOW = 1_000_000;
const ALL_DAY = { start: '00:00', end: '00:00', days: [0, 1, 2, 3, 4, 5, 6] };

function setup({ config = {}, env = { TMUX_PANE: '%1' }, fiveHour = { usedPercentage: 98.5, resetsAt: NOW + 7200 }, session = {} } = {}) {
  const paths = makeTempPaths();
  store.writeLimits(paths, { observedAt: NOW - 10, fiveHour, sevenDay: { usedPercentage: 10, resetsAt: NOW + 86400 } });
  store.updateSession(paths, 's1', { contextTokens: 300000, cacheExpiresAt: NOW + 3600, observedAt: NOW - 10, ...session });
  const spawned = [];
  const ctx = {
    config: { ...DEFAULT_CONFIG, workHours: ALL_DAY, ...config },
    paths,
    now: NOW,
    env,
    spawnFn: (cmd, args, options) => { spawned.push({ cmd, args, options }); return { unref() {} }; },
  };
  const fire = (event, input = {}) => {
    const out = handleEvent(event, { session_id: 's1', hook_event_name: event, ...input }, ctx);
    return out && out.stdout ? (event === 'PreCompact' ? out.stdout : JSON.parse(out.stdout)) : null;
  };
  const phase = () => (store.readSession(paths, 's1') || {}).phase;
  return { paths, ctx, spawned, fire, phase };
}

test('a hot PostToolUse asks the model to schedule the resume, then freezes', () => {
  const { fire, phase } = setup();
  const out = fire('PostToolUse', { tool_name: 'Bash' });
  const text = out.hookSpecificOutput.additionalContext;
  assert.equal(out.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(text, /CronCreate/);
  assert.ok(text.includes(`"${cronForEpoch(NOW + 7200 + 120)}"`));
  assert.equal(phase(), 'freezing');
});

test('while freezing, only CronCreate from the main agent is allowed', () => {
  const { fire, phase } = setup();
  fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(fire('PreToolUse', { tool_name: 'CronCreate' }), null);
  const denied = fire('PreToolUse', { tool_name: 'Bash' });
  assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(denied.continue, false);
  assert.equal(phase(), 'frozen');
});

test('subagents are denied while freezing, even for CronCreate', () => {
  const { fire, phase } = setup();
  fire('PostToolUse', { tool_name: 'Bash' });
  const denied = fire('PreToolUse', { tool_name: 'CronCreate', agent_id: 'a1' });
  assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(phase(), 'freezing');
});

test('CronCreate completes the freeze and types /compact once', () => {
  const { fire, phase, spawned, paths } = setup();
  fire('PostToolUse', { tool_name: 'Bash' });
  const out = fire('PostToolUse', { tool_name: 'CronCreate' });
  assert.equal(out.continue, false);
  assert.equal(phase(), 'frozen');
  assert.equal(store.readSession(paths, 's1').resumeScheduledFor, NOW + 7200);
  assert.equal(spawned.length, 1);
  assert.match(spawned[0].args[1], /'\/compact'/);
  fire('Stop', {});
  assert.equal(spawned.length, 1);
});

test('frozen sessions deny every tool, subagents included', () => {
  const { fire } = setup({ session: { phase: 'frozen', frozenAt: NOW, freezeAction: 'compact' } });
  for (const input of [{ tool_name: 'Read' }, { tool_name: 'Read', agent_id: 'a1' }, { tool_name: 'Agent' }]) {
    const out = fire('PreToolUse', input);
    assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(out.continue, false);
  }
});

test('without auto-resume the session freezes immediately', () => {
  const { fire, phase, spawned } = setup({ config: { autoResume: false } });
  const out = fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(out.continue, false);
  assert.equal(phase(), 'frozen');
  assert.equal(spawned.length, 1);
});

test('no resume is scheduled when the reset falls outside work hours', () => {
  const { fire, phase } = setup({ config: { workHours: { start: '08:00', end: '23:00', days: [] } } });
  const out = fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(out.continue, false);
  assert.equal(phase(), 'frozen');
});

test('a subagent detecting the limit stops, and the main agent schedules the resume', () => {
  const { fire, phase, spawned } = setup();
  const out = fire('PostToolUse', { tool_name: 'Bash', agent_id: 'a1' });
  assert.equal(out.continue, false);
  assert.equal(phase(), 'freezing');
  assert.equal(spawned.length, 0);
  const main = fire('PostToolUse', { tool_name: 'Agent' });
  assert.match(main.hookSpecificOutput.additionalContext, /CronCreate/);
  assert.equal(fire('PostToolUse', { tool_name: 'Read' }), null);
  fire('PostToolUse', { tool_name: 'CronCreate' });
  assert.equal(phase(), 'frozen');
  assert.equal(spawned.length, 1);
});

test('a subagent freeze without auto-resume types /compact when the main turn stops', () => {
  const { fire, phase, spawned } = setup({ config: { autoResume: false } });
  assert.equal(fire('PostToolUse', { tool_name: 'Bash', agent_id: 'a1' }).continue, false);
  assert.equal(phase(), 'frozen');
  assert.equal(spawned.length, 0);
  fire('Stop', {});
  assert.equal(spawned.length, 1);
});

test('Stop asks for the resume when a subagent started the freeze', () => {
  const { fire, phase } = setup();
  fire('PostToolUse', { tool_name: 'Bash', agent_id: 'a1' });
  const out = fire('Stop', { stop_hook_active: false });
  assert.equal(out.decision, 'block');
  assert.equal(phase(), 'freezing');
});

test('does not compact twice for the same usage window', () => {
  const { fire, phase } = setup({ config: { autoResume: false }, session: { compactedFor: NOW + 7200 } });
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }), null);
  assert.ok(!['freezing', 'frozen'].includes(phase()));
});

test('PostCompact remembers the window it compacted for', () => {
  const { fire, paths } = setup({ session: { phase: 'frozen', frozenAt: NOW, freezeAction: 'compact', pendingResumeAt: NOW + 7200 } });
  fire('PostCompact', { trigger: 'manual' });
  assert.equal(store.readSession(paths, 's1').compactedFor, NOW + 7200);
});

test('wait asks for a resume once and keeps working', () => {
  const { fire, phase } = setup({ fiveHour: { usedPercentage: 99, resetsAt: NOW + 1800 } });
  const out = fire('PostToolUse', { tool_name: 'Bash' });
  assert.match(out.hookSpecificOutput.additionalContext, /continue your current work/);
  assert.equal(out.continue, undefined);
  assert.ok(!['freezing', 'frozen'].includes(phase()));
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }), null);
});

test('Stop on a hot session blocks once to schedule the resume, then freezes', () => {
  const { fire, phase, spawned } = setup();
  const out = fire('Stop', { stop_hook_active: false });
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /CronCreate/);
  assert.equal(phase(), 'freezing');
  assert.equal(fire('Stop', { stop_hook_active: true }), null);
  assert.equal(phase(), 'frozen');
  assert.equal(spawned.length, 1);
});

test('a user prompt unfreezes and suppresses freezing until the reset', () => {
  const { fire, phase, paths } = setup({ session: { phase: 'frozen', frozenAt: NOW, freezeAction: 'compact', pendingResumeAt: NOW + 7200 } });
  const out = fire('UserPromptSubmit', { prompt: 'keep going' });
  assert.match(out.systemMessage, /Advanced Auto Compact/);
  assert.equal(phase(), 'running');
  assert.equal(store.readSession(paths, 's1').suppressedUntil, NOW + 7200);
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }), null);
});

test('the injected /compact does not unfreeze the session', () => {
  const { fire, phase } = setup({ session: { phase: 'frozen', frozenAt: NOW, freezeAction: 'compact' } });
  assert.equal(fire('UserPromptSubmit', { prompt: '/compact' }), null);
  assert.equal(phase(), 'frozen');
});

test('PreCompact adds instructions only for plugin-triggered compactions', () => {
  const frozen = setup({ session: { phase: 'frozen', frozenAt: NOW, freezeAction: 'compact' } });
  assert.equal(frozen.fire('PreCompact', { trigger: 'manual' }), SUMMARY_INSTRUCTIONS);
  const running = setup({ session: { phase: 'running' } });
  assert.equal(running.fire('PreCompact', { trigger: 'manual' }), null);
});

test('PostCompact returns the session to running', () => {
  const { fire, phase } = setup({ session: { phase: 'frozen', frozenAt: NOW, freezeAction: 'compact' } });
  fire('PostCompact', { trigger: 'manual' });
  assert.equal(phase(), 'running');
});

test('dry run logs the decision and changes nothing', () => {
  const { fire, phase, spawned, paths } = setup({ config: { dryRun: true } });
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }), null);
  assert.equal(phase(), undefined);
  assert.equal(spawned.length, 0);
  assert.match(fs.readFileSync(paths.logFile, 'utf8'), /"dryRun":true/);
});

test('without an injector the idle compaction fallback is logged', () => {
  const { fire, spawned, paths } = setup({ env: {}, config: { autoResume: false } });
  fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(spawned.length, 0);
  assert.match(fs.readFileSync(paths.logFile, 'utf8'), /idle-compaction-fallback/);
});

test('hold freezes without typing /compact', () => {
  const { fire, phase, spawned, paths } = setup({ config: { autoResume: false }, session: { contextTokens: 1000 } });
  store.updateSession(paths, 'other', { phase: 'frozen', frozenAt: NOW - 60 });
  const out = fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(out.continue, false);
  assert.equal(phase(), 'frozen');
  fire('Stop', {});
  assert.equal(spawned.length, 0);
});

test('SessionStart records the plugin root', () => {
  const { ctx, paths } = setup();
  ctx.env = { CLAUDE_PLUGIN_ROOT: '/plugins/aac/0.1.0' };
  handleEvent('SessionStart', { session_id: 's1', source: 'startup' }, ctx);
  assert.equal(fs.readFileSync(paths.pluginRootFile, 'utf8'), '/plugins/aac/0.1.0');
});

test('hook.js exits 0 silently on empty or invalid stdin', () => {
  const script = path.join(__dirname, '..', 'scripts', 'hook.js');
  for (const input of ['', '{ nope']) {
    const run = spawnSync(process.execPath, [script, 'PostToolUse'], { input, env: { ...process.env, AAC_HOME: makeTempPaths().home } });
    assert.equal(run.status, 0);
    assert.equal(run.stdout.toString(), '');
  }
});
