import { type Theme, themeIsDark } from '@/renderer/platform/lib/shell'

/** The first is the default and needs no CSS override. */
export const ACCENT_IDS = ['teal', 'indigo', 'violet', 'rose', 'orange', 'emerald'] as const
export type Accent = (typeof ACCENT_IDS)[number]

/** Must match the `--primary` overrides in `assets/main.css`. */
interface AccentOption {
  readonly id: Accent
  readonly label: string
  readonly light: string
  readonly dark: string
}

const DEFAULT_ACCENT: AccentOption = { id: 'teal', label: 'Teal', light: '#007595', dark: '#06b6d4' }

export const ACCENT_OPTIONS: ReadonlyArray<AccentOption> = [
  DEFAULT_ACCENT,
  { id: 'indigo', label: 'Indigo', light: '#4f46e5', dark: '#6366f1' },
  { id: 'violet', label: 'Violet', light: '#7c3aed', dark: '#8b5cf6' },
  { id: 'rose', label: 'Rose', light: '#e11d48', dark: '#f43f5e' },
  { id: 'orange', label: 'Orange', light: '#ea580c', dark: '#f97316' },
  { id: 'emerald', label: 'Emerald', light: '#059669', dark: '#10b981' },
]

export function accentOption(id: Accent): AccentOption {
  return ACCENT_OPTIONS.find(option => option.id === id) ?? DEFAULT_ACCENT
}

export interface Appearance {
  readonly theme: Theme
  readonly accent: Accent
  readonly reduceMotion: boolean
}

/** Also reports the page background as the theme color, which the desktop shell matches the window to. */
export function applyAppearance(root: HTMLElement, appearance: Appearance, prefersDark: boolean): void {
  root.classList.toggle('dark', themeIsDark(appearance.theme, prefersDark))
  if (appearance.accent === DEFAULT_ACCENT.id) delete root.dataset.accent
  else root.dataset.accent = appearance.accent
  root.toggleAttribute('data-reduce-motion', appearance.reduceMotion)
  root.ownerDocument
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', getComputedStyle(root).getPropertyValue('--background').trim())
}

export const THEME_OPTIONS: ReadonlyArray<{ readonly value: Theme; readonly label: string }> = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]
