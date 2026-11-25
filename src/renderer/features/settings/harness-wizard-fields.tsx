import { Plus, X } from 'lucide-react'
import { type ReactNode, useId, useRef } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { Switch } from '@/renderer/components/ui/switch'
import { Textarea } from '@/renderer/components/ui/textarea'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { cn } from '@/renderer/shared/lib/utils'
import { DEFAULT_ANTIGRAVITY_AUTH_METHOD, type HarnessConfigFormField } from '@/shared/schemas/harness-driver-config.js'

import { type ConfigDraft } from './harness-add-dialog-logic'
import {
  editEnvironmentDraftValue,
  emptyEnvironmentDraft,
  type EnvironmentDraft,
  renameEnvironmentDraft,
  setDraftSensitive,
} from './harness-state'

const INPUT_CLASS = 'h-7 text-[12.5px] md:text-[12.5px]'
const MONO_KEYS: ReadonlySet<string> = new Set(['binaryPath', 'homePath', 'commandPath'])

/** A label and optional description above a control, for a stacked wizard form. */
export function WizardField({
  id,
  label,
  description,
  error,
  children,
}: {
  readonly id: string
  readonly label: string
  readonly description?: ReactNode
  readonly error?: string | null | undefined
  readonly children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-foreground text-[12.5px] font-medium">
        {label}
      </label>
      {children}
      {description && (
        <p id={`${id}-description`} className="text-muted-foreground text-[11px]">
          {description}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-destructive text-[11px]">
          {error}
        </p>
      )}
    </div>
  )
}

/** The generated form of one driver's config: one control per annotated field, in render order. */
export function WizardConfigFields({
  fields,
  draft,
  idPrefix,
  onChange,
}: {
  readonly fields: ReadonlyArray<HarnessConfigFormField>
  readonly draft: ConfigDraft
  readonly idPrefix: string
  readonly onChange: (key: string, value: string) => void
}) {
  return (
    <div className="flex flex-col gap-4">
      {fields.map(field => {
        const id = `${idPrefix}-${field.key}`
        const value = draft[field.key] ?? ''
        const describedBy = field.description ? `${id}-description` : undefined
        const selected = value || (field.key === 'authMethod' ? DEFAULT_ANTIGRAVITY_AUTH_METHOD : '')
        return (
          <WizardField key={field.key} id={id} label={field.label} description={field.description}>
            {field.control === 'select' ? (
              <Select
                value={selected}
                onValueChange={next => {
                  if (typeof next === 'string') onChange(field.key, next)
                }}
              >
                <SelectTrigger id={id} size="sm" className="w-full text-[12.5px]" aria-describedby={describedBy}>
                  <SelectValue>
                    {field.options?.find(option => option.value === selected)?.label ?? field.placeholder}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {field.options?.map(option => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : field.control === 'switch' ? (
              <Switch
                id={id}
                aria-describedby={describedBy}
                checked={value === 'true'}
                onCheckedChange={checked => onChange(field.key, checked ? 'true' : '')}
              />
            ) : field.control === 'args' || field.control === 'textarea' ? (
              <Textarea
                id={id}
                rows={2}
                spellCheck={false}
                aria-describedby={describedBy}
                className="min-h-0 font-mono text-[12px] md:text-[12px]"
                placeholder={field.placeholder}
                value={value}
                onChange={event => onChange(field.key, event.target.value)}
              />
            ) : (
              <Input
                id={id}
                type={field.control === 'password' ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                aria-describedby={describedBy}
                className={cn(INPUT_CLASS, MONO_KEYS.has(field.key) && 'font-mono')}
                placeholder={field.placeholder}
                value={value}
                onChange={event => onChange(field.key, event.target.value)}
              />
            )}
          </WizardField>
        )
      })}
    </div>
  )
}

/** Environment variables of a local ACP command, held as drafts until the instance is created. */
export function WizardEnvironmentEditor({
  drafts,
  encryptionAvailable,
  onChange,
}: {
  readonly drafts: ReadonlyArray<EnvironmentDraft>
  readonly encryptionAvailable: boolean
  readonly onChange: (drafts: ReadonlyArray<EnvironmentDraft>) => void
}) {
  const base = useId()
  const counter = useRef(0)
  const update = (id: string, change: (draft: EnvironmentDraft) => EnvironmentDraft) =>
    onChange(drafts.map(draft => (draft.id === id ? change(draft) : draft)))
  return (
    <div className="flex flex-col gap-2" role="group" aria-label="Environment variables">
      <div className="flex items-center justify-between gap-2">
        <span className="text-foreground text-[12.5px] font-medium">Environment</span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => onChange([...drafts, emptyEnvironmentDraft(`${base}-${counter.current++}`)])}
        >
          <Plus /> Add variable
        </Button>
      </div>
      {drafts.length === 0 && <p className="text-muted-foreground text-[11px]">No variables.</p>}
      {drafts.map(draft => {
        const name = draft.name || 'new variable'
        return (
          <div
            key={draft.id}
            role="group"
            aria-label={`Environment variable ${name}`}
            className="flex items-center gap-2"
          >
            <Input
              aria-label={`Name of ${name}`}
              placeholder="NAME"
              spellCheck={false}
              className={cn(INPUT_CLASS, 'w-36 shrink-0 font-mono')}
              value={draft.name}
              onChange={event => update(draft.id, current => renameEnvironmentDraft(current, event.target.value))}
            />
            <Input
              aria-label={`Value of ${name}`}
              type={draft.sensitive ? 'password' : 'text'}
              autoComplete="off"
              spellCheck={false}
              placeholder="value"
              className={cn(INPUT_CLASS, 'min-w-0 flex-1 font-mono')}
              value={draft.value}
              onChange={event => update(draft.id, current => editEnvironmentDraftValue(current, event.target.value))}
            />
            <TextTooltip
              label={encryptionAvailable ? 'Store this value encrypted and hide it' : 'Secure storage is unavailable.'}
              trigger={
                <span className="flex shrink-0 items-center gap-1.5">
                  <Switch
                    size="sm"
                    aria-label={`Sensitive ${name}`}
                    checked={draft.sensitive}
                    disabled={!encryptionAvailable && !draft.sensitive}
                    onCheckedChange={sensitive => update(draft.id, current => setDraftSensitive(current, sensitive))}
                  />
                  <span className="text-muted-foreground text-[11px]">Sensitive</span>
                </span>
              }
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`Remove ${name}`}
              onClick={() => onChange(drafts.filter(item => item.id !== draft.id))}
            >
              <X />
            </Button>
          </div>
        )
      })}
    </div>
  )
}
