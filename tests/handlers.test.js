'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const store = require('../lib/store');
const { DEFAULT_CONFIG } = require('../lib/config');
const { handleEvent, SUMMARY_INSTRUCTIONS } = require('../lib/handlers');
const { makeTempPaths } = require('./helpers');

const NOW = 1_000_000;
const ALL_DAY = { start: '00:00', end: '00:00', days: [0, 1, 2, 3, 4, 5, 6] };
const FROZEN = { phase: 'frozen', frozenAt: NOW, freezeAction: 'compact', pendingResumeAt: NOW + 7200 };

const TMUX = { kind: 'tmux', target: '%1' };
const CLAUDE = { pid: 4242, pgid: 4242, tty: 'pts/1' };

function setup({ config = {}, terminal = TMUX, claude = CLAUDE, fiveHour = { usedPercentage: 98.5, resetsAt: NOW + 7200 }, session = {} } = {}) {
  const paths = makeTempPaths();
  store.writeLimits(paths, { observedAt: NOW - 10, fiveHour, sevenDay: { usedPercentage: 10, resetsAt: NOW + 86400 } });
  store.updateSession(paths, 's1', { contextTokens: 300000, cacheExpiresAt: NOW + 3600, observedAt: NOW - 10, ...session });
  const spawned = [];
  const ctx = {
    config: { ...DEFAULT_CONFIG, workHours: ALL_DAY, ...config },
    paths,
    now: NOW,
    env: {},
    locate: () => ({ terminal, claude }),
    spawnFn: (cmd, args, options) => { spawned.push({ cmd, args, options }); return { unref() {} }; },
  };
  const fire = (event, input = {}) => {
    const out = handleEvent(event, { session_id: 's1', hook_event_name: event, ...input }, ctx);
    return out && out.stdout ? (event === 'PreCompact' ? out.stdout : JSON.parse(out.stdout)) : null;
  };
  const phase = () => (store.readSession(paths, 's1') || {}).phase;
  const jobs = () => spawned.map((s) => JSON.parse(s.args[1]));
  const injections = () => jobs().filter((job) => job.label === 'compact');
  const resumes = () => jobs().filter((job) => job.label === 'resume');
  const logText = () => (fs.existsSync(paths.logFile) ? fs.readFileSync(paths.logFile, 'utf8') : '');
  return { paths, ctx, fire, phase, injections, resumes, logText };
}

test('a hot PostToolUse freezes at once, types /compact and schedules the resume', () => {
  const { fire, phase, injections, resumes } = setup();
  const out = fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(out.continue, false);
  assert.equal(phase(), 'frozen');
  assert.equal(injections().length, 1);
  assert.deepEqual(injections(), [{
    label: 'compact',
    at: NOW + 3,
    terminal: TMUX,
    claude: CLAUDE,
    text: '/compact',
    sessionId: 's1',
    scheduledAt: NOW,
    requireNoUserPrompt: false,
  }]);
  assert.deepEqual(resumes(), [{
    label: 'resume',
    at: NOW + 7200 + 120,
    terminal: TMUX,
    claude: CLAUDE,
    text: DEFAULT_CONFIG.resumePrompt,
    sessionId: 's1',
    scheduledAt: NOW,
    requireNoUserPrompt: true,
  }]);
});

test('frozen sessions deny every tool, subagents included, and type /compact once', () => {
  const { fire, injections } = setup({ session: FROZEN });
  for (const input of [{ tool_name: 'Read', agent_id: 'a1' }, { tool_name: 'Read' }, { tool_name: 'Agent' }]) {
    const out = fire('PreToolUse', input);
    assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(out.continue, false);
  }
  fire('PostToolUse', { tool_name: 'Agent' });
  fire('Stop', {});
  assert.equal(injections().length, 1);
});

test('running sessions are not touched by PreToolUse', () => {
  const { fire } = setup();
  assert.equal(fire('PreToolUse', { tool_name: 'Bash' }), null);
});

test('a subagent detecting the limit stops without typing; the main agent types', () => {
  const { fire, phase, injections } = setup();
  assert.equal(fire('PostToolUse', { tool_name: 'Bash', agent_id: 'a1' }).continue, false);
  assert.equal(phase(), 'frozen');
  assert.equal(injections().length, 0);
  assert.equal(fire('PostToolUse', { tool_name: 'Agent' }).continue, false);
  assert.equal(injections().length, 1);
});

test('Stop on a hot session freezes it and types /compact', () => {
  const { fire, phase, injections } = setup();
  assert.equal(fire('Stop', {}), null);
  assert.equal(phase(), 'frozen');
  assert.equal(injections().length, 1);
});

test('no resume when the reset falls outside work hours', () => {
  const { fire, phase, resumes } = setup({ config: { workHours: { start: '08:00', end: '23:00', days: [] } } });
  fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(phase(), 'frozen');
  assert.deepEqual(resumes(), []);
});

test('no resume when auto-resume is off', () => {
  const { fire, resumes } = setup({ config: { autoResume: false } });
  fire('PostToolUse', { tool_name: 'Bash' });
  assert.deepEqual(resumes(), []);
});

test('wait keeps working and schedules the resume once', () => {
  const { fire, phase, resumes, injections } = setup({ fiveHour: { usedPercentage: 99, resetsAt: NOW + 1800 } });
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }), null);
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }), null);
  assert.notEqual(phase(), 'frozen');
  assert.equal(resumes().length, 1);
  assert.equal(injections().length, 0);
});

