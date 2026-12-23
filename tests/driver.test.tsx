// Run with `claude plugin test .` (not part of npm test).

import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const START = 1_000_000_000
const START_S = START / 1000
const SUMMARY = [{ role: 'user' as const, text: 'Summary.', toolUses: [], toolResults: [] }]

type World = {
  id: string
  surfaces: ('terminal' | 'desktop')[]
  status: 'idle' | 'busy'
  session: Record<string, unknown>
  isLogBroken: boolean
  compact: () => { messages: typeof SUMMARY; tokensBefore: number; tokensAfter: number } | { skip: string }
}

function engine(on: On, overrides: Partial<World> = {}) {
  const world: World = {
    id: 's1',
    surfaces: ['terminal'],
    status: 'idle',
    session: { phase: 'running' },
    isLogBroken: false,
    compact: () => ({ messages: SUMMARY, tokensBefore: 300_000, tokensAfter: 20_000 }),
    ...overrides,
  }
  const calls = { beats: [] as string[], driver: [] as string[][], compactions: 0, prompts: [] as string[] }
  const clock = mock.clock(on, { now: START })
  on('command.register', () => ({ value: { command: 'aac' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: world.id }))
  on('session.surfaces', () => ({ value: world.surfaces }))
  on('session.info', () => ({ value: { transcriptPath: '', state: { status: world.status } } }))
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
      world.session = { ...world.session, [`${label}DueAt`]: null }
      answer = label === 'resume' ? { isTaken: true, text: 'Continue.' } : { isTaken: true }
    }
    const stdout = answer ? JSON.stringify(answer) : ''
    return { value: { exitCode: command === 'log' && world.isLogBroken ? 1 : 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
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
  const logged = () => calls.driver.filter(([command]) => command === 'log').map(([, , json]) => JSON.parse(json ?? '{}'))
  return { world, calls, clock, logged }
}

const TERMINAL = { cwd: '/', surface: 'terminal', isInteractive: true } as const

test('the module tells the hooks it is alive', async ($, on) => {
  const { calls, clock } = engine(on)
  await $.session.start(TERMINAL)
  await clock.advance(5_000)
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

test('a due compaction runs once, when the session is idle', async ($, on) => {
  const { world, calls, clock, logged } = engine(on, { status: 'busy', session: { phase: 'frozen', compactDueAt: START_S + 3 } })
  await $.session.start(TERMINAL)
  await clock.advance(20_000)
  expect(calls.compactions).toBe(0)
  world.status = 'idle'
  await clock.advance(20_000)
  expect(calls.compactions).toBe(1)
  expect(logged()).toEqual([{ action: 'compacted-by-plugin', before: 300_000, after: 20_000 }])
})

test('a refused compaction is tried again while the session is frozen', async ($, on) => {
  let refusals = 1
  const { calls, clock, logged } = engine(on, {
    session: { phase: 'frozen', compactDueAt: START_S + 3 },
    compact: () => {
      if (refusals-- > 0) throw new Error('a turn is running')
      return { messages: SUMMARY, tokensBefore: 2, tokensAfter: 1 }
    },
  })
  await $.session.start(TERMINAL)
  await clock.advance(30_000)
  expect(calls.compactions).toBe(2)
  expect(logged()).toEqual([{ action: 'compacted-by-plugin', before: 2, after: 1 }])
})

test('a compaction that keeps failing is given up and logged', async ($, on) => {
  const { calls, clock, logged } = engine(on, {
    session: { phase: 'frozen', compactDueAt: START_S + 3 },
    compact: () => {
      throw new Error('no budget')
    },
  })
  await $.session.start(TERMINAL)
  await clock.advance(120_000)
  expect(calls.compactions).toBe(3)
  expect(logged()).toHaveLength(1)
  expect(logged()[0]).toMatchObject({ action: 'plugin-compact-failed' })
})

test('an unwritable log does not repeat a compaction', async ($, on) => {
  const { world, calls, clock } = engine(on, { session: { phase: 'frozen', compactDueAt: START_S + 3 } })
  world.isLogBroken = true
  await $.session.start(TERMINAL)
  await clock.advance(60_000)
  expect(calls.compactions).toBe(1)
})

test('no second try once the user is back', async ($, on) => {
  const { world, calls, clock } = engine(on, {
    session: { phase: 'frozen', compactDueAt: START_S + 3 },
    compact: () => {
      world.session = { phase: 'running' }
      throw new Error('a turn is running')
    },
  })
  await $.session.start(TERMINAL)
  await clock.advance(60_000)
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

test('a resume waits for background work, but a running user turn settles it at once', async ($, on) => {
  const { world, calls, clock } = engine(on, { status: 'busy', session: { resumeDueAt: START_S + 3 } })
  const taken = () => calls.driver.filter(([command]) => command === 'take').length
  await $.session.start(TERMINAL)
  await clock.advance(20_000)
  expect(taken()).toBe(0)
  world.session = { ...world.session, turn: 'user' }
  await clock.advance(5_000)
  expect(taken()).toBe(1)
})

test('another session in the same process gets its own files and start time', async ($, on) => {
  const { world, calls, clock } = engine(on)
  await $.session.start(TERMINAL)
  await clock.advance(5_000)
  world.id = 's2'
  world.session = { resumeDueAt: START_S - 500 }
  await clock.advance(5_000)
  expect(calls.beats).toContain('/state/s2.alive')
  const take = calls.driver.find(([command]) => command === 'take')
  expect(take?.slice(0, 3)).toEqual(['take', 's2', 'resume'])
  expect(Number(take?.[3])).toBeGreaterThan(START_S - 1)
})
