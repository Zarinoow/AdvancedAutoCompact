# Advanced Auto Compact Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Claude Code plugin that freezes a session (main agent and subagents) and compacts it while the prompt cache is warm, just before the 5h/weekly usage limit is reached.

**Architecture:** A status line recorder stores rate limits, context size and cache expiry in `~/.claude/advanced-auto-compact/state`. Plugin hooks read that state, run a pure `decide()` function, freeze tool calls, ask the model to schedule an auto-resume with `CronCreate`, and type `/compact` through kitty/tmux when possible (otherwise built-in idle compaction does it).

**Tech Stack:** Node.js ≥ 18, no dependencies, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-20-advanced-auto-compact-design.md`

## Global Constraints

- Code identifiers and comments in English; README in French and English.
- No dependencies; CommonJS; Node ≥ 18.
- Hooks always exit 0 and fail open: on any internal error print nothing.
- Data root: `~/.claude/advanced-auto-compact/` or `$AAC_HOME`.
- Commit messages: no AI mention, no co-author trailer.

## Review Focus

- Missing `rate_limits` (API key users, first prompt of a session) → no action, no crash.
- `resets_at` already in the past / reading older than `maxReadingAgeMinutes` → ignored.
- Malformed or partial `config.json` → defaults merged, invalid values fall back.
- Hook stdin empty or not JSON → exit 0, no output.
- Work hours spanning midnight (`start: "20:00", end: "02:00"`) → handled by `isWithinWorkHours`.

---

### Task 1: Scaffold, paths, config, store

**Files:**
- Create: `package.json`, `.gitignore`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`
- Create: `lib/paths.js`, `lib/config.js`, `lib/store.js`
- Test: `tests/config.test.js`, `tests/store.test.js`

**Interfaces:**
- Produces: `getPaths(env = process.env) -> { home, configFile, stateDir, sessionsDir, limitsFile, logFile, shimFile, pluginRootFile }`
- Produces: `DEFAULT_CONFIG` (values verbatim from the spec), `loadConfig(paths) -> config` (deep-merge user file over defaults; wrong-typed values fall back to defaults)
- Produces: `readJson(file, fallback)`, `writeJsonAtomic(file, data)`, `readLimits(paths)`, `writeLimits(paths, limits)`, `readSession(paths, id) -> object|null`, `updateSession(paths, id, patch) -> merged`, `listSessions(paths) -> object[]`, `appendLog(paths, entry)`

- [ ] Test: `loadConfig` with no file returns `DEFAULT_CONFIG`; with `{"fiveHourThreshold": 95, "workHours": {"start": "09:00"}}` returns 95 and keeps `workHours.end === "23:00"`; with `{"fiveHourThreshold": "x"}` returns 98; with invalid JSON returns defaults.
- [ ] Test: `updateSession` merges patches; `listSessions` returns all; `writeJsonAtomic` leaves no `.tmp` file.
- [ ] Run `node --test tests/` → FAIL, implement, run → PASS.
- [ ] Commit `feat: add plugin scaffold, config and state store`.

### Task 2: Work hours, resume cron, decision

**Files:**
- Create: `lib/workhours.js`, `lib/resume.js`, `lib/decide.js`
- Test: `tests/workhours.test.js`, `tests/resume.test.js`, `tests/decide.test.js`

**Interfaces:**
- Produces: `isWithinWorkHours(date: Date, workHours) -> boolean` (local time; `end < start` means across midnight; `days` uses `Date#getDay()`)
- Produces: `cronForEpoch(epochSeconds) -> "M H D Mo *"` (local time), `buildResumeInstruction({ cron, prompt }) -> string`
- Produces: `decide({ config, limits, session, otherSessions, now }) -> { action: 'none'|'compact'|'wait'|'hold', reason, hotWindows: string[], resumeAt: number|null }` (`now` in epoch seconds; `resumeAt` set whenever a window is hot)

- [ ] Tests for `decide` (now = 1_000_000, cache expires now+3600, context 300k, five_hour 98.5 % resets now+7200, work hours all day):
  - `compact` in the base case; `none` when used 97.9; `none` when context 249_999;
  - `wait` when resets now+1800 (warm resume, inside work hours); `compact` when same but reset hour outside work hours;
  - weekly 99 → `compact`; weekly 98.9 & five_hour 50 → `none`;
  - `resumeAt` = max `resets_at` of hot windows;
  - limits `observedAt` older than 15 min → `none`; `resets_at <= now` → window ignored;
  - another session `phase: 'frozen'` + hot + small context → `hold`; `guardOtherSessions: false` → `none`;
  - `enabled: false` → `none`; limits null → `none`.
- [ ] Tests for `isWithinWorkHours` incl. midnight span and excluded day; `cronForEpoch` for a known local date.
- [ ] Run → FAIL, implement, run → PASS. Commit `feat: add compaction decision logic`.

### Task 3: Injectors

**Files:**
- Create: `lib/inject.js`
- Test: `tests/inject.test.js`

**Interfaces:**
- Produces: `detectInjector(env, config) -> { kind: 'kitty'|'tmux'|'none', target?: string, socket?: string }` — `config.injector` forces a kind; `auto` picks kitty when `KITTY_WINDOW_ID` (+ `KITTY_LISTEN_ON` used as `--to` if present), else tmux when `TMUX_PANE`, else none.
- Produces: `buildInjectCommands(injector, text) -> Array<{ cmd, args }>` — kitty: `kitty @ [--to S] send-text --match id:W <text>` then `send-text ... \r`; tmux: `send-keys -t P -l <text>` then `send-keys -t P Enter` (text and Enter split: tested to be reliable).
- Produces: `scheduleInjection(injector, text, delaySeconds, spawnFn = child_process.spawn) -> boolean` — one detached `sh -c 'sleep N; cmd1; cmd2'` with args shell-quoted.

