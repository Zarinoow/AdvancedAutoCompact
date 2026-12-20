# Advanced Auto Compact — Design

## Intent

Long Claude Code sessions regularly hit the 5-hour (and sometimes weekly) usage limit.
When the limit resets, the prompt cache (1h TTL on subscriptions) has often expired, so the
first request after the reset re-sends the whole context uncached and burns a large share of
the fresh window. The plugin compacts the conversation *while the cache is still warm*, just
before the limit is reached, so that resuming only costs the summary.

## Goals

- Compact automatically when the 5h window reaches 98% (configurable) or the weekly window
  reaches 99% (configurable).
- Skip compaction when the window resets before the prompt cache expires (warm resume is
  possible) — unless the reset falls outside the configured working hours.
- Skip compaction when the context is below 250k tokens (configurable).
- Stop the main agent **and every subagent** once compaction is decided, so nothing eats the
  remaining budget before compaction runs.
- Work in kitty, tmux, the JetBrains IDE terminal, IDE chat panels and the desktop app.
- Optional: auto-resume the work when the window resets (within working hours).
- Optional: extra summary instructions for compactions triggered by the plugin.

## Non-goals / anti-goals

- No reading of OAuth credentials or calls to private usage endpoints.
- Never change how normal (non-plugin) compactions summarize.
- Never leave the user's settings modified in a broken state.

## Findings that shaped the design (Claude Code 2.1.346)

- Usage limits are only exposed to the **status line** (`rate_limits.five_hour|seven_day`
  with `used_percentage` and `resets_at` epoch seconds). The status line also receives
  `context_window.total_input_tokens` and `prompt_cache.{ttl,expires_at}`. Hooks receive none
  of this. Plugins cannot ship a status line: the user's `statusLine` setting must point to
  the plugin's recorder.
- No hook output can run `/compact`. Lowering `autoCompactWindow` while a session runs has no
  effect (tested). A `/compact` scheduled with `CronCreate` is delivered as plain text, not as
  a command (tested). A cron prompt *does* reach the model, so it works for auto-resume.
- A `PostToolUse` hook returning `{"continue": false}` stops the turn right after a tool, and
  text typed into the terminal afterwards (`tmux send-keys`) runs `/compact` (tested).
- Built-in **idle compaction** (`idleCompaction`, default on) compacts a conversation of at
  least `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` (default 200k) after about one hour idle,
  *before* the 1h prompt cache expires, in terminal, VS Code panel and desktop sessions.

## Approaches considered

1. **Live `autoCompactWindow` change** — rejected: not reloaded by running sessions.
2. **Semi-automatic** (stop and ask the user to type `/compact`) — rejected by the user:
   subagents may keep spending while the user is away.
3. **Freeze + terminal injection, idle compaction as fallback** — chosen.

## Design

### Components

- `statusline` recorder (`scripts/statusline.js`, invoked via a stable shim in
  `~/.claude/advanced-auto-compact/statusline.js`): writes the latest reading per session and
  an account-wide rate-limit snapshot, then runs the user's previous status line command and
  prints its output (or a compact default line).
- Hook entry point (`scripts/hook.js <event>`), registered in `hooks/hooks.json` for
  `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, `SubagentStop`,
  `PreCompact`, `PostCompact`.
- Pure decision module (`lib/decide.js`): no I/O, fully unit tested.
- Injectors (`lib/inject.js`): kitty (`kitty @ send-text`), tmux (`send-keys`), none.
- `/advanced-auto-compact:setup` command: installs the shim, wires `statusLine` (keeping the
  previous command for chaining), writes a default config.
- `/advanced-auto-compact:status` command: prints the current reading and decision.

### Data

`~/.claude/advanced-auto-compact/` (override with `AAC_HOME`):
- `config.json` — user config (defaults below).
- `state/limits.json` — latest account-wide `rate_limits` + `observedAt`.
- `state/sessions/<session_id>.json` — context tokens, cache ttl/expiry, phase, timestamps.
- `aac.log` — one JSON line per decision/action.

### Decision (`decide`)

Inputs: config, limits snapshot, session snapshot, other sessions, now.

1. Ignore stale data (limits older than `maxReadingAgeMinutes`, windows already reset).
2. For each window (`five_hour` → `fiveHourThreshold`, `seven_day` → `weeklyThreshold`)
   whose `used_percentage >= threshold`: the window is *hot*.
3. No hot window → `none`.
4. Context `< minContextTokens` → `none` (but see guard below).
5. Resume time = the latest `resets_at` among windows at or above their threshold (the
   session cannot resume before all of them reset). Warm resume possible when
   `resumeAt + cacheMarginMinutes*60 <= cacheExpiresAt`. If warm resume possible **and**
   `resumeAt` is inside working hours → `wait` (do not compact; schedule auto-resume).
6. Otherwise → `compact`.
7. Guard: if another session is in phase `frozen` (awaiting compaction) and any window is
   hot, a session that would otherwise do `none` gets `hold` (freeze without compaction) so it
   does not consume the budget reserved for that compaction.

### Session phases

`running` → (`compact` decided) `frozen` → (compaction done, `PostCompact`) `compacted` →
(window reset or user prompt) `running`. `hold` sessions are `frozen` without injection.
`wait` sessions stay `running` with `resumeScheduled`.

### Hooks behaviour

- `PreToolUse` (main and subagents): if frozen → deny the call (`permissionDecision: deny`)
  and `continue: false`, except `CronCreate` while a resume is being scheduled.
- `PostToolUse` (main and subagents): evaluate `decide`; on `compact`/`hold` → set frozen,
  return `continue: false` with a `stopReason`. If auto-resume applies and is not scheduled,
  add `additionalContext` asking the model to call `CronCreate` once (one-shot at
  `resumeAt + resumeDelayMinutes`, prompt = `resumePrompt`) before stopping — for `wait`
  this does not stop the turn.
- `Stop` (main turn ended): evaluate too (covers turns without tools); if frozen and an
  injector is available → spawn a detached process that waits `injectDelaySeconds` and types
  `/compact`. Otherwise log that idle compaction will handle it.
- `UserPromptSubmit`: a prompt from the user (or a cron resume) unfreezes the session and
  shows a `systemMessage` if the limit is still hot.
- `PreCompact`: if the session is frozen by the plugin and `summaryInstructions` is on, print
  short extra instructions (current task, next steps, touched files, paused because of the
  usage limit). Normal compactions are untouched.
- `PostCompact` / `SessionStart(compact)`: mark `compacted`, clear frozen.

### Config defaults

```json
{
  "enabled": true,
  "dryRun": false,
  "fiveHourThreshold": 98,
  "weeklyThreshold": 99,
  "minContextTokens": 250000,
  "cacheMarginMinutes": 5,
  "maxReadingAgeMinutes": 15,
  "workHours": { "start": "08:00", "end": "23:00", "days": [0, 1, 2, 3, 4, 5, 6] },
  "injector": "auto",
  "injectDelaySeconds": 3,
  "autoResume": true,
  "resumeDelayMinutes": 2,
  "resumePrompt": "The usage limit has reset. Continue the task you were working on.",
  "summaryInstructions": true,
  "guardOtherSessions": true
}
```

### Builder's calls

- Node.js ≥ 18, no dependencies, `node:test` for tests.
- All code identifiers and comments in English; README in French and English.
- Hooks always exit 0 and fail open (any internal error → no output), so a plugin bug never
  blocks Claude Code.
- Limitation documented: without kitty/tmux, compaction happens ~1h after the freeze (idle
  compaction); usage from other clients in that hour may still exhaust the window.
