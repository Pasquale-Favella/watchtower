import { DESIGN_NAME_MAX_CHARS } from '@watchtower/shared/schemas/design'

import { Button } from '@/renderer/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/renderer/components/ui/dialog'
import { Input } from '@/renderer/components/ui/input'

/** Mount it only while open, so each opening starts from the current name. */
export function RenameDialog({
  title,
  name,
  action = 'Rename',
  always = false,
  onRename,
  onClose,
}: {
  readonly title: string
  readonly name: string
  readonly action?: string
  /** The name counts even when it stays as offered. */
  readonly always?: boolean
  readonly onRename: (name: string) => void
  readonly onClose: () => void
}) {
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <form
          className="contents"
          action={data => {
            const value = data.get('name')
            const next = typeof value === 'string' ? value.trim() : ''
            if (next.length === 0) return
            if (always || next !== name) onRename(next)
            onClose()
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <Input
            name="name"
            aria-label="Name"
            defaultValue={name}
            onFocus={event => event.currentTarget.select()}
            maxLength={DESIGN_NAME_MAX_CHARS}
            required
          />
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm">
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
