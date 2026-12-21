import {
  DAMAGED_DATABASE_RECOVERY,
  type DamagedDatabaseInfo,
  damagedDatabaseTitle,
} from '@watchtower/shared/schemas/damaged-database'

import { CopyCommandButton } from '@/renderer/components/blocks/CopyCommandButton'
import { ErrorPanel } from '@/renderer/components/blocks/ErrorPanel'

/**
 * The error state of a store whose database file is damaged: what happened, what the user does about it, and the file
 * with a copy button. Watchtower never moves or deletes the file itself.
 */
export function DamagedDatabasePanel({
  damaged,
  className,
}: {
  readonly damaged: DamagedDatabaseInfo
  className?: string
}) {
  return (
    <ErrorPanel
      className={className}
      message={
        <div data-slot="damaged-database-panel" className="flex flex-col gap-2">
          <p className="text-foreground text-[13px] font-medium">{damagedDatabaseTitle(damaged.store)}</p>
          <p>{DAMAGED_DATABASE_RECOVERY}</p>
          <div className="flex min-w-0 items-center gap-2">
            <code className="bg-muted min-w-0 flex-1 rounded px-1.5 py-1 font-mono text-[11px] break-all">
              {damaged.filename}
            </code>
            <CopyCommandButton command={damaged.filename} label="Copy path" ariaLabel="Copy database file path" />
          </div>
        </div>
      }
    />
  )
}
