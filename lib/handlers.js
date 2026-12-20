'use strict';

const fs = require('node:fs');
const path = require('node:path');
const store = require('./store');
const { decide } = require('./decide');
const { detectInjector, scheduleInjection } = require('./inject');
const { cronForEpoch, buildResumeInstruction } = require('./resume');
const { isWithinWorkHours } = require('./workhours');
const { SUMMARY_INSTRUCTIONS } = require('./summary');

const FROZEN_PHASES = new Set(['freezing', 'frozen']);
const STOP_REASON = 'Advanced Auto Compact: usage limit almost reached, the session is paused until it is compacted.';
const DENY_REASON = 'Advanced Auto Compact: the account usage limit is almost reached and this session is paused. Do not retry; end your turn.';
const SETUP_HINT = 'Advanced Auto Compact is installed but not set up: run /advanced-auto-compact:setup to record usage limits.';
const UNFREEZE_MESSAGE = 'Advanced Auto Compact: session resumed by your prompt. It will not pause again until the usage limit resets. Run /compact to compact now.';

const CLEARED_FREEZE = { frozenAt: null, freezeAction: null, injectionScheduledAt: null };

function json(payload) {
  return { stdout: JSON.stringify(payload) };
}

function loadSession(ctx, sessionId) {
  const session = store.readSession(ctx.paths, sessionId) || { sessionId };
  return { ...session, phase: session.phase || 'running' };
}

function log(ctx, entry) {
  store.appendLog(ctx.paths, entry);
}

function evaluate(ctx, session) {
  if (Number.isFinite(session.suppressedUntil) && ctx.now < session.suppressedUntil) {
    return { action: 'none', reason: 'suppressed-by-user', hotWindows: [], resumeAt: null };
  }
  const decision = decide({
    config: ctx.config,
    limits: store.readLimits(ctx.paths),
    session,
    otherSessions: store.listSessions(ctx.paths),
    now: ctx.now,
  });
  // One plugin compaction per usage window: the summary plus system prompt may still be large.
  if ((decision.action === 'compact' || decision.action === 'hold') && session.compactedFor === decision.resumeAt) {
    return { ...decision, action: 'none', reason: 'already-compacted-for-this-window' };
  }
  return decision;
}

function resumeTime(ctx, decision) {
  return decision.resumeAt + ctx.config.resumeDelayMinutes * 60;
}

/** Auto-resume needs a resume time inside work hours. Only the main agent will be asked to call CronCreate. */
function wantsResume(ctx, session, decision) {
  return ctx.config.autoResume
    && Number.isFinite(decision.resumeAt)
    && session.resumeScheduledFor !== decision.resumeAt
    && isWithinWorkHours(new Date(resumeTime(ctx, decision) * 1000), ctx.config.workHours);
}

function resumeInstruction(ctx, resumeAt, mode) {
  return buildResumeInstruction({ cron: cronForEpoch(resumeTime(ctx, { resumeAt })), prompt: ctx.config.resumePrompt, mode });
}

/** Ask the main agent, once per freeze, to schedule its resume before it stops. */
function pauseInstructionOutput(ctx, session) {
  store.updateSession(ctx.paths, session.sessionId, { resumeInstructionSent: true });
  return json({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: resumeInstruction(ctx, session.pendingResumeAt, 'pause') } });
}

function freeze(ctx, sessionId, decision, phase) {
  return store.updateSession(ctx.paths, sessionId, {
    phase,
    frozenAt: ctx.now,
    freezeAction: decision.action,
    pendingResumeAt: decision.resumeAt,
    injectionScheduledAt: null,
    resumeInstructionSent: false,
  });
}

/** Type `/compact` once per freeze. Without kitty or tmux, built-in idle compaction takes over. */
function injectOnce(ctx, session) {
  if (session.freezeAction !== 'compact' || Number.isFinite(session.injectionScheduledAt)) return;
  const injector = detectInjector(ctx.env, ctx.config);
  const scheduled = scheduleInjection(injector, '/compact', ctx.config.injectDelaySeconds, ctx.spawnFn);
  store.updateSession(ctx.paths, session.sessionId, { injectionScheduledAt: ctx.now, injector: injector.kind });
  log(ctx, {
    sessionId: session.sessionId,
    action: scheduled ? 'inject-compact' : 'idle-compaction-fallback',
    injector: injector.kind,
  });
}

