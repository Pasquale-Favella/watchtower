import type { HarnessInstanceId } from '@watchtower/shared/schemas/harness-drivers'

import { CopyCommandButton } from '@/renderer/components/blocks/CopyCommandButton'
import { Badge } from '@/renderer/components/ui/badge'
import { Button } from '@/renderer/components/ui/button'
import { type HarnessInstanceItem } from '@/renderer/features/harnesses/public'
import { describeUpdateState, isUpdateInFlight, supportsMaintenance } from '@/renderer/features/updates/public'
import { cn } from '@/renderer/platform/lib/utils'

import { type ActionOutcome, useAction } from './harness-pane-hooks'
import { InfoRow } from './harness-pane-parts'
import { SettingsSection } from './settings-row'

const CLAUDE_SDK_HINT =
  'Watchtower runs Claude through the bundled Agent SDK. Updating your claude CLI affects Watchtower only when Binary path points to it.'

/** Version, latest version and the update commands of one instance. */
export function HarnessUpdatesSection({
  item,
  onCheck,
  onUpdate,
}: {
  readonly item: HarnessInstanceItem
  readonly onCheck: (instanceId: HarnessInstanceId) => Promise<ActionOutcome>
  readonly onUpdate: (instanceId: HarnessInstanceId) => Promise<ActionOutcome>
}) {
  const checkAction = useAction({
    id: `harness-check:${item.instanceId}`,
    title: `Could not check ${item.displayName} for updates`,
  })
  // Shares its toast slot with the version advisory popover: both run the same update.
  const updateAction = useAction({
    id: `harness-update:${item.instanceId}`,
    title: `Could not update ${item.displayName}`,
  })
  const advisory = item.advisory
  const checkable = supportsMaintenance(item)
  const inFlight = isUpdateInFlight(item.updateState)
  const message = describeUpdateState(item.updateState, item.displayName)
  const failed = item.updateState?.status === 'failed'
  return (
    <SettingsSection
      title="Updates"
      action={
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={checkAction.pending || !checkable || item.tone === 'not-installed'}
          aria-label={`Check ${item.displayName} for updates`}
          onClick={() => void checkAction.run(() => onCheck(item.instanceId))}
        >
          {checkAction.pending ? 'Checking…' : 'Check'}
        </Button>
      }
    >
      {advisory === null ? (
        <p className="text-muted-foreground px-3 py-2.5 text-[11px]">
          {!checkable
            ? 'Version checks are not available for this provider yet.'
            : item.tone === 'not-installed'
              ? 'Install this Harness to check for updates.'
              : 'No version information yet. Check for updates.'}
        </p>
      ) : (
        <>
          <InfoRow label="Current version">
            <span className="inline-flex items-center gap-1.5">
              {advisory.currentVersion ?? 'Unknown'}
              {advisory.status === 'current' && <Badge variant="outline">Up to date</Badge>}
            </span>
          </InfoRow>
          <InfoRow label="Latest version">{advisory.latestVersion ?? 'Not known'}</InfoRow>
          {item.updateAvailable && (
            <div className="flex items-center justify-between gap-3 px-3 py-2.5">
              <span className="text-muted-foreground text-[11px]">
                {advisory.canUpdate
                  ? 'Watchtower can run this update for you.'
                  : (advisory.manualReason ?? 'This installation has to be updated manually.')}
              </span>
              {advisory.canUpdate && (
                <Button
                  type="button"
                  size="xs"
                  disabled={inFlight || updateAction.pending || !item.enabled}
                  onClick={() => void updateAction.run(() => onUpdate(item.instanceId))}
                >
                  {inFlight ? 'Updating…' : 'Update now'}
                </Button>
              )}
            </div>
          )}
          {!item.updateAvailable && !advisory.canUpdate && advisory.manualReason && (
            <p className="text-muted-foreground px-3 py-2.5 text-[11px]">{advisory.manualReason}</p>
          )}
          {advisory.updateCommand && (
            <div className="flex flex-col gap-1.5 px-3 py-2.5">
              <span className="text-muted-foreground text-[11px]">Manual update command</span>
              <span className="flex items-center gap-1.5">
                <code className="bg-muted min-w-0 flex-1 rounded px-1.5 py-1 font-mono text-[11px] break-all">
                  {advisory.updateCommand}
                </code>
                <CopyCommandButton command={advisory.updateCommand} ariaLabel="Copy update command" />
              </span>
            </div>
          )}
        </>
      )}
      {item.driver === 'claude' && <p className="text-muted-foreground px-3 py-2.5 text-[11px]">{CLAUDE_SDK_HINT}</p>}
      {message && (
        <div className="flex flex-col gap-1 px-3 py-2.5">
          <p role="status" className={cn('text-[11.5px]', failed ? 'text-destructive' : 'text-muted-foreground')}>
            {message}
          </p>
          {item.updateState?.outputTail && (
            <details>
              <summary className="text-muted-foreground cursor-pointer text-[11px]">Output</summary>
              <pre className="bg-muted mt-1 max-h-40 overflow-auto rounded p-2 font-mono text-[10.5px] whitespace-pre-wrap">
                {item.updateState.outputTail}
              </pre>
            </details>
          )}
        </div>
      )}
    </SettingsSection>
  )
}
