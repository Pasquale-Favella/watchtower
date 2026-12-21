import type { HarnessConfigFormField } from '@watchtower/shared/schemas/harness-driver-config'
import type { HarnessInstanceId } from '@watchtower/shared/schemas/harness-drivers'
import {
  findHarnessInstance,
  HARNESS_SETTINGS_LIMITS,
  type HarnessSettingsMutation,
} from '@watchtower/shared/schemas/harness-settings'
import { RotateCcw, Trash2 } from 'lucide-react'
import { useCallback, useMemo, useRef, useState } from 'react'

import { Badge } from '@/renderer/components/ui/badge'
import { formatVersionLabel, type HarnessInstanceItem, instanceIconUrl } from '@/renderer/features/harnesses/public'

import { AccentColorPicker } from './harness-accent-picker'
import { VersionAdvisoryButton } from './harness-advisory'
import { HarnessEnvironmentSection } from './harness-environment-section'
import { preferencesFromSettings } from './harness-model-list'
import { HarnessModelsSection, type ModelsAvailability } from './harness-models-section'
import {
  type ActionOutcome,
  type SettingsWriteRequest,
  type SettingsWriteResult,
  useAction,
} from './harness-pane-hooks'
import {
  ConfirmIconButton,
  DraftInput,
  InfoRow,
  InlineError,
  InstanceIcon,
  MaskedEmailText,
  ToneDot,
} from './harness-pane-parts'
import { commitConfigField, hasCustomSettings, withInstanceConfig } from './harness-runtime-config'
import { HarnessRuntimeForm } from './harness-runtime-form'
import { HarnessSetupSection } from './harness-setup-section'
import { HarnessUpdatesSection } from './harness-updates-section'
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
import { useHarnessDiscoveredModelsStore } from './use-settings-store'

export interface HarnessDetailProps {
  readonly item: HarnessInstanceItem
  readonly encryptionAvailable: boolean
  /** Runs one settings write through the page's serial queue. */
  readonly write: (request: SettingsWriteRequest) => Promise<SettingsWriteResult>
  /** Deletes an extra instance or resets a default one, with whatever the instance leaves behind. */
  readonly onRemove: (instanceId: HarnessInstanceId) => Promise<ActionOutcome>
  readonly onCheck: (instanceId: HarnessInstanceId) => Promise<ActionOutcome>
  readonly onUpdate: (instanceId: HarnessInstanceId) => Promise<ActionOutcome>
}

