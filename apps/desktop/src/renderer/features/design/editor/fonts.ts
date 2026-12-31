import type { DesignTokenSet } from '@watchtower/shared/schemas/design-library'

const SYSTEM_FAMILIES = [
  { value: 'system-ui, sans-serif', label: 'System' },
  { value: 'Inter, system-ui, sans-serif', label: 'Inter' },
  { value: 'Arial, Helvetica, sans-serif', label: 'Arial' },
  { value: 'Verdana, sans-serif', label: 'Verdana' },
  { value: 'Georgia, serif', label: 'Georgia' },
  { value: '"Times New Roman", Times, serif', label: 'Times New Roman' },
  { value: 'ui-monospace, Menlo, Consolas, monospace', label: 'Monospace' },
] as const

export interface FamilyOption {
  readonly value: string
  readonly label: string
}

export const firstFamily = (value: string): string => value.split(',')[0]?.trim().replaceAll(/["']/g, '') ?? value

/** The Project's fonts, then those most computers have. */
export function familyOptions({ fonts }: DesignTokenSet): readonly FamilyOption[] {
  const own = fonts.map(({ family }) => ({ value: `"${family}", sans-serif`, label: family }))
  const taken = new Set(fonts.map(({ family }) => family.toLowerCase()))
  return [...own, ...SYSTEM_FAMILIES.filter(({ label }) => !taken.has(label.toLowerCase()))]
}
