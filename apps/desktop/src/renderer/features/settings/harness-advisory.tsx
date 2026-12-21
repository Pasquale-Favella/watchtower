import type { HarnessInstanceId } from '@watchtower/shared/schemas/harness-drivers'
import { ArrowUpCircle, LoaderCircle } from 'lucide-react'

import { CopyCommandButton } from '@/renderer/components/blocks/CopyCommandButton'
import { Button } from '@/renderer/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/renderer/components/ui/popover'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { type HarnessInstanceItem } from '@/renderer/features/harnesses/public'
import {
  advisoryPresentation,
  describeUpdateState,
  isUpdateInFlight,
  supportsMaintenance,
} from '@/renderer/features/updates/public'
import { cn } from '@/renderer/platform/lib/utils'

import { type ActionOutcome, useAction } from './harness-pane-hooks'

type AdvisoryItem = Pick<
  HarnessInstanceItem,
  'instanceId' | 'driver' | 'isDefault' | 'displayName' | 'enabled' | 'advisory' | 'updateAvailable' | 'updateState'
>

/**
 * The update-available trigger beside a version, with a popover that updates in place or copies the manual command.
 * Renders nothing while the instance is up to date and no update is running.
 */
export function VersionAdvisoryButton({
  item,
  size,
  onUpdate,
}: {
  readonly item: AdvisoryItem
  readonly size: 'list' | 'detail'
  readonly onUpdate: (instanceId: HarnessInstanceId) => Promise<ActionOutcome>
}) {
  const action = useAction({
    id: `harness-update:${item.instanceId}`,
    title: `Could not update ${item.displayName}`,
  })
  const advisory = advisoryPresentation(item)
  const inFlight = isUpdateInFlight(item.updateState)
  if (advisory === null && !inFlight) return null
  const title = inFlight ? 'Updating' : (advisory?.title ?? 'Update available')
  const progress = describeUpdateState(item.updateState, item.displayName)
  const failed = item.updateState?.status === 'failed'
  return (
    <Popover>
      <TextTooltip
        label={title}
        trigger={
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size={size === 'list' ? 'icon-xs' : 'icon-sm'}
                className={cn(size === 'list' && 'pointer-events-auto relative size-5 shrink-0')}
                aria-label={`${title} for ${item.displayName}, view details`}
              >
                {inFlight ? <LoaderCircle className="animate-spin" /> : <ArrowUpCircle />}
              </Button>
            }
          />
        }
      />
      <PopoverContent side="bottom" align="end" className="w-72">
        <div className="flex min-w-0 flex-col gap-2.5">
          <div className="flex flex-col gap-0.5">
            <p className="text-[12.5px] leading-tight font-semibold">{title}</p>
            {advisory && <p className="text-muted-foreground text-[11.5px] leading-snug">{advisory.detail}</p>}
          </div>
          {advisory?.canUpdate && supportsMaintenance(item) && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="w-full"
              disabled={inFlight || action.pending}
              onClick={() => void action.run(() => onUpdate(item.instanceId))}
            >
              {inFlight ? 'Updating…' : 'Update now'}
            </Button>
          )}
          {progress && (
            <p
              role="status"
              className={cn('text-[11.5px] leading-snug', failed ? 'text-destructive' : 'text-muted-foreground')}
            >
              {progress}
            </p>
          )}
          {advisory?.updateCommand && (
            <div className="flex min-w-0 items-center gap-1.5">
              <code className="bg-muted min-w-0 flex-1 truncate rounded px-1.5 py-1 font-mono text-[11px]">
                {advisory.updateCommand}
              </code>
              <CopyCommandButton command={advisory.updateCommand} ariaLabel="Copy update command" />
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
