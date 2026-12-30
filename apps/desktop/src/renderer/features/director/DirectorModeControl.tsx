import type { DirectorMode } from '@watchtower/shared/schemas/director'

import { SegTabs } from '@/renderer/components/blocks/SegTabs'

import { useDirectorSettings } from './director-hooks.js'

const MODES: ReadonlyArray<{ readonly value: DirectorMode; readonly label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'learning', label: 'Learning' },
  { value: 'autonomous', label: 'Autonomous' },
]

export function DirectorModeControl({ mode }: { readonly mode: DirectorMode }) {
  const { change } = useDirectorSettings()
  return (
    <SegTabs
      aria-label="Director mode"
      options={MODES}
      value={mode}
      onChange={value => void change({ mode: value as DirectorMode })}
    />
  )
}
