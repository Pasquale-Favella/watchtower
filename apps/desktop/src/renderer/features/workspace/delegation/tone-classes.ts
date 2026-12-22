import type { DelegationTone } from './delegation-status.js'

export const toneDotClass: Readonly<Record<DelegationTone, string>> = {
  active: 'bg-blue-500',
  attention: 'bg-amber-500',
  success: 'bg-emerald-500',
  failure: 'bg-destructive',
  neutral: 'bg-muted-foreground/50',
}

export const toneTextClass: Readonly<Record<DelegationTone, string>> = {
  active: 'text-primary',
  attention: 'text-primary',
  success: 'text-muted-foreground',
  failure: 'text-destructive',
  neutral: 'text-muted-foreground',
}
