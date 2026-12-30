import type { Machine } from '@watchtower/shared/schemas/machines'

import { cn } from '@/renderer/platform/lib/utils'

import { machineStatusLabel } from './machine-status.js'

const TONES: Record<Machine['state']['_tag'], string> = {
  Connected: 'bg-emerald-500',
  Connecting: 'bg-muted-foreground/40',
  Unavailable: 'bg-amber-500',
}

export function MachineStatusDot({ machine, className }: { readonly machine: Machine; readonly className?: string }) {
  return (
    <span
      role="img"
      aria-label={machineStatusLabel(machine)}
      className={cn('inline-block size-2 shrink-0 rounded-full', TONES[machine.state._tag], className)}
    />
  )
}
