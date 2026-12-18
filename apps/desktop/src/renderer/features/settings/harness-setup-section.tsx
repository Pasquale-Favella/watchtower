import type { HarnessDriver } from '@watchtower/shared/schemas/harness-drivers'
import { Trash2 } from 'lucide-react'
import { type ReactNode, useRef } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { useHarnessSettingsStore } from '@/renderer/features/harnesses/public'
import { remoteData, remoteErrorMessage } from '@/renderer/platform/lib/remote'

import { HarnessAuthSection } from './harness-auth-section'
import { type ActionOutcome, useAction } from './harness-pane-hooks'
import { ConfirmIconButton } from './harness-pane-parts'
import { installActionLabel, installProgress, installStatusText, isInstallActive } from './harness-setup-logic'
import { SettingsSection } from './settings-row'
import { useHarnessInstallStore, useHarnessInstancesStore } from './use-settings-store'

/**
 * What an instance needs before it can run, beyond its form: Antigravity's managed runtime and account, and the
 * sign-in of an ACP agent. Renders nothing for every other driver.
 */
export function HarnessSetupSection({
  instanceId,
  driver,
}: {
  readonly instanceId: string
  readonly driver: HarnessDriver
}) {
  if (driver === 'antigravity') return <AntigravitySetup instanceId={instanceId} />
  if (driver === 'acp-registry')
    return (
      <SettingsSection title="Sign in">
        <HarnessAuthSection instanceId={instanceId} driver={driver} />
      </SettingsSection>
    )
  return null
}

function SetupRow({
  title,
  description,
  control,
  children,
}: {
  readonly title: string
  readonly description?: ReactNode
  readonly control?: ReactNode
  readonly children?: ReactNode
}) {
  return (
    <div role="group" aria-label={title} className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-foreground text-[12.5px] font-medium">{title}</span>
          {description ? <span className="text-muted-foreground text-[11px] break-words">{description}</span> : null}
        </div>
        {control ? <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">{control}</div> : null}
      </div>
      {children}
    </div>
  )
}

function AntigravitySetup({ instanceId }: { readonly instanceId: string }) {
  const install = useHarnessInstallStore('antigravity')
  const { instances } = useHarnessInstancesStore()
  const { update } = useHarnessSettingsStore()
  const action = useAction()
  const lastCommand = useRef<(() => Promise<ActionOutcome>) | null>(null)

  const entry = instances?.find(item => item.instanceId === instanceId)
  const enabled = entry?.enabled ?? false
  const customBinary = entry?.instance.config?.binaryPath?.trim() ?? ''
  const usesCustomBinary = customBinary !== ''
  const state = remoteData(install.state)
  const active = isInstallActive(state)
  const installed = state?.installedVersion != null
  const label = installActionLabel(state)
  const progress = installProgress(state)
  const loadError = remoteErrorMessage(install.state)
  const status = installStatusText(state, { usesCustomBinary, enabled })
  const busy = action.pending || loadError !== null

  const run = (command: () => Promise<ActionOutcome>) => {
    lastCommand.current = command
    void action.run(command)
  }
  // A failed command reruns itself; a failed state load asks for the state again.
  const retry = () => {
    const command = lastCommand.current
    if (action.error !== null && command) void action.run(command)
    else install.refresh()
  }

  const authBlocked = !enabled
    ? 'Enable this instance first.'
    : active
      ? 'Wait for the installation to finish.'
      : !installed && !usesCustomBinary
        ? 'Install the runtime first.'
        : undefined

  return (
    <SettingsSection title="Setup">
      <SetupRow
        title="Environment"
        description="Antigravity runs on this computer."
        control={
          enabled ? (
            <span className="text-muted-foreground text-[11.5px]">Enabled</span>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={entry === undefined || action.pending}
              onClick={() => run(() => update({ _tag: 'set-enabled', instanceId, enabled: true }))}
            >
              Enable
            </Button>
          )
        }
      />

      <SetupRow
        title="Runtime"
        description="Antigravity downloads once and is kept in Watchtower's own folder."
        control={
          <>
            {active && state?.operationId != null ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={busy}
                onClick={() => {
                  const operationId = state.operationId
                  if (operationId !== null) run(() => install.cancel({ driver: 'antigravity', operationId }))
                }}
              >
                Cancel installation
              </Button>
            ) : (
              label !== null && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => run(() => install.start({ driver: 'antigravity' }))}
                >
                  {label}
                </Button>
              )
            )}
            {state?.canRemove === true && !active && (
              <ConfirmIconButton
                icon={<Trash2 />}
                label="Remove downloaded runtime"
                title="Remove the downloaded runtime?"
                description="The runtime is deleted from Watchtower's folder. Sign-in and conversation history are kept. You can install it again."
                confirmLabel="Remove"
                disabled={busy}
                onConfirm={() => run(() => install.remove({ driver: 'antigravity' }))}
              />
            )}
          </>
        }
      >
        <p role="status" className="text-muted-foreground text-[11.5px] tabular-nums">
          {status}
        </p>
        {progress !== null && (
          <div
            role="progressbar"
            aria-label="Runtime download"
            aria-valuemin={0}
            aria-valuemax={progress.max}
            aria-valuenow={progress.value}
            className="bg-muted h-1 w-full overflow-hidden rounded-full"
          >
            <div className="bg-primary h-full" style={{ width: `${(progress.value / progress.max) * 100}%` }} />
          </div>
        )}
        {!active && state?.message && state.message !== status && (
          <p className="text-muted-foreground text-[11px] break-words">{state.message}</p>
        )}
        {usesCustomBinary && (
          <p className="text-muted-foreground text-[11px]">
            Uses the custom binary path in this instance's settings. Installing the runtime keeps that path.
          </p>
        )}
        {!usesCustomBinary && !installed && state !== null && !state.canInstall && !active && (
          <p className="text-muted-foreground text-[11px]">
            Automatic installation is not available here. Set a binary path in this instance's settings.
          </p>
        )}
      </SetupRow>

      <HarnessAuthSection instanceId={instanceId} driver="antigravity" disabledReason={authBlocked} />

      {(action.error ?? loadError) !== null && (
        <div className="flex items-center justify-between gap-3 px-3 py-2.5">
          <p role="alert" className="text-destructive text-[11px] break-words">
            {action.error ?? loadError}
          </p>
          {(action.error !== null || loadError !== null) && (
            <Button type="button" variant="outline" size="xs" disabled={action.pending} onClick={retry}>
              Retry
            </Button>
          )}
        </div>
      )}
    </SettingsSection>
  )
}
