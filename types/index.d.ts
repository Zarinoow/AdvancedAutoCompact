/** One value a setting can take, as `scripts/aac.js json` lists it. */
export type AacChoice = { value: string; label: string }

/** One setting of the `/aac` menu, as `scripts/aac.js json` describes it. */
export type AacSetting = {
  name: string
  aliases: string[]
  /** The group it belongs to, and that group's label (section headers). */
  group: string
  groupLabel: string
  label: string
  help: string
  kind: 'bool' | 'tokens' | 'int' | 'time' | 'days' | 'enum' | 'text'
  /** The current value, as text `scripts/aac.js set` reads back. */
  value: string
  display: string
  isSlider: boolean
  /** How many choices PageUp/PageDown (or Shift+arrow) move by. */
  bigStep: number
  /** Every value offered, in order; null for free text. */
  choices: AacChoice[] | null
}

/** A group of settings `/aac <group>` shows and changes together. */
export type AacGroup = { name: string; aliases: string[]; label: string; settings: string[] }

/**
 * The open `/aac` pane: every setting (`all`), changed as you go, or one
 * setting's picker (`single`), saved with Enter.
 */
export type AacMenu = {
  mode: 'all' | 'single'
  settings: AacSetting[]
  /** The highlighted setting's index in `settings`. */
  cursor: number
  /** In `single` mode, the index of the choice being picked. */
  draft: number
  message: string
}

declare module 'claude-code' {
  interface PluginState {
    'advanced-auto-compact': { menu: Shaped<AacMenu | null> }
  }
}