function logDecision(ctx, event, session, decision, extra = {}) {
  log(ctx, { event, sessionId: session.sessionId, ...decision, ...extra });
}

function denyOutput() {
  return json({
    continue: false,
    stopReason: STOP_REASON,
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: DENY_REASON },
  });
}

function onPreToolUse(ctx, input, session, isSubagent) {
  if (session.phase === 'freezing') {
    if (!isSubagent && input.tool_name === 'CronCreate') return null;
    if (!isSubagent) store.updateSession(ctx.paths, session.sessionId, { phase: 'frozen' });
    return denyOutput();
  }
  return session.phase === 'frozen' ? denyOutput() : null;
}

function onPostToolUse(ctx, input, session, isSubagent) {
  if (session.phase === 'frozen' || (session.phase === 'freezing' && isSubagent)) {
    if (session.phase === 'frozen' && !isSubagent) injectOnce(ctx, session);
    return json({ continue: false, stopReason: STOP_REASON });
  }
  if (session.phase === 'freezing') {
    if (input.tool_name === 'CronCreate') {
      const frozen = store.updateSession(ctx.paths, session.sessionId, { phase: 'frozen', resumeScheduledFor: session.pendingResumeAt });
      log(ctx, { event: 'PostToolUse', sessionId: session.sessionId, action: 'resume-scheduled', resumeAt: session.pendingResumeAt });
      injectOnce(ctx, frozen);
      return json({ continue: false, stopReason: STOP_REASON });
    }
    // A subagent started the freeze: the main agent gets the instruction on its next tool result.
    return session.resumeInstructionSent ? null : pauseInstructionOutput(ctx, session);
  }

  const decision = evaluate(ctx, session);
  if (decision.action === 'none') return null;
  if (ctx.config.dryRun) {
    logDecision(ctx, 'PostToolUse', session, decision, { dryRun: true });
    return null;
  }

  if (decision.action === 'compact' || decision.action === 'hold') {
    if (wantsResume(ctx, session, decision)) {
      const freezing = freeze(ctx, session.sessionId, decision, 'freezing');
      logDecision(ctx, 'PostToolUse', session, decision, { phase: 'freezing', subagent: isSubagent });
      return isSubagent ? json({ continue: false, stopReason: STOP_REASON }) : pauseInstructionOutput(ctx, freezing);
    }
    const frozen = freeze(ctx, session.sessionId, decision, 'frozen');
    logDecision(ctx, 'PostToolUse', session, decision, { phase: 'frozen', subagent: isSubagent });
    if (!isSubagent) injectOnce(ctx, frozen);
    return json({ continue: false, stopReason: STOP_REASON });
  }

  if (decision.action === 'wait' && !isSubagent && wantsResume(ctx, session, decision)) {
    store.updateSession(ctx.paths, session.sessionId, { resumeScheduledFor: decision.resumeAt });
    logDecision(ctx, 'PostToolUse', session, decision);
    return json({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: resumeInstruction(ctx, decision.resumeAt, 'continue') } });
  }
  return null;
}

