export type AacChoice = { value: string; label: string }

export type AacSetting = {
  name: string
  aliases: string[]
  group: string
  groupLabel: string
  label: string
  help: string
  kind: 'bool' | 'tokens' | 'int' | 'time' | 'days' | 'enum' | 'text'
  value: string
  display: string
  isSlider: boolean
  bigStep: number
  choices: AacChoice[] | null
}

export type AacGroup = { name: string; aliases: string[]; label: string; settings: string[] }

export type AacMenu = {
  mode: 'all' | 'single'
  settings: AacSetting[]
  cursor: number
  draft: number
  message: string
}

/** The session the driver looks after, and when it was opened (epoch seconds). */
export type AacWatching = { id: string; since: number }

declare module 'claude-code' {
  interface PluginState {
    'advanced-auto-compact': { menu: Shaped<AacMenu | null>; watching: Shaped<AacWatching | null> }
  }
}
