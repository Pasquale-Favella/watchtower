import { type Machine, machineHostSchema } from '@watchtower/shared/schemas/machines'
import * as Schema from 'effect/Schema'
import { RefreshCw } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { CopyCommandButton } from '@/renderer/components/blocks/CopyCommandButton'
import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import {
  type MachineCommandResult,
  machineStatusLabel,
  problemText,
  useMachines,
} from '@/renderer/features/machines/public'
import { MachineStatusDot } from '@/renderer/features/machines/public-ui'
import { reportCommand } from '@/renderer/platform/lib/error-toast'

import { ConfirmRemove } from './pane-parts'
import {
  SettingsRow,
  SettingsRowContent,
  SettingsRowControl,
  SettingsRowDescription,
  SettingsRowLabel,
  SettingsSection,
} from './settings-row'

const HOST_ID = 'machine-host'
const TOAST_ID = 'settings:machines'
/** Used when a command is interrupted before it answered. */
const FAILED = { ok: false, message: 'The machine could not be added.' } as const
const isHost = Schema.is(machineHostSchema)

function AddMachine({
  adding,
  onAdd,
}: {
  readonly adding: boolean
  readonly onAdd: (host: string) => Promise<MachineCommandResult>
}) {
  const [host, setHost] = useState('')
  const [error, setError] = useState<string | null>(null)

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const name = host.trim()
    if (!isHost(name)) {
      setError('Enter an SSH name, or user@address.')
      return
    }
    const result = await onAdd(name).catch(() => FAILED)
    setError(result.ok ? null : result.message)
    if (result.ok) setHost('')
  }

  return (
    <SettingsRow layout="stacked">
      <SettingsRowContent>
        <SettingsRowLabel htmlFor={HOST_ID}>Add a machine</SettingsRowLabel>
        <SettingsRowDescription>
          The name you use with ssh. Watchtower connects through it, with your keys, and opens no port.
        </SettingsRowDescription>
      </SettingsRowContent>
      <form className="flex w-full items-center gap-1.5" onSubmit={event => void submit(event)}>
        <Input
          id={HOST_ID}
          value={host}
          placeholder="workstation or me@192.168.1.20"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={error !== null}
          aria-describedby={error === null ? undefined : `${HOST_ID}-error`}
          onChange={event => {
            setHost(event.target.value)
            setError(null)
          }}
          className="h-8 text-xs"
        />
        <Button type="submit" size="sm" disabled={adding || host.trim() === ''}>
          Add
        </Button>
      </form>
      {error !== null && (
        <p id={`${HOST_ID}-error`} role="alert" className="text-destructive text-[11px]">
          {error}
        </p>
      )}
    </SettingsRow>
  )
}

function MachineRow({
  machine,
  current,
  onRetry,
  onRemove,
}: {
  readonly machine: Machine
  readonly current: boolean
  readonly onRetry: () => void
  readonly onRemove: () => void
}) {
  const problem = machine.state._tag === 'Unavailable' ? problemText(machine.state.problem) : null
  const command = problem?.command?.(machine.host)
  return (
    <SettingsRow>
      <SettingsRowContent>
        <SettingsRowLabel className="flex items-center gap-2">
          <MachineStatusDot machine={machine} />
          <span className="min-w-0 truncate">{machine.host}</span>
        </SettingsRowLabel>
        <SettingsRowDescription>
          {machineStatusLabel(machine)}
          {current && ', used by this window'}
        </SettingsRowDescription>
        {problem && <SettingsRowDescription>{problem.fix}</SettingsRowDescription>}
        {command !== undefined && (
          <div className="mt-1 flex items-center gap-1.5">
            <code className="bg-muted min-w-0 truncate rounded px-1.5 py-0.5 font-mono text-[11px]">{command}</code>
            <CopyCommandButton command={command} />
          </div>
        )}
      </SettingsRowContent>
      <SettingsRowControl>
        {problem && (
          <Button type="button" variant="outline" size="xs" onClick={onRetry}>
            <RefreshCw /> Retry
          </Button>
        )}
        {/* A window left on a removed machine could never connect again. */}
        {!current && <ConfirmRemove label="Remove" prompt={`Remove ${machine.host}?`} onConfirm={onRemove} />}
      </SettingsRowControl>
    </SettingsRow>
  )
}

export function MachinesPane(): React.JSX.Element {
  const { machines, current, adding, add, remove, retry } = useMachines()
  return (
    <SettingsSection title="Your other machines">
      <AddMachine adding={adding} onAdd={add} />
      {machines?.map(machine => (
        <MachineRow
          key={machine.host}
          machine={machine}
          current={machine.host === current}
          onRetry={() => void reportCommand(TOAST_ID, `Couldn't connect to ${machine.host}`, retry(machine.host))}
          onRemove={() => void reportCommand(TOAST_ID, `Couldn't remove ${machine.host}`, remove(machine.host))}
        />
      ))}
    </SettingsSection>
  )
}
