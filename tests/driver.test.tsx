import { expect, mock, test } from 'claude-code/testing'
import type { On, SessionState } from 'claude-code'

import { afterError, isCancellation, isRefusal, isUnknownCommand } from '../hooks/driver'

const START = 1_000_000_000
const START_S = START / 1000
const SUMMARY = [{ role: 'user' as const, text: 'Summary.', toolUses: [], toolResults: [] }]

type World = {
  id: string
  surfaces: ('terminal' | 'desktop')[]
  status: SessionState
  resumeText: string
  drop: string | null
  session: Record<string, unknown>
  isLogBroken: boolean
  compact: () => { messages: typeof SUMMARY; tokensBefore: number; tokensAfter: number } | { skip: string }
}

function engine(on: On, overrides: Partial<World> = {}) {
  const world: World = {
    id: 's1',
    surfaces: ['terminal'],
    status: { status: 'idle' },
    resumeText: 'Continue.',
    drop: null,
    session: { phase: 'running' },
    isLogBroken: false,
    compact: () => ({ messages: SUMMARY, tokensBefore: 300_000, tokensAfter: 20_000 }),
    ...overrides,
  }
  const calls = { beats: [] as string[], driver: [] as string[][], compactions: 0, prompts: [] as string[], commands: [] as string[], folders: new Set<string | undefined>() }
  const clock = mock.clock(on, { now: START })
  on('command.register', () => ({ value: { command: 'aac' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: world.id }))
  on('session.surfaces', () => ({ value: world.surfaces }))
  on('session.info', () => ({ value: { transcriptPath: '', state: world.status } }))
  on('fs.read', () => ({ value: JSON.stringify(world.session) }))
  on('fs.write', (_, e) => {
    calls.beats.push(e.path)
    return { value: undefined }
  })
  on('process.run', (_, e) => {
    calls.folders.add(e.init?.cwd)
    const [command, id, label] = e.argv.slice(2)
    calls.driver.push(e.argv.slice(2))
    let answer: unknown = null
    if (command === 'files') answer = { sessionFile: `/state/${id}.json`, heartbeatFile: `/state/${id}.alive` }
    if (command === 'take') {
      const isDue = Number.isFinite(world.session[`${label}DueAt`])
      if (label === 'resume') world.session = { ...world.session, resumeDueAt: null }
      answer = label === 'resume' ? { isTaken: isDue, text: world.resumeText, fallback: 'Go on.', lease: 9 } : { isTaken: isDue }
    }
    if (command === 'settle' && label === 'compact') world.session = { ...world.session, compactDueAt: null }
    const stdout = answer ? JSON.stringify(answer) : ''
    return { value: { exitCode: command === 'settle' && world.isLogBroken ? 1 : 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.log', () => ({ value: undefined }))
  on('session.compact', () => {
    calls.compactions += 1
    return world.compact()
  })
  on('prompt.submit', (_, e) => {
    if (world.drop) return { drop: world.drop }
    calls.prompts.push(e.text)
    return { text: e.text }
  })
  on('command.run', { command: 'continue-plan' }, (_, e) => {
    calls.commands.push(`${e.command} ${e.args}`)
    return { text: '' }
  })
  const logged = () => calls.driver.filter(([command]) => command === 'settle').map(([, , , json]) => JSON.parse(json ?? '{}'))
  return { world, calls, clock, logged }
}

const TERMINAL = { cwd: '/', surface: 'terminal', isInteractive: true } as const

const IDLE: SessionState = { status: 'idle' }
const BUSY: SessionState = { status: 'busy' }
const FROZEN = { phase: 'frozen', compactDueAt: START_S + 3 }

test('the module tells the hooks it is alive, from the start', async ($, on) => {
  const { calls, clock } = engine(on)
  await $.session.start(TERMINAL)
  await clock.settle()
  expect(calls.beats).toEqual(['/state/s1.alive'])
  await clock.advance(60_000)
  expect(calls.beats.length).toBeGreaterThan(2)
  expect(calls.compactions).toBe(0)
  expect(calls.prompts).toEqual([])
})

test('a session drawn nowhere is left alone', async ($, on) => {
  const { calls, clock } = engine(on, { surfaces: [] })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await clock.advance(60_000)
  expect(calls.beats).toEqual([])
  expect(calls.driver).toEqual([])
})

test('a due compaction runs once', async ($, on) => {
  const { calls, clock, logged } = engine(on, { session: FROZEN })
  await $.session.start(TERMINAL)
  await clock.advance(60_000)
  expect(calls.compactions).toBe(1)
  expect(logged()).toEqual([{ action: 'compacted-by-plugin', before: 300_000, after: 20_000 }])
})

test('a background agent does not hold a compaction back', async ($, on) => {
  const { calls, clock } = engine(on, { status: BUSY, session: FROZEN })
  await $.session.start(TERMINAL)
  await clock.advance(10_000)
  expect(calls.compactions).toBe(1)
})

test('a compaction refused by a running turn is tried less and less often, never given up', () => {
  let attempts = { dueAt: 1, count: 0, failures: 0, nextAt: 0 }
  const waits: number[] = []
  for (let i = 0; i < 6; i += 1) {
    attempts = afterError(attempts, new Error('a turn is running (1); the conversation compacts between turns'), 1_000)
    waits.push((attempts.nextAt - 1_000) / 1_000)
  }
  expect(waits).toEqual([15, 30, 60, 120, 120, 120])
  expect(attempts.failures).toBe(0)
})

test('a compaction that really fails is given up even beside a background agent', async ($, on) => {
  const { calls, clock, logged } = engine(on, {
    status: BUSY,
    session: FROZEN,
    compact: () => {
      throw new Error('no budget')
    },
  })
  await $.session.start(TERMINAL)
  await clock.advance(1_200_000)
  expect(calls.compactions).toBe(3)
  expect(logged()[0]).toMatchObject({ action: 'plugin-compact-failed' })
})

test('a session goes on once its only remote client has left', async ($, on) => {
  const { world, calls, clock } = engine(on, { surfaces: ['desktop'], session: { resumeDueAt: START_S + 30 } })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await clock.advance(10_000)
  world.surfaces = []
  await clock.advance(30_000)
  expect(calls.prompts).toEqual(['Continue.'])
})

test('a permission prompt uses up no attempt', async ($, on) => {
  const { world, calls, clock } = engine(on, { status: { status: 'waiting', waitingFor: 'permission prompt' }, session: FROZEN })
  await $.session.start(TERMINAL)
  await clock.advance(120_000)
  expect(calls.compactions).toBe(0)
  world.status = IDLE
  await clock.advance(5_000)
  expect(calls.compactions).toBe(1)
})

test('a compaction that keeps failing in an idle session is given up and logged', async ($, on) => {
  const { calls, clock, logged } = engine(on, {
    session: FROZEN,
    compact: () => {
      throw new Error('no budget')
    },
  })
  await $.session.start(TERMINAL)
  await clock.advance(300_000)
  expect(calls.compactions).toBe(3)
  expect(logged()).toHaveLength(1)
  expect(logged()[0]).toMatchObject({ action: 'plugin-compact-failed' })
})

test('the errors of Claude Code 2.1.354 are told apart', () => {
  const cancelled = new Error('$.session.compact: Compaction canceled.')
  const refused = new Error('$.session.compact: a turn is running (1327b4e7); the conversation compacts between turns')
  const unknown = new Error('$.command.run: no command named /nope-x in this session')
  expect([cancelled, refused, unknown].map(isCancellation)).toEqual([true, false, false])
  expect([cancelled, refused, unknown].map(isUnknownCommand)).toEqual([false, false, true])
  expect([cancelled, refused, unknown].map(isRefusal)).toEqual([false, true, false])
})

test('an unwritable log does not repeat a compaction', async ($, on) => {
  const { calls, clock } = engine(on, { session: FROZEN, isLogBroken: true })
  await $.session.start(TERMINAL)
  await clock.advance(300_000)
  expect(calls.compactions).toBe(1)
})

test('no second try once the user is back', async ($, on) => {
  const { world, calls, clock } = engine(on, {
    session: FROZEN,
    compact: () => {
      world.session = { phase: 'running', compactDueAt: null }
      throw new Error('a turn is running')
    },
  })
  await $.session.start(TERMINAL)
  await clock.advance(300_000)
  expect(calls.compactions).toBe(1)
})

test('the resume prompt is submitted once, at its time', async ($, on) => {
  const { calls, clock, logged } = engine(on, { session: { resumeDueAt: START_S + 3600 } })
  await $.session.start(TERMINAL)
  await clock.advance(3_590_000)
  expect(calls.prompts).toEqual([])
  await clock.advance(30_000)
  expect(calls.prompts).toEqual(['Continue.'])
  expect(logged()).toEqual([{ action: 'resumed-by-plugin' }])
})

test('a compaction still refused does not block a due resume', async ($, on) => {
  const { calls, clock } = engine(on, {
    session: { ...FROZEN, resumeDueAt: START_S + 6 },
    compact: () => {
      throw new Error('no')
    },
  })
  await $.session.start(TERMINAL)
  await clock.advance(20_000)
  expect(calls.prompts).toEqual(['Continue.'])
})

test('a resume does not wait for a background agent', async ($, on) => {
  const { calls, clock } = engine(on, { status: BUSY, session: { turn: null, resumeDueAt: START_S + 3 } })
  await $.session.start(TERMINAL)
  await clock.advance(10_000)
  expect(calls.prompts).toEqual(['Continue.'])
})

test('a resume waits for a notification turn or an open dialog, but a user turn settles it at once', async ($, on) => {
  const { world, calls, clock } = engine(on, { status: BUSY, session: { turn: 'system', resumeDueAt: START_S + 3 } })
  const taken = () => calls.driver.filter(([command]) => command === 'take').length
  await $.session.start(TERMINAL)
  await clock.advance(20_000)
  world.session = { ...world.session, turn: null }
  world.status = { status: 'waiting', waitingFor: 'dialog open' }
  await clock.advance(20_000)
  expect(taken()).toBe(0)
  world.session = { ...world.session, turn: 'user' }
  await clock.advance(5_000)
  expect(taken()).toBe(1)
})

test('a resume that could not be sent is handed back to be tried again', async ($, on) => {
  const { calls, clock, logged } = engine(on, { drop: 'host limit', session: { resumeDueAt: START_S + 3 } })
  await $.session.start(TERMINAL)
  await clock.advance(10_000)
  const retry = calls.driver.find(([command]) => command === 'retry')
  expect(retry?.[1]).toBe('s1')
  expect(retry?.[2]).toMatch(/host limit/)
  expect(retry?.[3]).toBe('9')
  expect(logged()).toEqual([])
})

test('a slash command resumes as a command', async ($, on) => {
  const { calls, clock, logged } = engine(on, { resumeText: '/continue-plan step 2', session: { resumeDueAt: START_S + 3 } })
  await $.session.start(TERMINAL)
  await clock.advance(10_000)
  expect(calls.commands).toEqual(['continue-plan step 2'])
  expect(calls.prompts).toEqual([])
  expect(logged()).toEqual([{ action: 'resumed-by-plugin' }])
})

test('scripts run from the plugin folder, since the working directory may be gone', async ($, on) => {
  const { calls, clock } = engine(on)
  await $.session.start(TERMINAL)
  await $.command.run({ command: 'aac', args: 'off', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 160 } })
  await clock.advance(10_000)
  expect(calls.folders.size).toBe(1)
  expect([...calls.folders][0]).toBeDefined()
})

test('each session keeps the time it was opened', async ($, on) => {
  const { world, calls, clock } = engine(on, { status: BUSY, session: { resumeDueAt: START_S + 3 } })
  const since = () => Number(calls.driver.filter(([command]) => command === 'take').at(-1)?.[3])
  await $.session.start(TERMINAL)
  await clock.advance(600_000)
  world.status = IDLE
  await clock.advance(10_000)
  expect(since()).toBeLessThan(START_S + 1)

  world.id = 's2'
  world.session = { resumeDueAt: START_S }
  await clock.advance(10_000)
  expect(calls.beats).toContain('/state/s2.alive')
  expect(since()).toBeGreaterThan(START_S + 500)
})
