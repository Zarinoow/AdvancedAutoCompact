'use strict';

const fs = require('node:fs');
const path = require('node:path');
const store = require('./store');
const { decide, findHotWindows } = require('./decide');
const { isDriven, isPluginAllowed } = require('./driver');
const { scheduleTyper } = require('./typer');
const { DEFAULT_CONFIG } = require('./config');
const { isWithinWorkHours } = require('./workhours');
const { SUMMARY_INSTRUCTIONS } = require('./summary');

const STOP_REASON = 'Advanced Auto Compact: usage limit almost reached, the session is paused until it is compacted.';
const DENY_REASON = 'Advanced Auto Compact: the account usage limit is almost reached and this session is paused. Do not retry; end your turn.';
const SETUP_HINT = 'Advanced Auto Compact is installed but not set up: run /aac setup (or /advanced-auto-compact:setup) to record usage limits.';
const UNFREEZE_MESSAGE = 'Advanced Auto Compact: session resumed for this turn. If the usage limit is still close when the turn ends, the session is compacted then.';

const BLOCKED_NOTIFICATION = 'Advanced Auto Compact: notification held back because the session is paused before compaction.';

const SESSION_RETENTION_SECONDS = 7 * 24 * 3600;

const CLEARED_FREEZE = { frozenAt: null, freezeAction: null, injectionScheduledAt: null, compactDueAt: null };
const CLEARED_WINDOW = { freeTurn: false, compactedFor: null };
const CLEARED_RESUME = { resumeScheduledFor: null, resumeScheduledAt: null, resumeDueAt: null };

function json(payload) {
  return { stdout: JSON.stringify(payload) };
}

function stopOutput() {
  return json({ continue: false, stopReason: STOP_REASON });
}

function denyOutput() {
  return json({
    continue: false,
    stopReason: STOP_REASON,
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: DENY_REASON },
  });
}

function loadSession(ctx, sessionId) {
  const session = store.readSession(ctx.paths, sessionId) || { sessionId };
  return { ...session, phase: session.phase || 'running' };
}

function log(ctx, entry) {
  store.appendLog(ctx.paths, entry);
}

function isLimitClose(ctx) {
  const limits = store.readLimits(ctx.paths);
  return Boolean(limits) && findHotWindows(ctx.config, limits, ctx.now).length > 0;
}

// A limit reset early can keep the same `resetsAt`.
function forgetPastWindow(ctx, session) {
  const isTracked = Object.keys(CLEARED_WINDOW).some((key) => session[key]);
  if (!isTracked || isLimitClose(ctx)) return session;
  return store.updateSession(ctx.paths, session.sessionId, CLEARED_WINDOW);
}

function dropPastResume(ctx, session) {
  if (!Number.isFinite(session.resumeScheduledFor)) return session;
  if (ctx.now < session.resumeScheduledFor && isLimitClose(ctx)) return session;
  return store.updateSession(ctx.paths, session.sessionId, CLEARED_RESUME);
}

