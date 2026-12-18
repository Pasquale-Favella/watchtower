import type {
  HarnessConfigFormField,
  HarnessInstanceConfigView,
} from '@watchtower/shared/schemas/harness-driver-config'
import { harnessConfigFormFields } from '@watchtower/shared/schemas/harness-driver-config'
import type { HarnessDriver, HarnessInstanceId } from '@watchtower/shared/schemas/harness-drivers'
import { useState } from 'react'

import { Input } from '@/renderer/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { Switch } from '@/renderer/components/ui/switch'

import { type ActionOutcome, useAction } from './harness-pane-hooks'
import { DraftInput, DraftTextarea, InlineError } from './harness-pane-parts'
import { configFieldSwitch, configFieldText, configSecretStored } from './harness-runtime-config'
import {
  SettingsRow,
  SettingsRowContent,
  SettingsRowControl,
  SettingsRowDescription,
  SettingsRowHeader,
  SettingsRowLabel,
  SettingsRowReset,
  SettingsSection,
} from './settings-row'

const DEFAULT_CHOICE = '__default__'
const SECURE_STORAGE_UNAVAILABLE = 'Secure storage is unavailable on this system, so this value cannot be saved.'

export interface HarnessRuntimeFormProps {
  readonly instanceId: HarnessInstanceId
  readonly driver: HarnessDriver
  /** The saved configuration. Secret fields hold the redaction marker, never a value. */
  readonly config: HarnessInstanceConfigView | undefined
  readonly encryptionAvailable: boolean
  /** The binary the lifecycle probe uses now; shown as the binary path placeholder. */
  readonly binaryInUse: string | null
  /** Saves one field. Resolves with the validation message or the failure of the write. */
  readonly onSaveField: (field: HarnessConfigFormField, input: string | boolean) => Promise<ActionOutcome>
}

/** A secret never comes back, so the field starts empty, saves what is typed on blur or Enter and then forgets it. */
function SecretInput({
  id,
  field,
  stored,
  disabled,
  onCommit,
}: {
  readonly id: string
  readonly field: HarnessConfigFormField
  readonly stored: boolean
  readonly disabled: boolean
  readonly onCommit: (value: string) => void
}) {
  const [draft, setDraft] = useState('')
  const commit = () => {
    if (draft === '') return
    onCommit(draft)
    setDraft('')
  }
  return (
    <Input
      id={id}
      type="password"
      autoComplete="off"
      spellCheck={false}
      value={draft}
      disabled={disabled}
      placeholder={stored ? 'Stored securely. Type to replace.' : (field.placeholder ?? '')}
      size="sm"
      className="font-mono"
      onChange={event => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={event => {
        if (event.key === 'Enter') {
          event.preventDefault()
          commit()
        } else if (event.key === 'Escape') setDraft('')
      }}
    />
  )
}

/** One generated field with its own save state, so one field's pending save or failure never touches another. */
function RuntimeFieldRow({
  instanceId,
  field,
  config,
  encryptionAvailable,
  binaryInUse,
  onSaveField,
}: Omit<HarnessRuntimeFormProps, 'driver'> & { readonly field: HarnessConfigFormField }) {
  const action = useAction()
  const save = (input: string | boolean) => void action.run(() => onSaveField(field, input))

  const id = `harness-${instanceId}-${field.key}`
  const secret = field.secret === true || field.control === 'password'
  const set = secret ? configSecretStored(config, field) : config?.[field.key] !== undefined
  const text = configFieldText(config, field)
  const resettable = set && field.clearWhenEmpty !== 'persist'
  const onReset = resettable ? () => save(field.control === 'switch' ? false : '') : undefined
  const invalid = action.error !== null
  let control: React.ReactNode
  if (secret) {
    control = (
      <SecretInput id={id} field={field} stored={set} disabled={!encryptionAvailable} onCommit={value => save(value)} />
    )
  } else if (field.control === 'switch') {
    control = (
      <Switch
        id={id}
        aria-label={field.label}
        checked={configFieldSwitch(config, field)}
        disabled={action.pending}
        onCheckedChange={checked => save(checked)}
      />
    )
  } else if (field.control === 'select') {
    const options = field.options ?? []
    const canDefault = field.clearWhenEmpty === 'omit'
    const selected = text === '' ? DEFAULT_CHOICE : text
    control = (
      <Select
        value={selected}
        disabled={action.pending}
        onValueChange={value => {
          if (value) save(value === DEFAULT_CHOICE ? '' : value)
        }}
      >
        <SelectTrigger id={id} size="sm" className="w-full text-[12.5px]">
          <SelectValue>
            {selected === DEFAULT_CHOICE
              ? 'Default'
              : (options.find(option => option.value === selected)?.label ?? selected)}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {canDefault && <SelectItem value={DEFAULT_CHOICE}>Default</SelectItem>}
          {options.map(option => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  } else if (field.control === 'textarea' || field.control === 'args') {
    control = (
      <DraftTextarea
        id={id}
        value={text}
        placeholder={field.placeholder ?? (field.control === 'args' ? '--flag' : undefined)}
        invalid={invalid}
        onCommit={value => save(value)}
      />
    )
  } else {
    control = (
      <DraftInput
        id={id}
        value={text}
        placeholder={field.key === 'binaryPath' && binaryInUse ? binaryInUse : field.placeholder}
        invalid={invalid}
        className="font-mono"
        onCommit={value => save(value)}
      />
    )
  }
  const description = [
    field.description,
    field.control === 'args' ? 'One per line. Credentials belong in environment variables, not here.' : null,
    secret && !encryptionAvailable ? SECURE_STORAGE_UNAVAILABLE : null,
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <>
      <SettingsRow layout="stacked">
        <SettingsRowHeader>
          <SettingsRowContent>
            <SettingsRowLabel htmlFor={id}>{field.label}</SettingsRowLabel>
            {description ? <SettingsRowDescription>{description}</SettingsRowDescription> : null}
          </SettingsRowContent>
          {onReset && (
            <SettingsRowReset label={secret ? `Remove ${field.label}` : `Reset ${field.label}`} onReset={onReset} />
          )}
        </SettingsRowHeader>
        <SettingsRowControl>{control}</SettingsRowControl>
      </SettingsRow>
      <InlineError message={action.error} />
    </>
  )
}

/**
 * The Runtime section: a form generated from the driver's config annotations (control, label, description,
 * placeholder, order, hidden, clear-when-empty, secret). Each field saves on its own when it loses focus or on Enter,
 * and keeps its own pending and error state. Renders nothing for a driver whose annotated fields are all hidden.
 */
export function HarnessRuntimeForm({ driver, ...rest }: HarnessRuntimeFormProps) {
  const fields = harnessConfigFormFields(driver).filter(field => !field.hidden)
  if (fields.length === 0) return null
  return (
    <SettingsSection title="Runtime">
      {fields.map(field => (
        <RuntimeFieldRow key={field.key} field={field} {...rest} />
      ))}
    </SettingsSection>
  )
}
