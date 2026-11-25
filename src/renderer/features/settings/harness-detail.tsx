import { useMemo, useState } from 'react'

import { CopyCommandButton } from '@/renderer/components/CopyCommandButton'
import { Badge } from '@/renderer/components/ui/badge'
import { Button } from '@/renderer/components/ui/button'
import { Switch } from '@/renderer/components/ui/switch'
import { cn } from '@/renderer/shared/lib/utils'
import type { HarnessInstanceView, HarnessSettingsMutation } from '@/shared/schemas/harness-settings.js'

import { HarnessEnvironmentSection } from './harness-environment-section'
import { HarnessModelsSection, type ModelsAvailability } from './harness-models-section'
import { type ActionOutcome, useAction, useCommittedValues } from './harness-pane-hooks'
import { DraftInput, DraftTextarea, InlineError, KindIcon, Section, SettingRow, ToneDot } from './harness-pane-parts'
import {
  binaryPathIssue,
  describeUpdateState,
  HARNESS_ACCENT_PRESETS,
  type HarnessEntry,
  hasCustomSettings,
  isAccentColor,
  isUpdateInFlight,
  launchArgsIssue,
  normalizeLaunchArgs,
  preferencesFromSettings,
} from './harness-state'
import { ConfirmRemove } from './pane-parts'
import { useHarnessDiscoveredModelsStore } from './use-settings-store'

const CLAUDE_SDK_HINT =
  'Watchtower runs Claude through the bundled Agent SDK. Updating your claude CLI affects Watchtower only when Binary path points to it.'

export interface HarnessDetailProps {
  readonly entry: HarnessEntry
  readonly encryptionAvailable: boolean
  readonly onPatch: (patch: HarnessSettingsMutation) => Promise<ActionOutcome>
  readonly onCheck: (kind: HarnessEntry['kind']) => Promise<ActionOutcome>
  readonly onUpdate: (kind: HarnessEntry['kind']) => Promise<ActionOutcome>
}

function InfoRow({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 px-3 py-2">
      <span className="text-foreground text-[12.5px] font-medium">{label}</span>
      <span className="text-muted-foreground min-w-0 text-right text-[11.5px] break-words">{children}</span>
    </div>
  )
}