/** The settings card of one Harness Instance, from its header down to updates. */
export function HarnessDetail({ item, encryptionAvailable, write, onRemove, onCheck, onUpdate }: HarnessDetailProps) {
  const { instanceId, driver, settings } = item
  const idPrefix = `harness-${instanceId}`
  const identityAction = useAction({
    id: `harness-identity:${instanceId}`,
    title: `Could not save the name or colour of ${item.displayName}`,
  })
  const removeAction = useAction({
    id: `harness-remove:${instanceId}`,
    title: `Could not reset or delete ${item.displayName}`,
  })
  const [nameIssue, setNameIssue] = useState<string | null>(null)
  const discovered = useHarnessDiscoveredModelsStore(instanceId)
  const preferences = useMemo(() => {
    const saved = preferencesFromSettings(settings)
    // Antigravity takes no custom slugs, so stored ones (a hand-edited file) are not offered.
    return driver === 'antigravity' ? { ...saved, customModels: [] } : saved
  }, [settings, driver])
  const modelsAvailability: ModelsAvailability =
    item.tone === 'disabled' ? 'disabled' : item.tone === 'not-installed' ? 'not-installed' : 'available'
  const dirty = item.isDefault && hasCustomSettings(settings)
  const version = formatVersionLabel(item.version)
  // Resetting removes the Reset button that had focus; focus moves to the heading once it is gone. The ref callback
  // changes identity when `dirty` does, so React calls it again on the mounted heading right after the button went.
  const focusAfterReset = useRef(false)
  const headingRef = useCallback(
    (heading: HTMLHeadingElement | null) => {
      if (heading === null || dirty || !focusAfterReset.current) return
      focusAfterReset.current = false
      heading.focus()
    },
    [dirty],
  )

  // Name and colour are saved together by one patch, so each change starts from the latest saved other half.
  const saveIdentity = (change: { readonly displayName?: string | null; readonly accentColor?: string | null }) =>
    void identityAction.run(() =>
      write(saved => {
        const current = saved ? findHarnessInstance(saved.instances, instanceId) : undefined
        if (current === undefined) return null
        return {
          _tag: 'set-identity',
          instanceId,
          displayName: change.displayName === undefined ? (current.displayName ?? null) : change.displayName,
          accentColor: change.accentColor === undefined ? (current.accentColor ?? null) : change.accentColor,
        }
      }),
    )
  const commitName = (value: string) => {
    const name = value.trim()
    if (name.length > HARNESS_SETTINGS_LIMITS.displayName) {
      setNameIssue(`Names are limited to ${HARNESS_SETTINGS_LIMITS.displayName} characters.`)
      return
    }
    setNameIssue(null)
    saveIdentity({ displayName: name === '' || name === item.defaultName ? null : name })
  }

  // A generated field replaces the whole instance, built from the freshest saved settings (see useSerialSettingsWrites).
  const saveField = async (field: HarnessConfigFormField, input: string | boolean): Promise<ActionOutcome> => {
    const outcome: { issue: string | null } = { issue: null }
    const result = await write(saved => {
      const current = saved ? findHarnessInstance(saved.instances, instanceId) : undefined
      if (current === undefined) return null
      const commit = commitConfigField(current.config, field, input)
      if (!commit.ok) {
        outcome.issue = commit.message
        return null
      }
      return { _tag: 'upsert', instanceId, instance: withInstanceConfig(current, commit.config) }
    })
    return outcome.issue === null ? result : { ok: false, message: outcome.issue }
  }
  const patch = (mutation: HarnessSettingsMutation) => write(mutation)

  return (
    <div className="flex min-w-0 flex-col gap-5" role="region" aria-label={`${item.displayName} settings`}>
      <header className="flex flex-wrap items-center gap-2">
        <InstanceIcon driver={driver} accentColor={item.accentColor} iconUrl={instanceIconUrl(item)} />
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="min-w-0 truncate text-[14px] font-semibold tracking-tight outline-none"
        >
          {item.displayName}
        </h2>
        {!item.isDefault && <Badge variant="outline">{item.defaultName}</Badge>}
        {item.badgeLabel && <Badge variant="secondary">{item.badgeLabel}</Badge>}
        <ToneDot tone={item.tone} />
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {version && <code className="text-muted-foreground text-xs">{version}</code>}
          <VersionAdvisoryButton item={item} size="detail" onUpdate={onUpdate} />
          {dirty && (
            <ConfirmIconButton
              icon={<RotateCcw />}
              label={`Reset ${item.displayName} to defaults`}
              title={`Reset ${item.displayName}?`}
              description="Clears the name, colour, runtime settings, variables and model choices. Stored secrets are removed."
              confirmLabel="Reset to defaults"
              tone="default"
              onConfirm={() => {
                focusAfterReset.current = true
                void removeAction
                  .run(() => onRemove(instanceId))
                  .then(ok => {
                    focusAfterReset.current = focusAfterReset.current && ok
                  })
              }}
            />
          )}
          {!item.isDefault && (
            <ConfirmIconButton
              icon={<Trash2 />}
              label={`Delete ${item.displayName}`}
              title={`Delete ${item.displayName}?`}
              description="Removes this provider with its settings, variables and stored secrets. Existing sessions are kept."
              confirmLabel="Delete provider"
              onConfirm={() => void removeAction.run(() => onRemove(instanceId))}
            />
          )}
        </span>
      </header>

      <SettingsSection title="Status">
        <InfoRow label="Status">
          {item.headline}
          {item.detail && <span className="block">{item.detail}</span>}
        </InfoRow>
        {item.auth && (
          <InfoRow label="Authentication">
            <MaskedEmailText text={item.auth.label} className="justify-end" />
            {item.auth.signedIn === false && item.auth.loginCommand && (
              <span className="block">
                Sign in with <code className="bg-muted rounded px-1 py-0.5">{item.auth.loginCommand}</code>, then
                refresh.
              </span>
            )}
          </InfoRow>
        )}
        <InfoRow label="Binary in use">
          {item.binaryPath ? (
            <code className="bg-muted rounded px-1 py-0.5 text-[10.5px]">{item.binaryPath}</code>
          ) : (
            'Not found on this computer'
          )}
        </InfoRow>
      </SettingsSection>

      <SettingsSection title="Identity">
        <SettingsRow layout="stacked">
          <SettingsRowHeader>
            <SettingsRowContent>
              <SettingsRowLabel htmlFor={`${idPrefix}-display-name`}>Display name</SettingsRowLabel>
              <SettingsRowDescription>
                How this provider is named in the model picker and sidebar.
              </SettingsRowDescription>
            </SettingsRowContent>
            {settings?.displayName !== undefined && (
              <SettingsRowReset label="Reset Display name" onReset={() => saveIdentity({ displayName: null })} />
            )}
          </SettingsRowHeader>
          <SettingsRowControl>
            <DraftInput
              id={`${idPrefix}-display-name`}
              value={settings?.displayName ?? ''}
              placeholder={item.defaultName}
              invalid={nameIssue !== null}
              onCommit={commitName}
            />
          </SettingsRowControl>
        </SettingsRow>
        <SettingsRow>
          <SettingsRowContent>
            <SettingsRowLabel htmlFor={`${idPrefix}-accent`}>Accent colour</SettingsRowLabel>
            <SettingsRowDescription>Marks this provider's icon in the picker and in the list.</SettingsRowDescription>
          </SettingsRowContent>
          <SettingsRowControl>
            {settings?.accentColor !== undefined && (
              <SettingsRowReset label="Reset Accent colour" onReset={() => saveIdentity({ accentColor: null })} />
            )}
            <AccentColorPicker
              name={item.displayName}
              value={item.accentColor}
              disabled={identityAction.pending}
              onCommit={accentColor => saveIdentity({ accentColor })}
            />
          </SettingsRowControl>
        </SettingsRow>
        <InlineError message={nameIssue} />
      </SettingsSection>

      <HarnessSetupSection instanceId={instanceId} driver={driver} />

      <HarnessRuntimeForm
        instanceId={instanceId}
        driver={driver}
        config={settings?.config}
        encryptionAvailable={encryptionAvailable}
        binaryInUse={item.binaryPath}
        onSaveField={saveField}
      />

      <HarnessEnvironmentSection
        instanceId={instanceId}
        harnessName={item.displayName}
        saved={settings?.environment}
        encryptionAvailable={encryptionAvailable}
        onSave={environment => patch({ _tag: 'set-environment', instanceId, environment })}
      />

      <HarnessModelsSection
        kind={instanceId}
        harnessName={item.displayName}
        discovered={discovered}
        availability={modelsAvailability}
        preferences={preferences}
        allowCustomModels={driver !== 'antigravity'}
        onSavePreferences={next => patch({ _tag: 'set-model-preferences', instanceId, ...next })}
        onSaveCustomModels={customModels => patch({ _tag: 'set-custom-models', instanceId, customModels })}
      />

      <HarnessUpdatesSection item={item} onCheck={onCheck} onUpdate={onUpdate} />
    </div>
  )
}
