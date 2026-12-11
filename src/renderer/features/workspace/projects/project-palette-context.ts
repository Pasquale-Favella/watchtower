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

/** The palette's options and keyboard state, shared by its input, option list and footer. */
export interface ProjectPaletteContextValue {
  /** The palette's accessible name: the input's label and the option list's fallback label. */
  readonly label: string
  readonly listId: string
  readonly rows: readonly PaletteRow[]
  /** The row Enter activates: the highlighted one, or the first enabled one when the palette auto-highlights. */
  readonly active: PaletteRow | null
  /** The row the user highlighted, if any. */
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
