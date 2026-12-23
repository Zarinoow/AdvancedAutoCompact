// Run with `claude plugin test .` (not part of npm test).

import { expect, mock, test } from 'claude-code/testing'
import type { On, SessionState } from 'claude-code'

const START = 1_000_000_000
const START_S = START / 1000
const SUMMARY = [{ role: 'user' as const, text: 'Summary.', toolUses: [], toolResults: [] }]

type World = {
  id: string
  surfaces: ('terminal' | 'desktop')[]
  status: SessionState
  resumeText: string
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
    session: { phase: 'running' },
    isLogBroken: false,
    compact: () => ({ messages: SUMMARY, tokensBefore: 300_000, tokensAfter: 20_000 }),
    ...overrides,
  }
  const calls = { beats: [] as string[], driver: [] as string[][], compactions: 0, prompts: [] as string[], commands: [] as string[] }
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
    const [command, id, label] = e.argv.slice(2)
    calls.driver.push(e.argv.slice(2))
    let answer: unknown = null
    if (command === 'files') answer = { sessionFile: `/state/${id}.json`, heartbeatFile: `/state/${id}.alive` }
    if (command === 'take') {
      const isDue = Number.isFinite(world.session[`${label}DueAt`])
      if (label === 'resume') world.session = { ...world.session, resumeDueAt: null }
      answer = label === 'resume' ? { isTaken: isDue, text: world.resumeText, fallback: 'Go on.' } : { isTaken: isDue }
    }
    if (command === 'settle') world.session = { ...world.session, compactDueAt: null }
    const stdout = answer ? JSON.stringify(answer) : ''
    return { value: { exitCode: command === 'settle' && world.isLogBroken ? 1 : 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.log', () => ({ value: undefined }))
  on('session.compact', () => {
    calls.compactions += 1
    return world.compact()
  })
  on('prompt.submit', (_, e) => {
    calls.prompts.push(e.text)
    return { text: e.text }
  })
  on('command.list', () => ({ value: [{ name: 'continue-plan', description: '', source: 'user' as const }] }))
  on('command.run', { command: 'continue-plan' }, (_, e) => {
    calls.commands.push(`${e.command} ${e.args}`)
    return { text: '' }
  })
  const logged = () => calls.driver.filter(([command]) => command === 'log' || command === 'settle').map(([, , json]) => JSON.parse(json ?? '{}'))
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

test('a compaction refused by a long turn stays due, and is tried less and less often', async ($, on) => {
  const { world, calls, clock, logged } = engine(on, {
    status: BUSY,
    session: FROZEN,
    compact: () => {
      if (world.status.status === 'busy') throw new Error('a turn is running')
      return { messages: SUMMARY, tokensBefore: 2, tokensAfter: 1 }
    },
  })
  await $.session.start(TERMINAL)
  await clock.advance(1_200_000)
  expect(calls.compactions).toBeGreaterThan(5)
  expect(calls.compactions).toBeLessThan(15)
  expect(logged()).toEqual([])
  world.status = IDLE
  await clock.advance(125_000)
  expect(logged()).toEqual([{ action: 'compacted-by-plugin', before: 2, after: 1 }])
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

test('a resume waits for an idle session, but a running user turn settles it at once', async ($, on) => {
  const { world, calls, clock } = engine(on, { status: BUSY, session: { resumeDueAt: START_S + 3 } })
  const taken = () => calls.driver.filter(([command]) => command === 'take').length
  await $.session.start(TERMINAL)
  await clock.advance(20_000)
  world.status = { status: 'waiting', waitingFor: 'dialog open' }
  await clock.advance(20_000)
  expect(taken()).toBe(0)
  world.session = { ...world.session, turn: 'user' }
  await clock.advance(5_000)
  expect(taken()).toBe(1)
})

test('a slash command resumes as a command, or as the default prompt when it does not exist', async ($, on) => {
  const { world, calls, clock } = engine(on, { resumeText: '/continue-plan step 2', session: { resumeDueAt: START_S + 3 } })
  await $.session.start(TERMINAL)
  await clock.advance(10_000)
  expect(calls.commands).toEqual(['continue-plan step 2'])
  expect(calls.prompts).toEqual([])
  world.resumeText = '/missing step 2'
  world.session = { resumeDueAt: START_S + 12 }
  await clock.advance(10_000)
  expect(calls.prompts).toEqual(['Go on.'])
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
