import { Badge } from '@/renderer/components/ui/badge'
import { cn } from '@/renderer/platform/lib/utils'

import { type DesignStatus, STATUS_LABEL } from './design-text'

/** The plain warning colour is too light for small text on the light theme. */
const WARNING = 'bg-warning/15 text-[color-mix(in_oklab,var(--warning)_70%,var(--foreground))]'

const TONE: Readonly<Record<DesignStatus, string>> = {
  draft: 'bg-muted text-foreground/75',
  review: WARNING,
  changed: WARNING,
  approved: 'bg-success/15 text-success',
  implemented: 'bg-primary/15 text-primary',
}

export function StatusBadge({ status, className }: { readonly status: DesignStatus; readonly className?: string }) {
  return <Badge className={cn(TONE[status], className)}>{STATUS_LABEL[status]}</Badge>
}
