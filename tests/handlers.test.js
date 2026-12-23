'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const store = require('../lib/store');
const { DEFAULT_CONFIG } = require('../lib/config');
const { driverFiles } = require('../lib/driver');
const { skipReason } = require('../lib/typer');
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
  }]);
  assert.deepEqual(resumes(), [{
    label: 'resume',
    at: NOW + 7200 + 120,
    terminal: TMUX,
    claude: CLAUDE,
    text: DEFAULT_CONFIG.resumePrompt,
    sessionId: 's1',
    scheduledAt: NOW,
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

function beat(paths, at = NOW) {
  fs.writeFileSync(driverFiles(paths, 's1').heartbeatFile, String(at));
}

test('a driven session leaves both jobs to the plugin module and types nothing', () => {
  const { ctx, paths, fire, injections, resumes } = setup();
  ctx.locate = () => assert.fail('no need to look for the terminal');
  beat(paths);
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }).continue, false);
  const session = store.readSession(paths, 's1');
  assert.equal(session.compactDueAt, NOW + 3);
  assert.equal(session.resumeDueAt, NOW + 7200 + 120);
  assert.deepEqual([...injections(), ...resumes()], []);
});

test('without a recent heartbeat the terminal takes over', () => {
  const { paths, fire, injections, resumes } = setup();
  beat(paths, NOW - 300);
  fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(injections().length, 1);
  assert.equal(resumes().length, 1);
  assert.equal(store.readSession(paths, 's1').compactDueAt, null);
  assert.equal(store.readSession(paths, 's1').resumeDueAt, null);
});

test('without a heartbeat nor a terminal, both jobs wait for the module to come back', () => {
  const { paths, fire, logText } = setup({ terminal: { kind: 'none' }, claude: null });
  beat(paths, NOW - 300);
  fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(store.readSession(paths, 's1').compactDueAt, NOW + 3);
  assert.equal(store.readSession(paths, 's1').resumeDueAt, NOW + 7200 + 120);
  assert.match(logText(), /idle-compaction-fallback/);
});

test('a resume that cannot be typed is left to the module', () => {
  const { paths, fire, injections, resumes } = setup({ claude: null });
  fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(injections().length, 1);
  assert.equal(resumes().length, 0);
  assert.equal(store.readSession(paths, 's1').compactDueAt, null);
  assert.equal(store.readSession(paths, 's1').resumeDueAt, NOW + 7200 + 120);
});

test('a new resume starts with all its attempts', () => {
  const { paths, fire } = setup({ session: { resumeFailures: 3 } });
  beat(paths);
  fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(store.readSession(paths, 's1').resumeFailures, 0);
});

test('a resume prompt that mentions a file is typed when a terminal allows it', () => {
  const config = { resumePrompt: 'Continue the plan in @PLAN.md' };
  const typed = setup({ config });
  beat(typed.paths);
  typed.fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(typed.injections().length, 0);
  assert.equal(typed.resumes().length, 1);
  assert.equal(store.readSession(typed.paths, 's1').resumeDueAt, null);

  const ide = setup({ config, terminal: { kind: 'none' } });
  beat(ide.paths);
  ide.fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(store.readSession(ide.paths, 's1').resumeDueAt, NOW + 7200 + 120);

  const email = setup({ config: { resumePrompt: 'Tell me@example.com it is done' } });
  beat(email.paths);
  email.fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(email.resumes().length, 0);
});

test('a chosen terminal, or none, is respected even when the plugin could do it', () => {
  for (const [injector, typed] of [['tmux', 1], ['none', 0]]) {
    const { paths, fire, injections } = setup({ config: { injector }, terminal: typed ? TMUX : { kind: 'none' } });
    beat(paths);
    fire('PostToolUse', { tool_name: 'Bash' });
    assert.equal(injections().length, typed);
    assert.equal(store.readSession(paths, 's1').compactDueAt, null);
    assert.equal(store.readSession(paths, 's1').resumeDueAt, null);
  }
});

test('a prompt during the pause drops the plugin compaction but keeps its resume', () => {
  const { paths, fire } = setup();
  beat(paths);
  fire('PostToolUse', { tool_name: 'Bash' });
  fire('UserPromptSubmit', { prompt: 'one more thing' });
  assert.equal(store.readSession(paths, 's1').compactDueAt, null);
  assert.equal(store.readSession(paths, 's1').resumeDueAt, NOW + 7200 + 120);
});

