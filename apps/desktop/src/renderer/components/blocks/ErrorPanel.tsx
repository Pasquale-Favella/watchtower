import type { ReactNode } from 'react'

import { cn } from '@/renderer/platform/lib/utils'

/** Shared renderer error state (ADR 0005): the single visible panel a view
 * renders when an IPC payload fails validation or the IPC call itself rejects.
 * No view paints garbage or crashes on a bad payload — it shows this. */
export function ErrorPanel({ message, className }: { message: ReactNode; className?: string }) {
  return (
    <div
      role="alert"
      className={cn('border-border bg-card text-muted-foreground rounded-lg border px-3.5 py-6 text-[12px]', className)}
    >
      {message}
    </div>
  )
}
