import { Badge } from '@/renderer/components/ui/badge'
import { cn } from '@/renderer/platform/lib/utils'

import { type DesignStatus, STATUS_LABEL, WARNING_TEXT } from './design-text'

const WARNING = `bg-warning/15 ${WARNING_TEXT}`

const TONE: Readonly<Record<DesignStatus, string>> = {
  draft: 'bg-muted text-foreground/75',
  review: WARNING,
  changed: WARNING,
  approved: 'bg-success/15 text-[color-mix(in_oklab,var(--success)_70%,var(--foreground))]',
  implemented: 'bg-primary/15 text-[color-mix(in_oklab,var(--primary)_70%,var(--foreground))]',
}

export function StatusBadge({ status, className }: { readonly status: DesignStatus; readonly className?: string }) {
  return <Badge className={cn(TONE[status], className)}>{STATUS_LABEL[status]}</Badge>
}