function evaluate(ctx, session) {
  if (session.freeTurn) return { action: 'none', reason: 'free-turn', hotWindows: [], resumeAt: null };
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

/** Terminal and Claude process, looked up once per hook run and only when needed. */
function locate(ctx) {
  if (!ctx.located) ctx.located = ctx.locate();
  return ctx.located;
}

// Claude Code attaches a mentioned file only when the prompt is typed.
function mentionsFile(prompt) {
  return /(^|\s)@\S/.test(prompt);
}

/**
 * Who runs a job: the hooks module when it is alive, else a terminal. When nobody can,
 * the job is still left to the module, which may only be late (suspend, session start).
 */
function route(ctx, sessionId, label) {
  const isAllowed = isPluginAllowed(ctx.config);
  const isAlive = isAllowed && isDriven(ctx.paths, sessionId, ctx.now);
  const byPlugin = { terminal: { kind: isAlive ? 'plugin' : 'none' }, claude: null, isTyped: false, isAlive, isLeftToPlugin: isAllowed };
  const prefersTyping = label === 'resume' && mentionsFile(ctx.config.resumePrompt);
  if (isAlive && !prefersTyping) return byPlugin;
  const { terminal, claude } = locate(ctx);
  const isTyped = terminal.kind !== 'none' && (label === 'compact' || Boolean(claude));
  if (isTyped) return { terminal, claude, isTyped, isAlive, isLeftToPlugin: false };
  return isAlive ? byPlugin : { ...byPlugin, terminal };
}

function typerEnv(ctx) {
  return { ...ctx.env, AAC_HOME: ctx.paths.home };
}

/** Compact once per freeze. Without the plugin API or a supported terminal, built-in idle compaction takes over. */
function injectOnce(ctx, session) {
  if (session.freezeAction !== 'compact' || Number.isFinite(session.injectionScheduledAt)) return;
  const { terminal, claude, isTyped, isAlive, isLeftToPlugin } = route(ctx, session.sessionId, 'compact');
  const at = ctx.now + ctx.config.injectDelaySeconds;
  let isClaimed = false;
  store.updateSession(ctx.paths, session.sessionId, (current) => {
    isClaimed = current.phase === 'frozen' && !Number.isFinite(current.injectionScheduledAt);
    return isClaimed ? { injectionScheduledAt: ctx.now, terminal: terminal.kind, compactDueAt: isLeftToPlugin ? at : null } : {};
  });
  if (!isClaimed) return;
  if (!isTyped && !isAlive) {
    log(ctx, { sessionId: session.sessionId, action: 'idle-compaction-fallback', terminal: 'none' });
    return;
  }
  if (isTyped) {
    scheduleTyper({
      label: 'compact',
      at,
      terminal,
      claude,
      text: '/compact',
      sessionId: session.sessionId,
      scheduledAt: ctx.now,
    }, typerEnv(ctx), ctx.spawnFn);
  }
  log(ctx, { sessionId: session.sessionId, action: 'inject-compact', terminal: terminal.kind });
}

/** Send the resume prompt once the limit has reset, if that time is inside work hours. */
function scheduleResumeOnce(ctx, session, decision) {
  if (!ctx.config.autoResume || !Number.isFinite(decision.resumeAt)) return;
  const isScheduled = (s) => s.resumeScheduledFor === decision.resumeAt && Number.isFinite(s.resumeScheduledAt);
  if (isScheduled(session)) return;
  const at = decision.resumeAt + ctx.config.resumeDelayMinutes * 60;
  if (!isWithinWorkHours(new Date(at * 1000), ctx.config.workHours)) {
    if (session.resumeScheduledAt) store.updateSession(ctx.paths, session.sessionId, CLEARED_RESUME);
    return;
  }

  const { terminal, claude, isTyped, isAlive, isLeftToPlugin } = route(ctx, session.sessionId, 'resume');
  let isClaimed = false;
  store.updateSession(ctx.paths, session.sessionId, (current) => {
    isClaimed = !isScheduled(current);
    return isClaimed ? { resumeScheduledFor: decision.resumeAt, resumeScheduledAt: ctx.now, resumeDueAt: isLeftToPlugin ? at : null } : {};
  });
  if (!isClaimed) return;
  if (!isTyped && !isAlive) {
    log(ctx, { sessionId: session.sessionId, action: 'auto-resume-unavailable', reason: terminal.kind === 'none' ? 'no-terminal' : 'claude-process-unknown' });
    return;
  }
  if (isTyped) {
    scheduleTyper({
      label: 'resume',
      at,
      terminal,
      claude,
      text: ctx.config.resumePrompt,
      sessionId: session.sessionId,
      scheduledAt: ctx.now,
    }, typerEnv(ctx), ctx.spawnFn);
  }
  log(ctx, { sessionId: session.sessionId, action: 'auto-resume-scheduled', resumeRunAt: at, terminal: terminal.kind });
}

/** Apply a decision. Returns true when the session is now frozen. */
function act(ctx, event, session, decision, isSubagent) {
  if (decision.action === 'none') return false;
  log(ctx, { event, sessionId: session.sessionId, subagent: isSubagent, dryRun: ctx.config.dryRun || undefined, ...decision });
  if (ctx.config.dryRun) return false;

  if (decision.action === 'wait') {
    scheduleResumeOnce(ctx, session, decision);
    return false;
  }
  // A parallel hook may have frozen it already.
  const frozen = store.updateSession(ctx.paths, session.sessionId, (current) => (current.phase === 'frozen' ? {} : {
    phase: 'frozen',
    frozenAt: ctx.now,
    freezeAction: decision.action,
    pendingResumeAt: decision.resumeAt,
    injectionScheduledAt: null,
    compactDueAt: null,
    turn: null,
  }));
  // A subagent cannot type: the main agent's next hook (or its Stop) does it.
  if (!isSubagent) injectOnce(ctx, frozen);
  scheduleResumeOnce(ctx, frozen, decision);
  return true;
}

function onPreToolUse(ctx, session, isSubagent) {
  if (session.phase !== 'frozen') return null;
  // The Stop hook does not run after `continue: false`, so the main agent types /compact from here too.
  if (!isSubagent) injectOnce(ctx, session);
  return denyOutput();
}

function onPostToolUse(ctx, session, isSubagent) {
  if (session.phase === 'frozen') {
    if (!isSubagent) injectOnce(ctx, session);
    return stopOutput();
  }
  const current = forgetPastWindow(ctx, session);
  return act(ctx, 'PostToolUse', current, evaluate(ctx, current), isSubagent) ? stopOutput() : null;
}

function onStop(ctx, session) {
  if (session.phase === 'frozen') {
    injectOnce(ctx, session);
    return null;
  }
  let current = forgetPastWindow(ctx, session);
  // A notification's turn does not continue the paused task.
  if (session.turn === 'user') current = dropPastResume(ctx, current);
  if (current.freeTurn || current.turn) current = store.updateSession(ctx.paths, session.sessionId, { freeTurn: false, turn: null });
  act(ctx, 'Stop', current, evaluate(ctx, current), false);
  return null;
}

/** Prompts Claude Code sends by itself (background task notifications…) start with a tag. */
function isSystemPrompt(prompt) {
  return /^<[a-z][a-z0-9-]*[\s>]/i.test(prompt);
}

function onUserPromptSubmit(ctx, input, session) {
  const prompt = String(input.prompt || '').trim();
  // The `/compact` typed by the plugin must not count as the user coming back.
  if (prompt.startsWith('/compact')) return null;
  if (isSystemPrompt(prompt)) {
    // A finished background agent must not wake a frozen session and spend a turn.
    if (session.phase === 'frozen') return json({ decision: 'block', reason: BLOCKED_NOTIFICATION });
    if (!session.turn) store.updateSession(ctx.paths, session.sessionId, { turn: 'system', freeTurn: false });
    return null;
  }
  store.updateSession(ctx.paths, session.sessionId, { lastUserPromptAt: ctx.now, turn: 'user' });
  dropPastResume(ctx, forgetPastWindow(ctx, session));
  if (session.phase !== 'frozen') return null;
  const isTypedByPlugin = [ctx.config.resumePrompt.trim(), DEFAULT_CONFIG.resumePrompt].includes(prompt);
  const freeTurn = !isTypedByPlugin && isLimitClose(ctx);
  store.updateSession(ctx.paths, session.sessionId, { ...CLEARED_FREEZE, phase: 'running', freeTurn });
  log(ctx, { event: 'UserPromptSubmit', sessionId: session.sessionId, action: 'unfrozen-by-user' });
  return freeTurn ? json({ systemMessage: UNFREEZE_MESSAGE }) : null;
}

// An interrupted free turn goes on with the next prompt.
function onTurnCut(ctx, session, isInterrupted) {
  store.updateSession(ctx.paths, session.sessionId, isInterrupted ? { turn: null } : { turn: null, freeTurn: false });
  return null;
}

function onCompacted(ctx, event, session) {
  const patch = { ...CLEARED_FREEZE, phase: 'running', compactedAt: ctx.now };
  const isPaused = session.phase === 'frozen' || session.freeTurn;
  if (isPaused && Number.isFinite(session.pendingResumeAt)) patch.compactedFor = session.pendingResumeAt;
  store.updateSession(ctx.paths, session.sessionId, patch);
  if (session.phase === 'frozen') log(ctx, { event, sessionId: session.sessionId, action: 'compacted' });
  return null;
}

function onSessionStart(ctx, input, session) {
  const root = ctx.env.CLAUDE_PLUGIN_ROOT;
  if (root) {
    fs.mkdirSync(path.dirname(ctx.paths.pluginRootFile), { recursive: true });
    fs.writeFileSync(ctx.paths.pluginRootFile, root);
  }
  store.pruneSessions(ctx.paths, ctx.now, SESSION_RETENTION_SECONDS);
  if (input.source === 'compact') return onCompacted(ctx, 'SessionStart', session);
  if (session.turn) store.updateSession(ctx.paths, session.sessionId, { turn: null });
  if (input.source === 'startup' && !fs.existsSync(ctx.paths.shimFile)) return json({ systemMessage: SETUP_HINT });
  return null;
}

/**
 * Handle one hook event. Returns `{ stdout }` to print, or null for no output.
 * `ctx` = { config, paths, now (epoch seconds), env, spawnFn, locate }, where `locate()`
 * returns `{ terminal, claude }` (see terminals.js and claude-process.js).
 */
function handleEvent(event, input, ctx) {
  if (!input || !input.session_id) return null;
  if (!ctx.config.enabled && event !== 'SessionStart') return null;
  const session = loadSession(ctx, input.session_id);
  const isSubagent = Boolean(input.agent_id);

  switch (event) {
    case 'PreToolUse': return onPreToolUse(ctx, session, isSubagent);
    case 'PostToolUse': return onPostToolUse(ctx, session, isSubagent);
    case 'Stop': return onStop(ctx, session);
    case 'StopFailure': return onTurnCut(ctx, session, false);
    case 'Interrupt': return onTurnCut(ctx, session, true);
    case 'UserPromptSubmit': return onUserPromptSubmit(ctx, input, session);
    case 'PreCompact':
      return session.phase === 'frozen' && ctx.config.summaryInstructions ? { stdout: SUMMARY_INSTRUCTIONS } : null;
    case 'PostCompact': return onCompacted(ctx, event, session);
    case 'SessionStart': return onSessionStart(ctx, input, session);
    default: return null;
  }
}

module.exports = { handleEvent, SUMMARY_INSTRUCTIONS };
