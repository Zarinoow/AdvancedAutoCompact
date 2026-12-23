import type { EngineInterface } from 'claude-code'

// scripts/hook.js schedules the jobs in the session file, this module runs them.

const TICK_MS = 5_000
const HEARTBEAT_MS = 20_000
const COMPACT_ATTEMPTS = 3

type Session = { phase?: string; turn?: string | null; compactDueAt?: number | null; resumeDueAt?: number | null }
type Watched = { id: string; since: number; beatAt: number; sessionFile: string; heartbeatFile: string }

let watched: Watched | null = null
let isTicking = false
let lastError = ''

async function backEnd($: EngineInterface, ...args: string[]): Promise<unknown> {
  const run = await $.process.run(['node', `${$.plugin.root}/scripts/driver.js`, ...args], { timeoutMs: 15_000 })
  if (run.exitCode !== 0) throw new Error(run.stderr.trim() || 'scripts/driver.js failed')
  return run.stdout ? JSON.parse(run.stdout) : null
}

function log($: EngineInterface, id: string, entry: Record<string, unknown>): Promise<unknown> {
  return backEnd($, 'log', id, JSON.stringify(entry))
}

async function watch($: EngineInterface, now: number): Promise<Watched> {
  const id = await $.session.id()
  if (watched?.id !== id) {
    const files = (await backEnd($, 'files', id)) as Pick<Watched, 'sessionFile' | 'heartbeatFile'>
    watched = { ...files, id, since: Math.floor((now - TICK_MS) / 1000), beatAt: 0 }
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

async function tryCompact($: EngineInterface): Promise<Record<string, unknown>> {
  try {
    const result = await $.session.compact()
    if (result.skip !== undefined) return { action: 'plugin-compact-skipped', reason: result.skip }
    return { action: 'compacted-by-plugin', before: result.tokensBefore, after: result.tokensAfter }
  } catch (error) {
    return { action: 'plugin-compact-failed', error: String(error) }
  }
}

async function compact($: EngineInterface, { id, sessionFile }: Watched): Promise<void> {
  let outcome = await tryCompact($)
  for (let attempt = 2; outcome.error !== undefined && attempt <= COMPACT_ATTEMPTS; attempt += 1) {
    await $.clock.sleep(TICK_MS)
    if ((await readSession($, sessionFile)).phase !== 'frozen') return
    outcome = await tryCompact($)
  }
  await log($, id, outcome)
}

async function resume($: EngineInterface, id: string, text: string): Promise<void> {
  const { drop } = await $.prompt.submit({ text, asUser: true })
  await log($, id, drop === undefined ? { action: 'resumed-by-plugin' } : { action: 'plugin-resume-dropped', reason: drop })
}

async function tick($: EngineInterface): Promise<void> {
  if ((await $.session.surfaces()).length === 0) return
  const now = await $.clock.now()
  const current = await watch($, now)
  const session = await readSession($, current.sessionFile)
  const isDue = (at?: number | null) => typeof at === 'number' && at * 1000 <= now
  const label = isDue(session.compactDueAt) ? 'compact' : isDue(session.resumeDueAt) ? 'resume' : null
  if (!label) return

  // A turn started by the user cancels the resume: no need to wait for its end.
  const isSettled = label === 'resume' && session.turn === 'user'
  if (!isSettled && (await $.session.info()).state?.status === 'busy') return

  const job = (await backEnd($, 'take', current.id, label, String(current.since))) as { isTaken: boolean; text?: string }
  if (!job.isTaken) return
  if (label === 'compact') await compact($, current)
  else await resume($, current.id, job.text ?? '')
}

export function startDriver($: EngineInterface): void {
  $.clock.every(TICK_MS, () => {
    if (isTicking) return
    isTicking = true
    void tick($)
      .catch((error) => {
        if (String(error) !== lastError) $.ui.log(`Advanced Auto Compact: ${String(error)}`)
        lastError = String(error)
      })
      .finally(() => {
        isTicking = false
      })
  })
}