test('without a supported terminal: idle compaction fallback and no resume', () => {
  const { fire, injections, resumes, logText } = setup({ terminal: { kind: 'none' } });
  fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(injections().length, 0);
  assert.deepEqual(resumes(), []);
  assert.match(logText(), /idle-compaction-fallback/);
  assert.match(logText(), /auto-resume-unavailable/);
});

test('no resume when the Claude process cannot be found', () => {
  const { fire, injections, resumes, logText } = setup({ claude: null });
  fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(injections().length, 1);
  assert.deepEqual(resumes(), []);
  assert.match(logText(), /claude-process-unknown/);
});

test('the terminal is looked up only when something must be typed', () => {
  let lookups = 0;
  const { ctx, fire } = setup({ fiveHour: { usedPercentage: 10, resetsAt: NOW + 7200 } });
  ctx.locate = () => { lookups += 1; return { terminal: TMUX, claude: CLAUDE }; };
  fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(lookups, 0);
});

test('hold freezes without typing /compact', () => {
  const { fire, phase, injections, paths } = setup({ session: { contextTokens: 1000 } });
  store.updateSession(paths, 'other', { phase: 'frozen', frozenAt: NOW - 60 });
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }).continue, false);
  assert.equal(phase(), 'frozen');
  fire('Stop', {});
  assert.equal(injections().length, 0);
});

test('a user prompt unfreezes and suppresses freezing until the reset', () => {
  const { fire, phase, paths } = setup({ session: FROZEN });
  const out = fire('UserPromptSubmit', { prompt: 'keep going' });
  assert.match(out.systemMessage, /Advanced Auto Compact/);
  assert.equal(phase(), 'running');
  const session = store.readSession(paths, 's1');
  assert.equal(session.suppressedUntil, NOW + 7200);
  assert.equal(session.lastUserPromptAt, NOW);
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }), null);
});

test('any user prompt is recorded so a pending resume is skipped', () => {
  const { fire, paths } = setup();
  fire('UserPromptSubmit', { prompt: 'hello' });
  assert.equal(store.readSession(paths, 's1').lastUserPromptAt, NOW);
});

test('background notifications are blocked while frozen and never count as the user', () => {
  const { fire, phase, paths } = setup({ session: FROZEN });
  const out = fire('UserPromptSubmit', { prompt: '<task-notification>\n<task-id>x</task-id>' });
  assert.equal(out.decision, 'block');
  assert.equal(phase(), 'frozen');
  assert.equal(store.readSession(paths, 's1').lastUserPromptAt, undefined);
  const running = setup();
  assert.equal(running.fire('UserPromptSubmit', { prompt: '<task-notification>done' }), null);
  assert.equal(store.readSession(running.paths, 's1').lastUserPromptAt, undefined);
});

test('the injected /compact does not unfreeze the session', () => {
  const { fire, phase, paths } = setup({ session: FROZEN });
  assert.equal(fire('UserPromptSubmit', { prompt: '/compact' }), null);
  assert.equal(phase(), 'frozen');
  assert.equal(store.readSession(paths, 's1').lastUserPromptAt, undefined);
});

test('PreCompact adds instructions only for plugin-triggered compactions', () => {
  assert.equal(setup({ session: FROZEN }).fire('PreCompact', { trigger: 'manual' }), SUMMARY_INSTRUCTIONS);
  assert.equal(setup({ session: { phase: 'running' } }).fire('PreCompact', { trigger: 'auto' }), null);
});

test('PostCompact returns to running and remembers the window', () => {
  const { fire, phase, paths } = setup({ session: FROZEN });
  fire('PostCompact', { trigger: 'manual' });
  assert.equal(phase(), 'running');
  assert.equal(store.readSession(paths, 's1').compactedFor, NOW + 7200);
});

test('does not compact twice for the same usage window', () => {
  const { fire, phase } = setup({ session: { compactedFor: NOW + 7200 } });
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }), null);
  assert.notEqual(phase(), 'frozen');
});

test('dry run logs the decision and changes nothing', () => {
  const { fire, phase, injections, resumes, logText } = setup({ config: { dryRun: true } });
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }), null);
  assert.equal(phase(), undefined);
  assert.equal(injections().length + resumes().length, 0);
  assert.match(logText(), /"dryRun":true/);
});

test('disabled plugin does nothing', () => {
  const { fire, phase } = setup({ config: { enabled: false } });
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }), null);
  assert.equal(phase(), undefined);
});

test('SessionStart records the plugin root and hints at setup', () => {
  const { ctx, paths } = setup();
  ctx.env = { CLAUDE_PLUGIN_ROOT: '/plugins/aac/0.1.0' };
  const out = handleEvent('SessionStart', { session_id: 's1', source: 'startup' }, ctx);
  assert.equal(fs.readFileSync(paths.pluginRootFile, 'utf8'), '/plugins/aac/0.1.0');
  assert.match(JSON.parse(out.stdout).systemMessage, /setup/);
});

test('hook.js exits 0 silently on empty or invalid stdin', () => {
  const script = path.join(__dirname, '..', 'scripts', 'hook.js');
  for (const input of ['', '{ nope']) {
    const run = spawnSync(process.execPath, [script, 'PostToolUse'], { input, env: { ...process.env, AAC_HOME: makeTempPaths().home } });
    assert.equal(run.status, 0);
    assert.equal(run.stdout.toString(), '');
  }
});