function onStop(ctx, input, session) {
  // Blocking the stop once gives the model a chance to schedule its resume with CronCreate.
  if (session.phase === 'freezing' && !session.resumeInstructionSent && !input.stop_hook_active) {
    store.updateSession(ctx.paths, session.sessionId, { resumeInstructionSent: true });
    return json({ decision: 'block', reason: resumeInstruction(ctx, session.pendingResumeAt, 'pause') });
  }
  if (FROZEN_PHASES.has(session.phase)) {
    const frozen = session.phase === 'freezing'
      ? store.updateSession(ctx.paths, session.sessionId, { phase: 'frozen' })
      : session;
    injectOnce(ctx, frozen);
    return null;
  }

  const decision = evaluate(ctx, session);
  if (decision.action === 'none') return null;
  if (ctx.config.dryRun) {
    logDecision(ctx, 'Stop', session, decision, { dryRun: true });
    return null;
  }

  const canAsk = !input.stop_hook_active && wantsResume(ctx, session, decision);
  if (decision.action === 'compact' || decision.action === 'hold') {
    if (canAsk) {
      freeze(ctx, session.sessionId, decision, 'freezing');
      store.updateSession(ctx.paths, session.sessionId, { resumeInstructionSent: true });
      logDecision(ctx, 'Stop', session, decision, { phase: 'freezing' });
      return json({ decision: 'block', reason: resumeInstruction(ctx, decision.resumeAt, 'pause') });
    }
    const frozen = freeze(ctx, session.sessionId, decision, 'frozen');
    logDecision(ctx, 'Stop', session, decision, { phase: 'frozen' });
    injectOnce(ctx, frozen);
    return null;
  }
  if (decision.action === 'wait' && canAsk) {
    store.updateSession(ctx.paths, session.sessionId, { resumeScheduledFor: decision.resumeAt });
    logDecision(ctx, 'Stop', session, decision);
    return json({ decision: 'block', reason: resumeInstruction(ctx, decision.resumeAt, 'end') });
  }
  return null;
}

function onUserPromptSubmit(ctx, input, session) {
  if (!FROZEN_PHASES.has(session.phase)) return null;
  // The `/compact` typed by the injector must not unfreeze the session.
  if (String(input.prompt || '').trim().startsWith('/compact')) return null;
  store.updateSession(ctx.paths, session.sessionId, {
    ...CLEARED_FREEZE,
    phase: 'running',
    suppressedUntil: Number.isFinite(session.pendingResumeAt) ? session.pendingResumeAt : null,
  });
  log(ctx, { event: 'UserPromptSubmit', sessionId: session.sessionId, action: 'unfrozen-by-user' });
  return json({ systemMessage: UNFREEZE_MESSAGE });
}

function onCompacted(ctx, event, session) {
  const patch = { ...CLEARED_FREEZE, phase: 'running', compactedAt: ctx.now };
  if (FROZEN_PHASES.has(session.phase) && Number.isFinite(session.pendingResumeAt)) patch.compactedFor = session.pendingResumeAt;
  store.updateSession(ctx.paths, session.sessionId, patch);
  if (FROZEN_PHASES.has(session.phase)) log(ctx, { event, sessionId: session.sessionId, action: 'compacted' });
  return null;
}

function onSessionStart(ctx, input, session) {
  const root = ctx.env.CLAUDE_PLUGIN_ROOT;
  if (root) {
    fs.mkdirSync(path.dirname(ctx.paths.pluginRootFile), { recursive: true });
    fs.writeFileSync(ctx.paths.pluginRootFile, root);
  }
  if (input.source === 'compact') return onCompacted(ctx, 'SessionStart', session);
  if (input.source === 'startup' && !fs.existsSync(ctx.paths.shimFile)) return json({ systemMessage: SETUP_HINT });
  return null;
}

/**
 * Handle one hook event. Returns `{ stdout }` to print, or null for no output.
 * `ctx` = { config, paths, now (epoch seconds), env, spawnFn }.
 */
function handleEvent(event, input, ctx) {
  if (!input || !input.session_id) return null;
  if (!ctx.config.enabled && event !== 'SessionStart') return null;
  const session = loadSession(ctx, input.session_id);
  const isSubagent = Boolean(input.agent_id);

  switch (event) {
    case 'PreToolUse': return onPreToolUse(ctx, input, session, isSubagent);
    case 'PostToolUse': return onPostToolUse(ctx, input, session, isSubagent);
    case 'Stop': return onStop(ctx, input, session);
    case 'UserPromptSubmit': return onUserPromptSubmit(ctx, input, session);
    case 'PreCompact':
      return FROZEN_PHASES.has(session.phase) && ctx.config.summaryInstructions ? { stdout: SUMMARY_INSTRUCTIONS } : null;
    case 'PostCompact': return onCompacted(ctx, event, session);
    case 'SessionStart': return onSessionStart(ctx, input, session);
    default: return null;
  }
}

module.exports = { handleEvent, SUMMARY_INSTRUCTIONS };
