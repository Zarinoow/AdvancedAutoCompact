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
- Optional: auto-resume the work when the window resets (within working hours, kitty/tmux).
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
  a command (tested). (A cron prompt does reach the model, but see the revision below.)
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
- Resume waiter (`lib/resume.js`, `scripts/resume-waiter.js`).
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

`running` → (`compact` or `hold` decided) `frozen` → (`PostCompact`, or a prompt from the user)
`running`. `hold` sessions are frozen without typing `/compact`. `wait` sessions stay
`running` with a resume scheduled. After a plugin compaction, `compactedFor` stops the
same usage window from triggering another one.

### Hooks behaviour

- `PreToolUse` (main and subagents): if frozen → deny the call (`permissionDecision: deny`)
  and `continue: false`. From the main agent it also types `/compact` (once): the `Stop`
  hook does not run after `continue: false`.
- `PostToolUse` (main and subagents): evaluate `decide`; on `compact`/`hold` → freeze, return
  `continue: false`, type `/compact` from the main agent, schedule the resume. On `wait` →
  schedule the resume only.
- `Stop` (main turn ended): same evaluation, covers turns without tools.
- `UserPromptSubmit`: a human prompt unfreezes the session for one turn (`freeTurn`), and
  `Stop` evaluates again. Once no window is close to its limit, it cancels the resume. Prompts Claude Code sends
  by itself (they start with a tag, e.g. `<task-notification>`) are blocked while frozen.
  The typed `/compact` is ignored.
- `PreCompact`: if the session is frozen by the plugin and `summaryInstructions` is on, print
  short extra instructions. Normal compactions are untouched.
- `PostCompact` / `SessionStart(compact)`: back to `running`, record `compactedFor`.

### Auto-resume

A detached `scripts/resume-waiter.js` waits (wall-clock checks every 30 s, safe across
suspend) until `resumeAt + resumeDelayMinutes`, then types `resumePrompt` through kitty or
tmux, only if Claude Code is still the foreground process of that terminal and the session
still expects this resume (see the free turn revision below). Without kitty or tmux there is no auto-resume.

### Revision (after live tests)

The first version asked the model, through hook `additionalContext`, to schedule its own
resume with `CronCreate`. Live tests showed the model rightly treats such hook text as
untrusted and ignores it (even with a CLAUDE.md line), and that this extra turn spent budget
after the decision. It was replaced by the terminal waiter above, and the freeze became
immediate. Live tests also showed the `Stop` hook does not fire after `continue: false`, and
that a finishing background agent arrives as a `UserPromptSubmit`, hence the rules above.

### Revision (free turn and early resets, 2026-12-23)

A prompt in a frozen session used to disable the plugin until `resetsAt` and cancel the
resume. With the weekly window this lasted days, and it outlived a limit reset early, which
can keep the same `resetsAt`.

- A prompt now grants one turn. The resume stays scheduled, so it also covers a turn cut by
  the limit itself, which never reaches `Stop`.
- `freeTurn` and `compactedFor` are dropped as soon as no window is above its threshold.
  `resetsAt` alone never keeps the plugin off.
- The resume is cancelled by a human prompt, or by the end of a turn the user started, once
  its window has reset. A turn started by a notification does not cancel it.
- The typer types only if the session still holds the `scheduledAt` of its job, and never
  types a resume into a running turn (`turn`, ended by `Stop`, `StopFailure`, `Interrupt` or
  a freeze).
- An interrupted free turn goes on with the next human prompt; a notification ends it. The
  resume prompt typed by the plugin never gets one.
- A status line repeating its session's last reading does not replace a newer reading from
  another session: it would look like an early reset.
- Session updates take a lock, since parallel hooks and the status line rewrite one file.
- A `hold` session no longer holds the others: it has no compaction to protect.
- Accepted: the resume is typed even if the last turn before the reset finished the work.
- Rejected: a manual `/aac rearm` command, easy to forget at the moment it matters.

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

## Revision: more terminals