/** The settings card of one Harness: status, enablement, identity, runtime, environment, models and updates. */
export function HarnessDetail({ entry, encryptionAvailable, onPatch, onCheck, onUpdate }: HarnessDetailProps) {
  const { kind } = entry
  const settings: HarnessInstanceView | undefined = entry.settings
  const idPrefix = `harness-${kind}`
  const enabledAction = useAction()
  const identityAction = useAction()
  const runtimeAction = useAction()
  const resetAction = useAction()
  const discovered = useHarnessDiscoveredModelsStore(kind)
  const [runtimeIssue, setRuntimeIssue] = useState<string | null>(null)
  const [accentIssue, setAccentIssue] = useState<string | null>(null)

  const savedBinary = settings?.config?.binaryPath ?? ''
  const savedArgsText = (settings?.config?.launchArgs ?? []).join('\n')
  const savedName = settings?.displayName ?? ''
  const savedAccent = settings?.accentColor ?? null
  const preferences = useMemo(() => preferencesFromSettings(settings), [settings])
  const modelsAvailability: ModelsAvailability =
    entry.tone === 'disabled' ? 'disabled' : entry.tone === 'not-installed' ? 'not-installed' : 'available'

  // Each save carries the whole group (path and arguments, name and colour). The saved view lags behind a save that
  // is still running, so a second commit starts from what the first sent, not from the saved view.
  const runtimeSaved = useMemo(
    () => ({ binaryPath: savedBinary, launchArgs: savedArgsText }),
    [savedBinary, savedArgsText],
  )
  const runtime = useCommittedValues(runtimeSaved, runtimeAction.pending)
  const identitySaved = useMemo(() => ({ displayName: savedName, accentColor: savedAccent }), [savedName, savedAccent])
  const identity = useCommittedValues(identitySaved, identityAction.pending)

  const saveRuntime = (change: Partial<{ binaryPath: string; launchArgs: string }>) => {
    const next = { ...runtime.get(), ...change }
    const launchArgs = next.launchArgs.split('\n')
    const issue = binaryPathIssue(next.binaryPath) ?? launchArgsIssue(launchArgs)
    setRuntimeIssue(issue)
    if (issue) return
    runtime.set(next)
    const args = normalizeLaunchArgs(launchArgs)
    void runtimeAction.run(() =>
      onPatch({
        _tag: 'set-runtime',
        instanceId: kind,
        binaryPath: next.binaryPath.trim() === '' ? null : next.binaryPath.trim(),
        launchArgs: args.length === 0 ? null : args,
      }),
    )
  }
  const saveIdentity = (change: Partial<{ displayName: string; accentColor: string | null }>) => {
    const next = { ...identity.get(), ...change }
    identity.set(next)
    const name = next.displayName.trim()
    void identityAction.run(() =>
      onPatch({
        _tag: 'set-identity',
        instanceId: kind,
        displayName: name === '' || name === entry.defaultName ? null : name,
        accentColor: next.accentColor,
      }),
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-5" role="region" aria-label={`${entry.displayName} settings`}>
      <header className="flex items-center gap-2.5">
        <KindIcon kind={kind} accentColor={entry.accentColor} />
        <h2 className="text-[14px] font-semibold tracking-tight">{entry.displayName}</h2>
        <ToneDot tone={entry.tone} />
        <span className="text-muted-foreground text-[11.5px]">{entry.headline}</span>
      </header>

      <Section title="Status">
        <InfoRow label="Status">
          {entry.headline}
          {entry.detail && <span className="block">{entry.detail}</span>}
        </InfoRow>
        {entry.auth && (
          <InfoRow label="Authentication">
            {entry.auth.label}
            {entry.auth.signedIn === false && entry.auth.loginCommand && (
              <span className="block">
                Sign in with <code className="bg-muted rounded px-1 py-0.5">{entry.auth.loginCommand}</code>, then
                refresh.
              </span>
            )}
          </InfoRow>
        )}
        <InfoRow label="Version">
          <span className="inline-flex items-center gap-1.5">
            {entry.version ? (
              <code className="bg-muted rounded px-1 py-0.5 text-[10.5px]">{entry.version}</code>
            ) : (
              'Unknown'
            )}
            {entry.updateAvailable && <Badge variant="secondary">Update available</Badge>}
            {entry.advisory?.status === 'current' && <Badge variant="outline">Up to date</Badge>}
          </span>
        </InfoRow>
        <InfoRow label="Binary in use">
          {entry.binaryPath ? (
            <code className="bg-muted rounded px-1 py-0.5 text-[10.5px]">{entry.binaryPath}</code>
          ) : (
            'Not found on this computer'
          )}
        </InfoRow>
      </Section>

      <Section title="Enabled">
        <SettingRow
          id={`${idPrefix}-enabled`}
          label="Enabled"
          description="A disabled Harness is not detected as available and is left out of the model picker. Existing sessions are kept."
          control={
            <Switch
              id={`${idPrefix}-enabled`}
              aria-label="Enabled"
              checked={entry.enabled}
              disabled={enabledAction.pending}
              onCheckedChange={enabled =>
                void enabledAction.run(() => onPatch({ _tag: 'set-enabled', instanceId: kind, enabled }))
              }
            />
          }
        />
        <InlineError message={enabledAction.error} />
      </Section>

      <Section title="Identity">
        <SettingRow
          id={`${idPrefix}-display-name`}
          label="Display name"
          description="How this Harness is named in the model picker and sidebar."
          stacked
          onReset={settings?.displayName === undefined ? undefined : () => saveIdentity({ displayName: '' })}
          control={
            <DraftInput
              id={`${idPrefix}-display-name`}
              value={savedName}
              placeholder={entry.defaultName}
              onCommit={name => saveIdentity({ displayName: name })}
            />
          }
        />
        <SettingRow
          id={`${idPrefix}-accent`}
          label="Accent colour"
          description="Tints this Harness icon in the picker and in this list."
          stacked
          onReset={settings?.accentColor === undefined ? undefined : () => saveIdentity({ accentColor: null })}
          control={
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Accent colour">
              {HARNESS_ACCENT_PRESETS.map(color => (
                <button
                  key={color}
                  type="button"
                  aria-label={`Accent colour ${color}`}
                  aria-pressed={entry.accentColor?.toLowerCase() === color}
                  disabled={identityAction.pending}
                  className={cn(
                    'focus-visible:ring-ring/50 size-5 rounded-full border outline-none focus-visible:ring-3',
                    entry.accentColor?.toLowerCase() === color
                      ? 'ring-foreground ring-2 ring-offset-1'
                      : 'border-border',
                  )}
                  style={{ background: color }}
                  onClick={() => saveIdentity({ accentColor: color })}
                />
              ))}
              <DraftInput
                id={`${idPrefix}-accent`}
                aria-label="Hex colour"
                value={entry.accentColor ?? ''}
                placeholder="#rrggbb"
                invalid={accentIssue !== null}
                className="w-24 font-mono"
                onCommit={value => {
                  const color = value.trim()
                  if (color === '') {
                    setAccentIssue(null)
                    saveIdentity({ accentColor: null })
                  } else if (isAccentColor(color)) {
                    setAccentIssue(null)
                    saveIdentity({ accentColor: color.toLowerCase() })
                  } else {
                    setAccentIssue('Use a colour like #3b82f6.')
                  }
                }}
              />
            </div>
          }
        />
        <InlineError message={accentIssue ?? identityAction.error} />
      </Section>

      <Section title="Runtime">
        <SettingRow
          id={`${idPrefix}-binary-path`}
          label="Binary path"
          description="Leave empty to look the command up on PATH. A leading ~ is expanded."
          stacked
          onReset={settings?.config?.binaryPath === undefined ? undefined : () => saveRuntime({ binaryPath: '' })}
          control={
            <DraftInput
              id={`${idPrefix}-binary-path`}
              value={savedBinary}
              placeholder={entry.binaryPath ?? 'Looked up on PATH'}
              invalid={runtimeIssue !== null}
              className="font-mono"
              onCommit={path => saveRuntime({ binaryPath: path })}
            />
          }
        />
        <SettingRow
          id={`${idPrefix}-launch-args`}
          label="Launch arguments"
          description="Extra arguments, one per line. Credentials belong in environment variables, not here."
          stacked
          onReset={settings?.config?.launchArgs === undefined ? undefined : () => saveRuntime({ launchArgs: '' })}
          control={
            <DraftTextarea
              id={`${idPrefix}-launch-args`}
              value={savedArgsText}
              placeholder="--flag"
              invalid={runtimeIssue !== null}
              onCommit={text => saveRuntime({ launchArgs: text })}
            />
          }
        />
        <InlineError message={runtimeIssue ?? runtimeAction.error} />
      </Section>

      <HarnessEnvironmentSection
        harnessName={entry.displayName}
        saved={settings?.environment}
        encryptionAvailable={encryptionAvailable}
        onSave={environment => onPatch({ _tag: 'set-environment', instanceId: kind, environment })}
      />

      <HarnessModelsSection
        kind={kind}
        harnessName={entry.displayName}
        discovered={discovered}
        availability={modelsAvailability}
        preferences={preferences}
        onSavePreferences={next => onPatch({ _tag: 'set-model-preferences', instanceId: kind, ...next })}
        onSaveCustomModels={customModels => onPatch({ _tag: 'set-custom-models', instanceId: kind, customModels })}
      />

      <HarnessUpdatesSection entry={entry} onCheck={onCheck} onUpdate={onUpdate} />

      <Section title="Reset to defaults">
        <div className="flex items-center justify-between gap-3 px-3 py-2.5">
          <p className="text-muted-foreground text-[11px]">
            Clears the name, colour, binary path, arguments, variables and model choices of {entry.displayName}.
          </p>
          {hasCustomSettings(settings) ? (
            <ConfirmRemove
              label="Reset to defaults"
              prompt={`Reset ${entry.displayName}?`}
              onConfirm={() => void resetAction.run(() => onPatch({ _tag: 'remove', instanceId: kind }))}
            />
          ) : (
            <Button type="button" variant="outline" size="xs" disabled>
              Reset to defaults
            </Button>
          )}
        </div>
        <InlineError message={resetAction.error} />
      </Section>
    </div>
  )
}

function HarnessUpdatesSection({
  entry,
  onCheck,
  onUpdate,
}: Pick<HarnessDetailProps, 'entry' | 'onCheck' | 'onUpdate'>) {
  const checkAction = useAction()
  const updateAction = useAction()
  const advisory = entry.advisory
  const inFlight = isUpdateInFlight(entry.updateState)
  const message = describeUpdateState(entry.updateState, entry.displayName)
  const failed = entry.updateState?.status === 'failed'
  return (
    <Section
      title="Updates"
      action={
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={checkAction.pending || entry.tone === 'not-installed'}
          aria-label={`Check ${entry.displayName} for updates`}
          onClick={() => void checkAction.run(() => onCheck(entry.kind))}
        >
          {checkAction.pending ? 'Checking…' : 'Check'}
        </Button>
      }
    >
      {advisory === null ? (
        <p className="text-muted-foreground px-3 py-2.5 text-[11px]">
          {entry.tone === 'not-installed'
            ? 'Install this Harness to check for updates.'
            : 'No version information yet. Check for updates.'}
        </p>
      ) : (
        <>
          <InfoRow label="Current version">{advisory.currentVersion ?? 'Unknown'}</InfoRow>
          <InfoRow label="Latest version">{advisory.latestVersion ?? 'Not known'}</InfoRow>
          {entry.updateAvailable && (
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
                  disabled={inFlight || updateAction.pending || !entry.enabled}
                  onClick={() => void updateAction.run(() => onUpdate(entry.kind))}
                >
                  {inFlight ? 'Updating…' : 'Update now'}
                </Button>
              )}
            </div>
          )}
          {!entry.updateAvailable && !advisory.canUpdate && advisory.manualReason && (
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
      {entry.kind === 'claude' && <p className="text-muted-foreground px-3 py-2.5 text-[11px]">{CLAUDE_SDK_HINT}</p>}
      {message && (
        <div className="flex flex-col gap-1 px-3 py-2.5">
          <p role="status" className={cn('text-[11.5px]', failed ? 'text-destructive' : 'text-muted-foreground')}>
            {message}
          </p>
          {entry.updateState?.outputTail && (
            <details>
              <summary className="text-muted-foreground cursor-pointer text-[11px]">Output</summary>
              <pre className="bg-muted mt-1 max-h-40 overflow-auto rounded p-2 font-mono text-[10.5px] whitespace-pre-wrap">
                {entry.updateState.outputTail}
              </pre>
            </details>
          )}
        </div>
      )}
      <InlineError message={checkAction.error ?? updateAction.error} />
    </Section>
  )
}
