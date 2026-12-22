import { harnessDriverInfo } from '@watchtower/shared/schemas/harness-drivers'
import type { ReactNode } from 'react'

import { CopyCommandButton } from '@/renderer/components/blocks/CopyCommandButton'
import { Button } from '@/renderer/components/ui/button'
import type { HarnessInstanceItem } from '@/renderer/features/harnesses/public'
import { useHarnessSettingsStore } from '@/renderer/features/harnesses/public'

import { HarnessAuthSection } from './harness-auth-section'
import { useAction } from './harness-pane-hooks'
import { InlineError } from './harness-pane-parts'
import { SettingsSection } from './settings-row'

const platform = navigator.userAgent.includes('Windows') ? 'windows' : 'posix'

/** The Antigravity CLI and its account, or the sign-in of an ACP agent. Renders nothing for other drivers. */
export function HarnessSetupSection({ item }: { readonly item: HarnessInstanceItem }) {
  if (item.driver === 'antigravity') return <AntigravitySetup item={item} />
  if (item.driver === 'acp-registry')
    return (
      <SettingsSection title="Sign in">
        <HarnessAuthSection instanceId={item.instanceId} driver={item.driver} />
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
  readonly description: string
  readonly control?: ReactNode
  readonly children?: ReactNode
}) {
  return (
    <div role="group" aria-label={title} className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-foreground text-[12.5px] font-medium">{title}</span>
          <span className="text-muted-foreground text-[11px] break-words">{description}</span>
        </div>
        {control}
      </div>
      {children}
    </div>
  )
}

function CommandLine({ label, command }: { readonly label: string; readonly command: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-muted-foreground w-12 shrink-0 text-[11px]">{label}</span>
      <code className="bg-muted min-w-0 flex-1 rounded px-1.5 py-1 font-mono text-[11px] break-all">{command}</code>
      <CopyCommandButton command={command} ariaLabel={`Copy ${label.toLowerCase()} command`} />
    </div>
  )
}

function AntigravitySetup({ item }: { readonly item: HarnessInstanceItem }) {
  const { instanceId, enabled } = item
  const { update } = useHarnessSettingsStore()
  const action = useAction()
  const { cliCommands } = harnessDriverInfo('antigravity')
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
              disabled={action.pending}
              onClick={() => void action.run(() => update({ _tag: 'set-enabled', instanceId, enabled: true }))}
            >
              Enable
            </Button>
          )
        }
      />
      <SetupRow
        title="Antigravity CLI"
        description="Watchtower runs Google's CLI from this computer. Run a command in a terminal, then refresh providers."
      >
        {cliCommands ? (
          <>
            <CommandLine label="Install" command={cliCommands.install[platform]} />
            <CommandLine label="Update" command={cliCommands.update} />
          </>
        ) : null}
      </SetupRow>
      <HarnessAuthSection
        instanceId={instanceId}
        driver="antigravity"
        disabledReason={enabled ? undefined : 'Enable this instance first.'}
      />
      <InlineError message={action.error} />
    </SettingsSection>
  )
}
