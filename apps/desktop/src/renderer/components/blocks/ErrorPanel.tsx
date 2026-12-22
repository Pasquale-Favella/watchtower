import type { ReactNode } from 'react'

import { cn } from '@/renderer/platform/lib/utils'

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
