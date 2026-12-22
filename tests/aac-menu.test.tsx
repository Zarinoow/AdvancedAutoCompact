// The `/aac` menu, run by the engine itself: `claude plugin test .`
// (`npm test` runs the Node tests; this one needs Claude Code).

import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { AacGroup, AacSetting } from '../types'

const tokenChoices = Array.from({ length: 101 }, (_, i) => ({ value: `${i * 10_000}tokens`, label: `${i * 10}k tokens` }))

const timeChoices = Array.from({ length: 48 }, (_, i) => {
  const time = `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`
  return { value: time, label: time }
})

const GROUPS: AacGroup[] = [
  { name: 'general', aliases: [], label: 'General', settings: ['enabled', 'context'] },
  { name: 'work', aliases: ['hours'], label: 'Work hours', settings: ['work-start'] },
  { name: 'resume', aliases: [], label: 'Auto resume', settings: ['resume-prompt'] },
]

const SETTINGS: AacSetting[] = [
  {
    group: 'general', groupLabel: 'General', name: 'enabled', aliases: ['enable'], label: 'Plugin enabled', help: 'Turns the plugin on or off.',
    kind: 'bool', value: 'on', display: 'on', isSlider: false, bigStep: 1,
    choices: [{ value: 'off', label: 'off' }, { value: 'on', label: 'on' }],
  },
  {
    group: 'general', groupLabel: 'General', name: 'context', aliases: ['min-context'], label: 'Minimum context', help: 'No compaction below this context size.',
    kind: 'tokens', value: '250000tokens', display: '250k tokens', isSlider: true, bigStep: 10, choices: tokenChoices,
  },
  {
    group: 'work', groupLabel: 'Work hours', name: 'work-start', aliases: ['start'], label: 'Work start', help: 'Start of your working hours.',
    kind: 'time', value: '08:00', display: '08:00', isSlider: true, bigStep: 4, choices: timeChoices,
  },
  {
    group: 'resume', groupLabel: 'Auto resume', name: 'resume-prompt', aliases: ['prompt'], label: 'Resume prompt', help: 'Text typed to resume.',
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
function engine(on: On, setErrors: string[] = []): string[][] {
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
        ? JSON.stringify({ groups: GROUPS, settings: SETTINGS })
        : args[0] === 'set'
          ? JSON.stringify({ isSaved: setErrors.length === 0, errors: setErrors })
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
  expect(runs).toContainEqual(['set', 'context', '270000tokens'])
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
    expect(await ui.find({ type: 'Text', text: /^Work hours$/ })).toBeDefined()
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

test('/aac work opens the menu on the work hours alone, without section headers', async ($, on) => {
  const runs = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const { text } = await $.command.run({ ...AAC, args: 'work' })
  expect(text).toMatch(/^Work hours menu opened/)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Work start/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Minimum context/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^Work hours$/ })).toBeUndefined()
  await ui.press({ key: 'work-start-inc' })
  expect(runs).toContainEqual(['set', 'work-start', '08:30'])
  await ui.unmount()
})

test('/aac work 8h-23h mon-fri goes straight to the back end', async ($, on) => {
  const runs = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ ...AAC, args: 'work 8h-23h mon-fri' })
  expect(runs).toEqual([['work', '8h-23h', 'mon-fri']])
})

test('the picker says so when its value could not be saved', async ($, on) => {
  engine(on, ['context: disk full'])
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(String(e.text))
    return { value: undefined }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ ...AAC, args: 'context' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'inc' })
  await ui.press({ key: 'save' })
  expect(toasts).toEqual(['Minimum context not saved: context: disk full'])
  await ui.unmount()
})

test('the picker confirms a saved value', async ($, on) => {
  engine(on)
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(String(e.text))
    return { value: undefined }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ ...AAC, args: 'context' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'inc' })
  await ui.press({ key: 'save' })
  expect(toasts).toEqual(['Minimum context: 260k tokens'])
  await ui.unmount()
})