test('a prompt after the reset drops the plugin resume', () => {
  const { ctx, paths, fire } = setup();
  beat(paths);
  fire('PostToolUse', { tool_name: 'Bash' });
  ctx.now = NOW + 7201;
  fire('UserPromptSubmit', { prompt: 'I am back' });
  assert.equal(store.readSession(paths, 's1').resumeDueAt, null);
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

const COOL = { usedPercentage: 5, resetsAt: NOW + 7200 };

function setFiveHour(paths, fiveHour) {
  store.writeLimits(paths, { ...store.readLimits(paths), fiveHour });
}

const typeable = (paths, job) => skipReason(job, store.readSession(paths, 's1'), () => true) === null;

test('a user prompt grants one turn, then the session is compacted', () => {
  const { fire, phase, injections } = setup({ session: FROZEN });
  const out = fire('UserPromptSubmit', { prompt: 'keep going' });
  assert.match(out.systemMessage, /Advanced Auto Compact/);
  assert.equal(phase(), 'running');
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }), null);
  assert.equal(fire('PostToolUse', { tool_name: 'Bash', agent_id: 'a1' }), null);
  assert.equal(phase(), 'running');
  fire('Stop', {});
  assert.equal(phase(), 'frozen');
  assert.equal(injections().length, 1);
});

test('the resume survives a prompt sent before the reset, and is not scheduled twice', () => {
  const { fire, paths, resumes } = setup();
  fire('PostToolUse', { tool_name: 'Bash' });
  fire('UserPromptSubmit', { prompt: 'keep going' });
  fire('Stop', {});
  assert.equal(resumes().length, 1);
  assert.equal(typeable(paths, resumes()[0]), true);
});

test('a prompt sent after the reset cancels the resume, even with an old reading', () => {
  const { ctx, fire, paths, phase, resumes } = setup();
  fire('PostToolUse', { tool_name: 'Bash' });
  ctx.now = NOW + 7200 + 30;
  assert.equal(fire('UserPromptSubmit', { prompt: 'back' }), null);
  assert.equal(phase(), 'running');
  assert.equal(typeable(paths, resumes()[0]), false);
});

test('a session still working after the reset cancels its resume', () => {
  const { ctx, fire, paths, resumes } = setup({ fiveHour: { usedPercentage: 99, resetsAt: NOW + 1800 } });
  fire('PostToolUse', { tool_name: 'Bash' });
  fire('UserPromptSubmit', { prompt: 'long task' });
  assert.equal(typeable(paths, resumes()[0]), false);
  ctx.now = NOW + 1800 + 30;
  fire('Stop', {});
  assert.equal(typeable(paths, resumes()[0]), false);
});

test('a turn cut by the limit or interrupted keeps the resume', () => {
  for (const event of ['StopFailure', 'Interrupt']) {
    const { fire, paths, resumes } = setup();
    fire('PostToolUse', { tool_name: 'Bash' });
    fire('UserPromptSubmit', { prompt: 'keep going' });
    assert.equal(typeable(paths, resumes()[0]), false);
    fire(event, {});
    assert.equal(typeable(paths, resumes()[0]), true);
  }
});

test('a background notification after the reset keeps the resume', () => {
  const { ctx, fire, paths, resumes } = setup();
  fire('PostToolUse', { tool_name: 'Bash' });
  fire('PostCompact', { trigger: 'manual' });
  ctx.now = NOW + 7200 + 30;
  fire('UserPromptSubmit', { prompt: '<task-notification>done' });
  fire('PostToolUse', { tool_name: 'Bash' });
  fire('Stop', {});
  assert.equal(typeable(paths, resumes()[0]), true);
});

const WEEKLY_HOT = { usedPercentage: 99.5, resetsAt: NOW + 86400 };

function setWeekly(paths, sevenDay) {
  store.writeLimits(paths, { ...store.readLimits(paths), sevenDay });
}

test('a prompt after the awaited reset cancels the resume even if another window is close', () => {
  const { ctx, fire, paths, resumes } = setup();
  fire('PostToolUse', { tool_name: 'Bash' });
  setWeekly(paths, WEEKLY_HOT);
  ctx.now = NOW + 7200 + 30;
  fire('UserPromptSubmit', { prompt: 'back' });
  fire('Interrupt', {});
  assert.equal(typeable(paths, resumes()[0]), false);
});

test('a later reset outside work hours cancels the resume of the first one', () => {
  const { ctx, fire, paths, resumes } = setup();
  fire('PostToolUse', { tool_name: 'Bash' });
  fire('UserPromptSubmit', { prompt: 'keep going' });
  setWeekly(paths, WEEKLY_HOT);
  ctx.config.workHours = { ...ALL_DAY, days: [] };
  fire('Stop', {});
  assert.equal(resumes().length, 1);
  assert.equal(typeable(paths, resumes()[0]), false);
});

