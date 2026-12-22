// The `/aac` command: change the plugin's settings from the prompt (`/aac on`,
// `/aac context 300`) or in a menu pane drawn above it (`/aac`, `/aac context`).
// Reading, checking and writing the config is `scripts/aac.js`'s job; this
// module only draws the menu and turns keys into values.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AacGroup, AacMenu, AacSetting } from '../types'

const PANE = 'aac'
const TITLE = 'Advanced Auto Compact'
const CLI_WORDS = ['on', 'off', 'help', 'show', 'list', 'settings', 'status', 'log', 'logs', 'setup', 'uninstall', 'reset', 'json', 'set']
const KEYS = ['up', 'down', 'left', 'right', 'return', 'space', 'pageup', 'pagedown', 'home', 'end', 'h', 'j', 'k', 'l']
const LABEL_WIDTH = 24

// Change the tag when AacMenu changes: it declines what an earlier version
// stored, which outlives a reload.
const menu = atom({ plugin: 'advanced-auto-compact', key: 'menu' } as const, null, { shape: 'menu-2' })

/* ---------- the back end ---------- */

type Run = { ok: boolean; out: string }

async function cli($: EngineInterface, args: readonly string[]): Promise<Run> {
  try {
    const run = await $.process.run(['node', `${$.plugin.root}/scripts/aac.js`, ...args], { timeoutMs: 15_000 })
    return { ok: run.exitCode === 0, out: (run.exitCode === 0 ? run.stdout : run.stderr || run.stdout).trim() }
  } catch (error) {
    return { ok: false, out: `Could not run Node.js: ${String(error)}` }
  }
}

type Described = { groups: AacGroup[]; settings: AacSetting[] }

async function describe($: EngineInterface): Promise<Described | string> {
  const run = await cli($, ['json'])
  if (!run.ok) return run.out
  try {
    return JSON.parse(run.out) as Described
  } catch {
    return 'Unexpected answer from scripts/aac.js.'
  }
}

// Writes leave the menu one at a time; values changed meanwhile go together in the next one.
let pending = new Map<string, string>()
let isWriting = false

/** Write `name value` pairs; resolves to the errors, empty once everything is saved. */
async function writeValues($: EngineInterface, pairs: string[]): Promise<string[]> {
  const run = await cli($, ['set', ...pairs])
  if (!run.ok) return [run.out || 'scripts/aac.js failed']
  try {
    return (JSON.parse(run.out) as { errors: string[] }).errors
  } catch {
    return [run.out]
  }
}

async function flush($: EngineInterface): Promise<void> {
  isWriting = true
  try {
    while (pending.size > 0) {
      const batch = [...pending].flat()
      pending = new Map()
      const errors = await writeValues($, batch)
      if (errors.length > 0) await update($, menu, (m) => (m ? { ...m, message: `Not saved: ${errors.join('; ')}` } : m))
    }
  } finally {
    isWriting = false
  }
}

/** Close the picker, save its value, then say how the write went. */
async function savePicked($: EngineInterface, chosen: AacSetting): Promise<void> {
  await update($, menu, () => null)
  void $.ui.close({ id: PANE })
  const errors = await writeValues($, [chosen.name, chosen.value])
  $.ui.toast(errors.length > 0 ? `${chosen.label} not saved: ${errors.join('; ')}` : `${chosen.label}: ${chosen.display}`)
}

function save($: EngineInterface, name: string, value: string): void {
  pending.set(name, value)
  if (!isWriting) void flush($)
}

/* ---------- the menu's arithmetic ---------- */

function indexOf(setting: AacSetting): number {
  return Math.max(0, setting.choices?.findIndex((c) => c.value === setting.value) ?? 0)
}

/** The choice index `key` moves `from` to, or null when the key changes nothing. */
function step(setting: AacSetting, from: number, key: string, shift: boolean): number | null {
  const count = setting.choices?.length ?? 0
  if (count === 0) return null
  const big = setting.bigStep
  const wraps = !setting.isSlider
  let to: number
  if (key === 'home') to = 0
  else if (key === 'end') to = count - 1
  else if (key === 'pageup') to = from + big
  else if (key === 'pagedown') to = from - big
  else if (key === 'right' || key === 'l') to = from + (shift ? big : 1)
  else if (key === 'left' || key === 'h') to = from - (shift ? big : 1)
  else if ((key === 'return' || key === 'space') && wraps) to = from + 1
  else return null
  if (wraps) return ((to % count) + count) % count
  return Math.min(count - 1, Math.max(0, to))
}

function withChoice(setting: AacSetting, index: number): AacSetting {
  const choice = setting.choices?.[index]
  return choice ? { ...setting, value: choice.value, display: choice.label } : setting
}

function bar(index: number, count: number, width: number): [string, string, string] {
  const at = count <= 1 ? 0 : Math.round((index / (count - 1)) * (width - 1))
  return ['━'.repeat(at), '●', '─'.repeat(width - 1 - at)]
}

/* ---------- opening ---------- */

