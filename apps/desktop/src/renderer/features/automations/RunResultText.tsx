import { cn } from '@/renderer/platform/lib/utils'

import type { RunResult, RunTone } from './automation-status.js'

const TONES: Readonly<Record<RunTone, string>> = {
  success: 'text-success',
  warning: 'text-warning',
  destructive: 'text-destructive',
  running: 'text-primary',
  muted: 'text-muted-foreground',
}

export function RunResultText({ result, className }: { readonly result: RunResult; readonly className?: string }) {
  return <span className={cn('text-xs', TONES[result.tone], className)}>{result.text}</span>
}