Typing (`/compact` and the resume prompt) goes through one detached Node process, `scripts/typer.js`, for every terminal, so it needs no POSIX shell. `lib/terminals.js` detects the terminal from its environment (tmux, WezTerm, kitty, Konsole, iTerm2, Terminal.app, Windows console, in that order) and builds the commands: `tmux send-keys`, `wezterm cli send-text`, `kitty @ send-text`, Konsole's D-Bus `sendText` (needs `EnableSecuritySensitiveDBusAPI=true`), AppleScript for the two macOS terminals, and `WriteConsoleInput` from PowerShell on Windows. `lib/claude-process.js` finds the CLI process by walking up from the hook; before typing, the typer checks that this process still owns its terminal's foreground process group (on Windows: that it is still alive). Konsole was verified live; WezTerm, the macOS terminals and Windows are untested.

## Revision: plugin API (2026-12-23)

IDE terminals (JetBrains among them) cannot be typed into, so they had no `/compact` and no
auto-resume. A hooks module can call `$.session.compact()` and `$.prompt.submit()` instead.

Approaches:

- **Picked:** the hooks keep every decision and write due times (`compactDueAt`,
  `resumeDueAt`) to the session file; `hooks/driver.ts` polls it and runs them.
- Moving the decisions into the module: one runtime less, but a rewrite of tested code, and
  nothing left for versions of Claude Code without the API.
- One long timer per job in the module: lost on a reload.

How it works:

- The module writes a heartbeat every 20 s. The hooks give it the job when the heartbeat is
  under 60 s old, else they start the typer. A job belongs to one of them, never to both.
  When neither can act, the due time is written anyway: the module may only be late (wake-up,
  session start), and an IDE terminal has no other way to resume.
- Clearing a due time cancels the job, so the existing rules (prompt, compaction, early
  reset) needed no second mechanism.
- `scripts/driver.js take` checks a due job against the current settings. A
  compaction stays due until it is settled. A resume is leased for two minutes under the session
  lock: it runs once, and comes back if a timeout or a reload cuts its sending short.
- Taking a resume lifts the freeze: a command that runs as a fork may not raise
  `UserPromptSubmit`, which does it otherwise.
- A compaction does not wait for an idle session: `busy` also covers a background agent alone,
  which does not prevent it, and the cache would expire meanwhile. A refusal is tried again
  after 15 s, then less and less often, up to every 2 minutes. Any other error may
  have spent a request over the whole context: the third one ends the job, even beside an agent.
  A permission prompt uses up no attempt.
  Esc during the compaction ends the job too.
- A resume does not wait for a background agent either, only for a notification's turn or an
  open dialog. During a turn the user started it is dropped, since the user is back. When it
  cannot be sent, it is tried again after 30 s and 60 s, unless the user came back.
- A job missed while the session was closed is dropped when the session is reopened. The
  opening time is kept in `$.state`, which outlives a plugin reload but not the process.
  `$.session.usage().startedAt` does not fit: it is the first launch of a resumed session.
  After a suspend the session is still open: the resume runs on wake-up, if within work hours.
- `$.prompt.submit()` refuses a text starting with `/`: it goes through `$.command.run()`,
  which knows the aliases that `$.command.list()` leaves out. An unknown command is replaced
  by the default resume prompt, and logged. It does not
  attach `@file` mentions either, so such a prompt is typed when a terminal allows it.
- A session that never drew anywhere (`claude -p`) gets no heartbeat. One whose remote client
  has left goes on.
- `injector` gains `plugin`; choosing a terminal or `none` turns the API off. A job already
  given to the module is finished after a terminal is chosen, but dropped by `none`.
- The scripts run from the plugin folder: `node` cannot start in a deleted worktree.

Verified live on Claude Code 2.1.354, without a detectable terminal: freeze, compaction with
the summary instructions, resume after the reset (text and slash command), a draft in the
prompt box kept, compaction while a background agent runs and after a lost heartbeat, and a
compaction kept through a permission prompt and a plugin reload. The desktop app, IDE chat panels and a real suspend are untested.