/** How many section headers the whole menu draws above `settings`: one per group, when it shows several. */
function headerCount(settings: readonly AacSetting[]): number {
  const groups = new Set(settings.map((s) => s.group))
  return groups.size > 1 ? groups.size : 0
}

async function openMenu(
  $: EngineInterface,
  settings: AacSetting[],
  single: AacSetting | null,
  title: string,
): Promise<string> {
  const cursor = single ? settings.findIndex((s) => s.name === single.name) : 0
  await update($, menu, () => ({
    mode: single ? 'single' : 'all',
    settings,
    cursor: Math.max(0, cursor),
    draft: single ? indexOf(single) : 0,
    message: '',
  }))
  const opened = await $.ui.open({
    id: PANE,
    title,
    focus: true,
    closeOnEscape: true,
    rows: single ? 9 : settings.length + headerCount(settings) + 4,
  })
  if (!opened.isPlaced) return ''
  return single
    ? `${single.label}: pick a value in the pane (Enter saves, Esc cancels).`
    : `${title === TITLE ? 'Settings' : title.slice(TITLE.length + 2)} menu opened (changes are saved as you go, Esc closes).`
}

/* ---------- drawing ---------- */

type Elements = ReturnType<EngineInterface['ui']['resolve']>

function sliderRow(el: Elements, setting: AacSetting, index: number, width: number) {
  const { Text } = el
  const [done, knob, rest] = bar(index, setting.choices?.length ?? 1, width)
  return (
    <Text>
      <Text color="claude">{done}</Text>
      <Text color="claude" weight="bold">{knob}</Text>
      <Text dimColor>{rest}</Text>
    </Text>
  )
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'aac',
      description: 'Configure Advanced Auto Compact (menu, on/off, context size...)',
      argumentHint: '[on|off|context [tokens]|<setting> [value]|help]',
      immediate: true,
    })
    return next(e)
  })

  on('command.run', { command: 'aac' }, async ($, e) => {
    const args = (e.args ?? '').trim().split(/\s+/).filter(Boolean)
    const word = args[0]?.toLowerCase()

    if (args.length <= 1 && !(word && CLI_WORDS.includes(word))) {
      const described = await describe($)
      if (typeof described === 'string') return { text: described, isTextDisplayOnly: true }
      const { groups, settings } = described
      const matches = (x: { name: string; aliases: string[] }) => x.name === word || x.aliases.includes(word ?? '')
      const group = word ? groups.find(matches) : undefined
      const single = word ? settings.find(matches) : undefined
      let text = ''
      if (!word) text = await openMenu($, settings, null, TITLE)
      else if (group) {
        const members = settings.filter((s) => s.group === group.name)
        text = await openMenu($, members, null, `${TITLE}: ${group.label}`)
      } else if (single?.choices) text = await openMenu($, settings, single, `${TITLE}: ${single.label}`)
      if (text) return { text, isTextDisplayOnly: true }
      // A text setting, an unknown word, or no room for the pane: the text answer.
    }

    const run = await cli($, args)
    return { text: run.out, isTextDisplayOnly: true }
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    await update($, menu, () => null)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.key', { component: 'Pane', requestId: PANE, key: KEYS }, async ($, e, next) => {
    const state = await read($, menu)
    if (!state) return next(e)
    const setting = state.settings[state.cursor]
    if (!setting) return next(e)
    const shift = Boolean(e.shift)

    if (state.mode === 'single') {
      if (e.key === 'return') {
        // The write outlasts the key's budget: it runs on after the key is taken.
        void savePicked($, withChoice(setting, state.draft))
        return {}
      }
      const key = e.key === 'up' || e.key === 'k' ? 'right' : e.key === 'down' || e.key === 'j' ? 'left' : e.key
      const to = step(setting, state.draft, key, shift)
      if (to !== null) await update($, menu, (m) => (m ? { ...m, draft: to } : m))
      return {}
    }

    if (['up', 'down', 'k', 'j'].includes(e.key)) {
      const delta = e.key === 'up' || e.key === 'k' ? -1 : 1
      const count = state.settings.length
      await update($, menu, (m) => (m ? { ...m, cursor: (m.cursor + delta + count) % count, message: '' } : m))
      return {}
    }
    if (!setting.choices) {
      await update($, menu, (m) => (m ? { ...m, message: setting.help } : m))
      return {}
    }
    const to = step(setting, indexOf(setting), e.key, shift)
    if (to === null) return {}
    const changed = withChoice(setting, to)
    save($, changed.name, changed.value)
    await update($, menu, (m) =>
      m ? { ...m, message: '', settings: m.settings.map((s, i) => (i === m.cursor ? changed : s)) } : m,
    )
    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const el = $.ui.resolve(e)
    const { Box, Text, Button } = el
    const state = await read($, menu)
    if (!state) return <Text dimColor>Type /aac to open the settings.</Text>
    const columns = e.props?.bodyColumns ?? 80
    const isTerminal = e.surface === 'terminal'
    const focusHint = isTerminal && !e.props?.isFocused ? 'Click here or press ctrl+x tab to use the keys. ' : ''

    const setDraft = (to: number) => update($, menu, (m) => (m ? { ...m, draft: to } : m))
    const change = (index: number, key: string) => async () => {
      const m = await read($, menu)
      const s = m?.settings[index]
      if (!m || !s) return
      const to = step(s, indexOf(s), key, false)
      if (to === null) return
      const changed = withChoice(s, to)
      save($, changed.name, changed.value)
      await update($, menu, (cur) => (cur ? { ...cur, cursor: index, settings: cur.settings.map((x, i) => (i === index ? changed : x)) } : cur))
    }

    if (state.mode === 'single') {
      const setting = state.settings[state.cursor]
      if (!setting?.choices) return <Text dimColor>Nothing to pick.</Text>
      const choices = setting.choices
      const width = Math.max(10, Math.min(48, columns - 4))
      const current = choices[state.draft] ?? choices[0]
      const first = choices[0]?.label ?? ''
      const last = choices[choices.length - 1]?.label ?? ''
      return (
        <Box flexDirection="column">
          <Text>
            <Text weight="bold">{setting.label}</Text>
            <Text>  </Text>
            <Text color="claude" weight="bold">{current?.label ?? ''}</Text>
          </Text>
          <Text dimColor>{setting.help}</Text>
          <Text> </Text>
          {setting.isSlider ? (
            <Box flexDirection="column">
              {sliderRow(el, setting, state.draft, width)}
              <Text dimColor>{first + ' '.repeat(Math.max(1, width - first.length - last.length)) + last}</Text>
            </Box>
          ) : (
            <Text>
              <Text dimColor>◀ </Text>
              <Text color="claude" weight="bold">{current?.label ?? ''}</Text>
              <Text dimColor> ▶</Text>
            </Text>
          )}
          <Text> </Text>
          {isTerminal ? (
            <Text dimColor>{focusHint}←→ adjust · Shift+←→ or PgUp/PgDn faster · Enter save · Esc cancel</Text>
          ) : (
            <Box flexDirection="row" gap={1}>
              <Button key="dec" onPress={() => setDraft(step(setting, state.draft, 'left', false) ?? state.draft)}>◀</Button>
              <Button key="inc" onPress={() => setDraft(step(setting, state.draft, 'right', false) ?? state.draft)}>▶</Button>
              <Button
                key="save"
                variant="primary"
                onPress={() => savePicked($, withChoice(setting, state.draft))}
              >
                Save
              </Button>
              <Button key="cancel" role="dismiss" onPress={() => $.ui.close({ id: PANE })}>Cancel</Button>
            </Box>
          )}
        </Box>
      )
    }

    const valueWidth = Math.max(8, Math.min(30, columns - LABEL_WIDTH - 20))
    const selected = state.settings[state.cursor]
    const hasHeaders = headerCount(state.settings) > 0
    return (
      <Box flexDirection="column">
        {state.settings.map((setting, index) => {
          const isSelected = index === state.cursor
          const label = setting.label.padEnd(LABEL_WIDTH).slice(0, LABEL_WIDTH)
          const header = hasHeaders && setting.group !== state.settings[index - 1]?.group ? setting.groupLabel : null
          return (
            <Box key={setting.name} flexDirection="column">
              {header ? (
                <Text dimColor weight="bold">
                  {header}
                </Text>
              ) : null}
              <Box flexDirection="row" gap={1}>
                <Box width={LABEL_WIDTH + 2} flexShrink={0}>
                  <Text color={isSelected ? 'claude' : undefined} weight={isSelected ? 'bold' : undefined}>
                    {isSelected ? '❯ ' : '  '}
                    {label}
                  </Text>
                </Box>
                {setting.isSlider ? (
                  <Text>
                    {sliderRow(el, setting, indexOf(setting), valueWidth)}
                    <Text> {setting.display}</Text>
                  </Text>
                ) : setting.kind === 'bool' ? (
                  <Text color={setting.value === 'on' ? 'success' : undefined} dimColor={setting.value !== 'on'}>
                    {setting.value === 'on' ? '● on' : '○ off'}
                  </Text>
                ) : setting.choices ? (
                  <Text>
                    <Text dimColor>◀ </Text>
                    {setting.display}
                    <Text dimColor> ▶</Text>
                  </Text>
                ) : (
                  <Text dimColor wrap="end">{setting.display}</Text>
                )}
                {!isTerminal && setting.choices ? (
                  <Box flexDirection="row" gap={1}>
                    <Button key={`${setting.name}-dec`} plain onPress={change(index, 'left')}>◀</Button>
                    <Button key={`${setting.name}-inc`} plain onPress={change(index, 'right')}>▶</Button>
                  </Box>
                ) : null}
              </Box>
            </Box>
          )
        })}
        <Text> </Text>
        <Text dimColor wrap="end">{state.message || selected?.help || ''}</Text>
        {isTerminal ? (
          <Text dimColor>{focusHint}↑↓ select · ←→ change · Shift+←→ faster · Space toggle · Esc close</Text>
        ) : null}
      </Box>
    )
  })
}
