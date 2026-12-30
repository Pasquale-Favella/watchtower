import { Badge } from '@/renderer/components/ui/badge'
import { cn } from '@/renderer/platform/lib/utils'

import { type DesignStatus, STATUS_LABEL } from './design-text'

const TONE: Readonly<Record<DesignStatus, string>> = {
  draft: 'bg-muted text-muted-foreground',
  review: 'bg-warning/15 text-warning',
  changed: 'bg-warning/15 text-warning',
  approved: 'bg-success/15 text-success',
  implemented: 'bg-primary/15 text-primary',
}

export function StatusBadge({ status, className }: { readonly status: DesignStatus; readonly className?: string }) {
  return <Badge className={cn(TONE[status], className)}>{STATUS_LABEL[status]}</Badge>
}