- [ ] Tests: detection matrix; command arrays for kitty with/without socket and tmux; `scheduleInjection` calls `spawnFn` once with `detached: true` and returns false for `none`.
- [ ] Run → FAIL, implement, run → PASS. Commit `feat: add kitty and tmux injectors`.

### Task 4: Status line recorder and hooks

**Files:**
- Create: `lib/recorder.js`, `lib/handlers.js`, `lib/summary.js`, `scripts/statusline.js`, `scripts/hook.js`, `hooks/hooks.json`
- Test: `tests/recorder.test.js`, `tests/handlers.test.js`

**Interfaces:**
- Produces: `recordStatus(input, paths, now) -> void` — writes limits `{ fiveHour: {usedPercentage, resetsAt}|null, sevenDay: …, observedAt }` (only when `rate_limits` present) and session `{ contextTokens, cacheTtl, cacheExpiresAt, observedAt, model }` (`cacheExpiresAt` = `prompt_cache.expires_at`, else `observedAt + ttl`).
- Produces: `renderDefaultLine(input) -> string` e.g. `AAC 5h 41% · 7d 93% · ctx 43k`.
- Produces: `handleEvent(event, input, ctx) -> { stdout: string } | null` with `ctx = { config, paths, now, env, spawnFn }`; `SUMMARY_INSTRUCTIONS` constant.
- Session phases: `running`, `freezing` (waiting for CronCreate), `frozen`.

Handler rules (from spec):
- `PostToolUse`: if phase `freezing` and tool is `CronCreate` → `frozen`, mark `resumeScheduled`, `continue:false`. Else run `decide`; `compact`/`hold` → if auto-resume applies (hot, `resumeAt` in work hours, not yet scheduled, main thread) → phase `freezing` + `additionalContext` from `buildResumeInstruction` (resume at `resumeAt + resumeDelayMinutes*60`); otherwise phase `frozen` + `continue:false`. `wait` → `additionalContext` resume instruction once, no stop. On `frozen` in main thread → `scheduleInjection` once (`injectionScheduledAt`).
- `PreToolUse`: phase `frozen` → deny + `continue:false`; phase `freezing` → allow only `CronCreate` from the main thread, deny the rest (subagents always denied).
- `Stop`: run the same freeze logic without tool; if phase `freezing`/`frozen` → set `frozen`, schedule injection once. Never block.
- `UserPromptSubmit`: phase not `running` → `running`, clear injection flag; if still hot → `systemMessage` warning.
- `PreCompact`: phase `freezing`/`frozen` and `summaryInstructions` → stdout = `SUMMARY_INSTRUCTIONS` (plain text).
- `PostCompact`, `SessionStart` (`source: compact`) → `running`, clear flags. `SessionStart` always writes `CLAUDE_PLUGIN_ROOT` into `pluginRootFile`.
- `dryRun` → log decisions, return null. Every decision appended to the log.

- [ ] Tests (temp `AAC_HOME`): recorder writes both files and skips limits when absent; full flow: hot PostToolUse → `freezing` + instruction mentioning `CronCreate`; PreToolUse `Bash` while freezing → deny; PostToolUse `CronCreate` → `continue:false` + injection spawned once; subagent PreToolUse while frozen → deny; UserPromptSubmit → `running`; PreCompact while frozen → instructions, while running → null; `dryRun` → null; empty stdin → `scripts/hook.js` exits 0 with no output.
- [ ] Run → FAIL, implement, run → PASS. Commit `feat: add status line recorder and hook handlers`.

### Task 5: Setup and status commands

**Files:**
- Create: `scripts/setup.js`, `scripts/status.js`, `commands/setup.md`, `commands/status.md`, `templates/statusline-shim.js`
- Test: `tests/setup.test.js`

**Interfaces:**
- Produces: `runSetup({ settingsFile, paths, pluginRoot, uninstall }) -> { messages: string[] }` — backup `settings.json` once to `settings.json.aac-backup`; copy shim to `paths.shimFile`; set `statusLine = { type: 'command', command: 'node "<shimFile>"', refreshInterval: 30 }`; previous non-AAC command stored in config `chainStatusLine`; write default config if missing; write `pluginRootFile`. `uninstall` restores the previous status line.
- Shim: reads `pluginRootFile`, `require(<root>/scripts/statusline.js)`; on failure prints nothing.

- [ ] Tests: existing custom status line is chained and restored by uninstall; running setup twice keeps the original chain; config untouched when present.
- [ ] Run → FAIL, implement, run → PASS. Commit `feat: add setup and status commands`.

### Task 6: README and end-to-end check

**Files:**
- Create: `README.md` (French then English: problem, how it works, install, kitty config, config reference, limitations)

- [ ] Live test in a throwaway tmux session with `claude --plugin-dir . --model claude-haiku-5-5`, `AAC_HOME` pointing to a temp dir and thresholds lowered: verify freeze, CronCreate scheduling, `/compact` injection, PreCompact instructions, unfreeze on prompt. Also verify a subagent gets denied.
- [ ] Commit `docs: add bilingual README`.
