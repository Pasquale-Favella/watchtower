import type { ReactNode } from 'react'

import { Button } from '@/renderer/components/ui/button'

export function SidebarTaskListControls({
  label,
  canShowMore,
  canShowLess,
  loading,
  onShowMore,
  onShowLess,
}: {
  readonly label: string
  readonly canShowMore: boolean
  readonly canShowLess: boolean
  readonly loading: boolean
  readonly onShowMore: () => void
  readonly onShowLess: () => void
}) {
  if (!canShowMore && !canShowLess) return null
  return (
    <div className="flex items-center gap-1 py-0.5">
      {canShowMore && (
        <ListButton label={`Show more ${label} chats`} disabled={loading} onClick={onShowMore}>
          {loading ? 'Loading…' : 'Show more'}
        </ListButton>
      )}
      {canShowLess && (
        <ListButton label={`Show less ${label} chats`} onClick={onShowLess}>
          Show less
        </ListButton>
      )}
    </div>
  )
}

function ListButton({
  label,
  disabled = false,
  onClick,
  children,
}: {
  readonly label: string
  readonly disabled?: boolean
  readonly onClick: () => void
  readonly children: ReactNode
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="text-sidebar-muted-foreground hover:text-sidebar-foreground h-7 px-2.5 text-xs"
    >
      {children}
    </Button>
  )
}
