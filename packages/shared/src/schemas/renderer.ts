import type { Hotkey } from '@tanstack/react-hotkeys'
import type { ComponentType } from 'react'

import type { ModelReportRow } from './models.js'
import type { Section } from './navigation.js'
import type { SessionRow } from './views.js'

export interface DateRange {
  since: string
  until: string
}

export interface SplashProviderProgress {
  provider: string
  processed?: number
  done: boolean
}

export type ShortcutAction =
  Section | 'refresh' | 'toggleSidebar' | 'commandPalette' | 'summonOrb' | 'addProject' | 'newChatWithoutProject'

export type Platform = 'mac' | 'windows' | 'linux'

export interface ShortcutDef {
  action: ShortcutAction
  hotkey: Hotkey
  label: string
  /**
   * `global` is registered OS-wide by main, never by the renderer. `workspace` is registered only
   * while the Workspace is mounted.
   */
  scope?: 'global' | 'workspace'
}

export interface OnboardingStep {
  id: string
  title: string
  body: string
  icon: ComponentType<{ className?: string; strokeWidth?: number }>
}

export interface ModelTaskGroup {
  provider: string
  model: string
  modelDisplayName: string
  rows: ModelReportRow[]
}

export type SessionSort = 'cost' | 'recent' | 'turns' | 'tokens'

export interface SessionGroup {
  provider: string
  count: number
  cost: number
  rows: SessionRow[]
}

export interface ProviderOption {
  value: string
  label: string
}

export type Theme = 'light' | 'dark' | 'system'

export type SpendRow = Record<string, string | number> & { date: string }

export interface SankeyNodeData {
  name: string
  kind: 'model' | 'project'
}

export interface SankeyLinkData {
  source: number
  target: number
  value: number
}
