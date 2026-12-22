import { createContext, type ReactNode, useContext } from 'react'

export interface PaletteRow {
  readonly id: string
  readonly icon: ReactNode
  readonly title: string
  readonly description?: string
  readonly trailing?: ReactNode
  readonly disabled?: boolean
  readonly onActivate: () => void
}

export interface PaletteSubmit {
  readonly label: string
  readonly disabled: boolean
  readonly onSubmit: () => void
}

export interface ProjectPaletteContextValue {
  readonly label: string
  readonly listId: string
  readonly rows: readonly PaletteRow[]
  /** The highlighted row, or the first enabled one when the palette auto-highlights. */
  readonly active: PaletteRow | null
  readonly chosen: PaletteRow | null
  readonly submit: PaletteSubmit | undefined
  readonly onTab: ((active: PaletteRow | null) => boolean) | undefined
  readonly onBack: (() => void) | undefined
  readonly optionId: (row: PaletteRow) => string
  readonly highlight: (row: PaletteRow | null) => void
  readonly move: (offset: 1 | -1) => void
  readonly enter: (forceSubmit: boolean) => void
}

export const ProjectPaletteContext = createContext<ProjectPaletteContextValue | null>(null)

export function useProjectPalette(): ProjectPaletteContextValue {
  const value = useContext(ProjectPaletteContext)
  if (value === null) throw new Error('useProjectPalette must be used inside a ProjectPalette')
  return value
}
