// The `/aac` menu, run by the engine itself: `claude plugin test .`
// (`npm test` runs the Node tests; this one needs Claude Code).

import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { AacSetting } from '../types'

const tokenChoices = Array.from({ length: 101 }, (_, i) => ({ value: String(i * 10_000), label: `${i * 10}k tokens` }))

const SETTINGS: AacSetting[] = [
  {
    name: 'enabled', aliases: ['enable'], label: 'Plugin enabled', help: 'Turns the plugin on or off.',
    kind: 'bool', value: 'on', display: 'on', isSlider: false, bigStep: 1,
    choices: [{ value: 'off', label: 'off' }, { value: 'on', label: 'on' }],
  },
  {
    name: 'context', aliases: ['min-context'], label: 'Minimum context', help: 'No compaction below this context size.',
    kind: 'tokens', value: '250000', display: '250k tokens', isSlider: true, bigStep: 10, choices: tokenChoices,
  },
  {
    name: 'resume-prompt', aliases: ['prompt'], label: 'Resume prompt', help: 'Text typed to resume.',
    kind: 'text', value: 'Continue.', display: 'Continue.', isSlider: false, bigStep: 1, choices: null,
  },
]

const PANE = {
  plugin: 'advanced-auto-compact',
  component: 'Pane',
  requestId: 'aac',
  props: {
    title: 'Advanced Auto Compact',
    isFocused: true,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 24 },
    view: {},
  },
} as const

/** `/aac <args>` as typed at the prompt. */
const AAC = { command: 'aac', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 160 } } as const

/** Stand in for the engine and for `scripts/aac.js`; returns the argument lists it was run with. */
function engine(on: On): string[][] {
  const runs: string[][] = []
  on('command.register', () => ({ value: { command: 'aac' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    const args = e.argv.slice(2)
    runs.push(args)
    const stdout =
      args[0] === 'json'
        ? JSON.stringify({ settings: SETTINGS })
        : args[0] === 'set'
          ? JSON.stringify({ isSaved: true, errors: [] })
          : 'Advanced Auto Compact disabled.'
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return runs
}

test('/aac off goes straight to the back end', async ($, on) => {
  const runs = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const { text } = await $.command.run({ ...AAC, args: 'off' })

  expect(text).toBe('Advanced Auto Compact disabled.')
  expect(runs).toEqual([['off']])
})

test('/aac context opens a slider that saves the picked value', async ($, on) => {
  const runs = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const { text } = await $.command.run({ ...AAC, args: 'context' })
  expect(text).toMatch(/Minimum context/)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^250k tokens$/ }))?.text).toBe('250k tokens')
  await ui.press({ key: 'inc' })
  await ui.press({ key: 'inc' })
  expect((await ui.find({ type: 'Text', text: /^270k tokens$/ }))?.text).toBe('270k tokens')
  await ui.press({ key: 'save' })
  expect(runs).toContainEqual(['set', 'context', '270000'])
  await ui.unmount()
})

test('/aac opens the whole menu on every surface', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ ...AAC, args: '' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /Minimum context/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Resume prompt/ })).toBeDefined()
    await ui.unmount()
  }
})

test('a click in the whole menu saves at once', async ($, on) => {
  const runs = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ ...AAC, args: '' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'enabled-inc' })
  expect(await ui.find({ type: 'Text', text: /○ off/ })).toBeDefined()
  expect(runs).toContainEqual(['set', 'enabled', 'off'])
  await ui.unmount()
})
