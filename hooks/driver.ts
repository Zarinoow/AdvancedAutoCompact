import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

const TICK_MS = 5_000
const HEARTBEAT_MS = 20_000
const RETRY_MS = 15_000
const MAX_RETRY_MS = 120_000
const MAX_FAILURES = 3

type Session = { turn?: string | null; compactDueAt?: number | null; resumeDueAt?: number | null }
type Watched = { id: string; since: number; beatAt: number; sessionFile: string; heartbeatFile: string }
type Job = { isTaken: boolean; text?: string; fallback?: string; lease?: number }
type Attempts = { dueAt: number; count: number; failures: number; nextAt: number }

// Outlives a plugin reload, but not the process: a reopened session starts over.
const watching = atom({ plugin: 'advanced-auto-compact', key: 'watching' } as const, null, { shape: 'watching-1' })

let watched: Watched | null = null
let attempts: Attempts = { dueAt: 0, count: 0, failures: 0, nextAt: 0 }
let isTicking = false
let isResuming = false
let isDrawn = false
let lastError = ''

// The API gives these errors no code, only a text.
export const isCancellation = (error: unknown): boolean => /compaction cancell?ed/i.test(String(error))
export const isRefusal = (error: unknown): boolean => /a turn is running/i.test(String(error))
export const isUnknownCommand = (error: unknown): boolean => /no command named/i.test(String(error))

async function backEnd($: EngineInterface, ...args: string[]): Promise<unknown> {
  // The session's working directory may be gone.
  const run = await $.process.run(['node', `${$.plugin.root}/scripts/driver.js`, ...args], { cwd: $.plugin.root, timeoutMs: 15_000 })
  if (run.exitCode !== 0) throw new Error(run.stderr.trim() || 'scripts/driver.js failed')
  return run.stdout ? JSON.parse(run.stdout) : null
}

function report($: EngineInterface, error: unknown): void {
  if (String(error) !== lastError) $.ui.log(`Advanced Auto Compact: ${String(error)}`)
  lastError = String(error)
}

async function openedAt($: EngineInterface, id: string, now: number): Promise<number> {
  const known = await read($, watching)
  if (known?.id === id) return known.since
  const since = Math.floor((now - TICK_MS) / 1000)
  await update($, watching, () => ({ id, since }))
  return since
}

async function watch($: EngineInterface, now: number): Promise<Watched> {
  const id = await $.session.id()
  if (watched?.id !== id) {
    const files = (await backEnd($, 'files', id)) as Pick<Watched, 'sessionFile' | 'heartbeatFile'>
    watched = { ...files, id, since: await openedAt($, id, now), beatAt: 0 }
  }
  if (now - watched.beatAt >= HEARTBEAT_MS) {
    await $.fs.write(watched.heartbeatFile, String(Math.floor(now / 1000)))
    watched.beatAt = now
  }
  return watched
}

async function readSession($: EngineInterface, file: string): Promise<Session> {
  try {
    return JSON.parse(await $.fs.read(file)) as Session
  } catch {
    return {}
  }
}

function take($: EngineInterface, { id, since }: Watched, label: 'compact' | 'resume'): Promise<Job> {
  return backEnd($, 'take', id, label, String(since)) as Promise<Job>
}

async function tryCompact($: EngineInterface): Promise<Record<string, unknown>> {
  try {
    const result = await $.session.compact()
    if (result.skip !== undefined) return { action: 'plugin-compact-skipped', reason: result.skip }
    return { action: 'compacted-by-plugin', before: result.tokensBefore, after: result.tokensAfter }
  } catch (error) {
    if (isCancellation(error)) return { action: 'plugin-compact-cancelled' }
    return { action: 'plugin-compact-failed', error: String(error) }
  }
}

// A refusal costs nothing; a failure may have spent a request over the whole context.
export function afterError(previous: Attempts, error: unknown, now: number): Attempts {
  return {
    ...previous,
    count: previous.count + 1,
    failures: previous.failures + (isRefusal(error) ? 0 : 1),
    nextAt: now + Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** previous.count),
  }
}

async function compact($: EngineInterface, current: Watched, dueAt: number, now: number): Promise<void> {
  if (attempts.dueAt !== dueAt) attempts = { dueAt, count: 0, failures: 0, nextAt: 0 }
  if (now < attempts.nextAt || !(await take($, current, 'compact')).isTaken) return

  const outcome = await tryCompact($)
  if (outcome.error !== undefined) {
    attempts = afterError(attempts, outcome.error, now)
    if (attempts.failures < MAX_FAILURES) return
  }
  attempts.nextAt = Infinity
  await backEnd($, 'settle', current.id, 'compact', JSON.stringify(outcome))
}

async function send($: EngineInterface, { text = '', fallback = '' }: Job): Promise<{ unknownCommand?: string }> {
  const [, command, args = ''] = /^\/(\S*)\s*([\s\S]*)$/.exec(text.trim()) ?? []
  if (command !== undefined) {
    try {
      await $.command.run({ command, args })
      return {}
    } catch (error) {
      if (!isUnknownCommand(error)) throw error
    }
  }
  // Claude Code refuses a plugin's prompt that starts with a slash.
  const { drop } = await $.prompt.submit({ text: command === undefined ? text : fallback, asUser: true })
  if (drop !== undefined) throw new Error(drop)
  return command === undefined ? {} : { unknownCommand: command }
}

async function resume($: EngineInterface, id: string, job: Job): Promise<void> {
  let sent: { unknownCommand?: string }
  try {
    sent = await send($, job)
  } catch (error) {
    await backEnd($, 'retry', id, String(error), String(job.lease))
    return
  }
  await backEnd($, 'settle', id, 'resume', JSON.stringify({ action: 'resumed-by-plugin', ...sent }), String(job.lease))
}

async function tick($: EngineInterface): Promise<void> {
  // Empty under `claude -p`, but also once the only remote client has left.
  isDrawn ||= (await $.session.surfaces()).length > 0 || (await read($, watching)) !== null
  if (!isDrawn) return
  const now = await $.clock.now()
  const current = await watch($, now)
  const { turn, compactDueAt, resumeDueAt } = await readSession($, current.sessionFile)
  const isDue = (at?: number | null): at is number => typeof at === 'number' && at * 1000 <= now
  if (!isDue(compactDueAt) && !isDue(resumeDueAt)) return

  const { state } = await $.session.info()
  const isIdle = !state || state.status === 'idle'
  const isAsking = state?.status === 'waiting' && state.waitingFor !== 'dialog open'

  // `busy` may be a background agent alone, which prevents neither job.
  if (isDue(compactDueAt) && !isAsking) await compact($, current, compactDueAt, now)

  // A turn started by the user cancels the resume: no need to wait for its end.
  const isAgentAlone = state?.status === 'busy' && !turn
  if (!isResuming && isDue(resumeDueAt) && (isIdle || isAgentAlone || turn === 'user')) {
    const job = await take($, current, 'resume')
    if (!job.isTaken) return
    isResuming = true
    // Not awaited: a command can last a whole turn, and the heartbeat must go on.
    void resume($, current.id, job)
      .catch((error) => report($, error))
      .finally(() => {
        isResuming = false
      })
  }
}

export function startDriver($: EngineInterface): void {
  const run = () => {
    if (isTicking) return
    isTicking = true
    void tick($)
      .catch((error) => report($, error))
      .finally(() => {
        isTicking = false
      })
  }
  run()
  $.clock.every(TICK_MS, run)
}