test('the resume prompt typed by the plugin gets no free turn', () => {
  const { fire, paths, phase } = setup({ session: { ...FROZEN, freezeAction: 'hold' } });
  setWeekly(paths, WEEKLY_HOT);
  assert.equal(fire('UserPromptSubmit', { prompt: DEFAULT_CONFIG.resumePrompt }), null);
  assert.equal(phase(), 'running');
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }).continue, false);
});

test('a session compacted during its free turn is not compacted again', () => {
  const { fire, phase, injections } = setup({ session: FROZEN });
  fire('UserPromptSubmit', { prompt: 'keep going' });
  fire('PostCompact', { trigger: 'auto' });
  fire('Stop', {});
  assert.equal(phase(), 'running');
  assert.equal(injections().length, 0);
});

test('an interrupted free turn goes on with the next prompt but not with a notification', () => {
  const { fire, phase } = setup({ session: FROZEN });
  fire('UserPromptSubmit', { prompt: 'keep going' });
  fire('Interrupt', {});
  fire('UserPromptSubmit', { prompt: 'rather this' });
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }), null);
  fire('Interrupt', {});
  fire('UserPromptSubmit', { prompt: '<task-notification>done' });
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }).continue, false);
  assert.equal(phase(), 'frozen');
});

test('a subagent racing the main agent does not cancel its /compact', () => {
  const { ctx, fire, paths, injections } = setup();
  const locate = ctx.locate;
  // The main agent freezes the session after the subagent hook has read it.
  let raced = false;
  ctx.config = new Proxy(ctx.config, {
    get(target, key) {
      if (key === 'dryRun' && !raced) {
        raced = true;
        handleEvent('PostToolUse', { session_id: 's1', tool_name: 'Bash' }, { ...ctx, config: { ...target }, locate });
      }
      return target[key];
    },
  });
  fire('PostToolUse', { tool_name: 'Bash', agent_id: 'a1' });
  assert.equal(injections().length, 1);
  assert.equal(typeable(paths, injections()[0]), true);
});

test('a resume scheduled by an older version is scheduled again', () => {
  const { fire, resumes } = setup({ session: { ...FROZEN, resumeScheduledFor: NOW + 7200 } });
  fire('UserPromptSubmit', { prompt: 'keep going' });
  fire('Stop', {});
  assert.equal(resumes().length, 1);
});

test('a prompt during the pause drops the /compact not typed yet', () => {
  const { ctx, fire, paths, injections } = setup();
  fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(typeable(paths, injections()[0]), true);
  fire('UserPromptSubmit', { prompt: 'keep going' });
  assert.equal(typeable(paths, injections()[0]), false);
  ctx.now = NOW + 60;
  fire('Stop', {});
  assert.equal(typeable(paths, injections()[0]), false);
  assert.equal(typeable(paths, injections()[1]), true);
});

test('an early reset re-arms everything although the reset time is unchanged', () => {
  const { ctx, fire, paths, phase, injections, resumes } = setup();
  fire('PostToolUse', { tool_name: 'Bash' });
  fire('PostCompact', { trigger: 'manual' });
  setFiveHour(paths, COOL);
  ctx.now = NOW + 60;
  fire('UserPromptSubmit', { prompt: 'limit was reset' });
  assert.equal(typeable(paths, resumes()[0]), false);

  setFiveHour(paths, { usedPercentage: 99, resetsAt: NOW + 7200 });
  ctx.now = NOW + 120;
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }).continue, false);
  assert.equal(phase(), 'frozen');
  assert.equal(injections().length, 2);
  assert.equal(resumes().length, 2);
  assert.equal(typeable(paths, resumes()[0]), false);
  assert.equal(typeable(paths, resumes()[1]), true);
});

test('an early reset seen only during the turn ends the free turn', () => {
  const { fire, paths, phase } = setup({ session: FROZEN });
  fire('UserPromptSubmit', { prompt: 'keep going' });
  setFiveHour(paths, COOL);
  fire('PostToolUse', { tool_name: 'Bash' });
  setFiveHour(paths, { usedPercentage: 99, resetsAt: NOW + 7200 });
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }).continue, false);
  assert.equal(phase(), 'frozen');
});

test('a suppression left by an older version is ignored', () => {
  const { fire, phase } = setup({ session: { suppressedUntil: NOW + 7200 } });
  fire('PostToolUse', { tool_name: 'Bash' });
  assert.equal(phase(), 'frozen');
});

test('any user prompt is recorded', () => {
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
