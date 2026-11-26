import { ChevronDown, ExternalLink } from 'lucide-react'
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'

import { Badge } from '@/renderer/components/ui/badge'
import { Button } from '@/renderer/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/renderer/components/ui/collapsible'
import { Dialog } from '@/renderer/components/ui/dialog'
import { Input } from '@/renderer/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/renderer/components/ui/radio-group'
import { Textarea } from '@/renderer/components/ui/textarea'
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup, WizardSteps } from '@/renderer/components/ui/wizard'
import { HarnessIcon } from '@/renderer/features/coach-skills/harness-icon'
import { useNativeStore } from '@/renderer/shared/hooks/use-native-store'
import type { AcpRegistryAgent } from '@/shared/schemas/acp-registry.js'
import {
  type HarnessDriver,
  type HarnessDriverInfo,
  harnessDriverInfo,
  isHarnessDriver,
} from '@/shared/schemas/harness-drivers.js'

import { AccentColorPicker } from './harness-accent-picker'
import {
  ACP_DRIVER,
  acpSelectionIssue,
  buildHarnessInstance,
  type ConfigDraft,
  creationStep,
  getIdentityDraft,
  IDENTITY_STEP,
  type IdentityDraft,
  instanceIdIssue,
  isConfiguredRegistryAgent,
  isDriverDefaultInstance,
  LOCAL_COMMAND_INPUT_ID,
  type LocalCommandField,
  normalizeAccentColor,
  PROVIDER_STEP,
  REGISTRY_SEARCH_INPUT_ID,
  resolveWizardNavigation,
  setConfigValue,
  suggestInstanceId,
  updateIdentityDraft,
  visibleConfigFields,
  WIZARD_STEPS,
  wizardFeaturedDrivers,
  wizardFlow,
  type WizardGate,
  wizardIdsInUse,
  wizardMoreDrivers,
} from './harness-add-dialog-logic'
import { HarnessAuthSection } from './harness-auth-section'
import { useAction } from './harness-pane-hooks'
import { AcpRegistrySearchStep } from './harness-registry-search'
import { type EnvironmentDraft } from './harness-state'
import { WizardConfigFields, WizardEnvironmentEditor, WizardField } from './harness-wizard-fields'
import { useAcpRegistryUninstallStore, useHarnessAuthStore, useHarnessInstancesStore } from './use-settings-store'

const LOCAL_ARGS_INPUT_ID = 'add-harness-command-args'
const FEATURED_DRIVERS = wizardFeaturedDrivers()
const MORE_DRIVERS = wizardMoreDrivers()
const INITIAL_DRIVER: HarnessDriver = FEATURED_DRIVERS[0]?.driver ?? 'claude'

/**
 * Add provider: pick a driver (or an ACP Registry agent, or a local ACP command), name the instance, then fill in
 * the driver's settings. A registry agent is created on the identity step and the dialog stays open on its sign-in.
 */
export function AddHarnessDialog({
  open,
  onOpenChange,
  onCreated,
  shownInstanceIds,
}: {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onCreated: (instanceId: string) => void
  /** Ids of the instances the Providers list shows; a default instance that is not among them is free to take. */
  readonly shownInstanceIds: ReadonlySet<string>
}) {
  const [busy, setBusy] = useState(false)
  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        // A download or a save in flight finishes first; closing now would hide its outcome.
        if (!next && busy) return
        onOpenChange(next)
      }}
    >
      <WizardPopup size="wide" showCloseButton={!busy}>
        <AddHarnessWizard
          onClose={() => onOpenChange(false)}
          onCreated={onCreated}
          onBusyChange={setBusy}
          shownInstanceIds={shownInstanceIds}
        />
      </WizardPopup>
    </Dialog>
  )
}

function ProviderGrid({
  options,
  value,
  disabled,
  label,
  onSelect,
}: {
  readonly options: ReadonlyArray<HarnessDriverInfo>
  readonly value: HarnessDriver
  readonly disabled: boolean
  readonly label: string
  readonly onSelect: (driver: HarnessDriver) => void
}) {
  return (
    <RadioGroup
      aria-label={label}
      value={value}
      disabled={disabled}
      onValueChange={next => {
        if (isHarnessDriver(next)) onSelect(next)
      }}
      className="grid grid-cols-1 gap-2 sm:grid-cols-2"
    >
      {options.map(info => (
        <label
          key={info.driver}
          className="bg-card ring-foreground/10 hover:bg-muted has-data-checked:bg-primary/5 has-data-checked:ring-primary flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 ring-1 has-data-disabled:cursor-not-allowed has-data-disabled:opacity-60"
        >
          <RadioGroupItem value={info.driver} />
          <HarnessIcon kind={info.iconId} className="text-muted-foreground size-4 shrink-0" />
          <span className="text-foreground min-w-0 flex-1 truncate text-[13px] font-medium">{info.label}</span>
          {info.badgeLabel && <Badge variant="secondary">{info.badgeLabel}</Badge>}
        </label>
      ))}
    </RadioGroup>
  )
}

function AddHarnessWizard({
  onClose,
  onCreated,
  onBusyChange,
  shownInstanceIds,
}: {
  readonly onClose: () => void
  readonly onCreated: (instanceId: string) => void
  readonly onBusyChange: (busy: boolean) => void
  readonly shownInstanceIds: ReadonlySet<string>
}) {
  const { settings, instances, idsInUse: reservedIds, create, upsert } = useHarnessInstancesStore()
  const uninstallAgent = useAcpRegistryUninstallStore()
  const { openExternal } = useNativeStore()
  const encryptionAvailable = settings.data?.encryptionAvailable ?? false
  const saving = useAction()

  const [step, setStep] = useState(PROVIDER_STEP)
  const [driver, setDriver] = useState<HarnessDriver>(INITIAL_DRIVER)
  const [identities, setIdentities] = useState<Readonly<Record<string, IdentityDraft>>>({})
  const [configs, setConfigs] = useState<Readonly<Record<string, ConfigDraft>>>({})
  const [agent, setAgent] = useState<AcpRegistryAgent | null>(null)
  const [localCommand, setLocalCommand] = useState(false)
  const [local, setLocal] = useState({ commandPath: '', argsText: '' })
  const [environment, setEnvironment] = useState<ReadonlyArray<EnvironmentDraft>>([])
  const [showMore, setShowMore] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [issue, setIssue] = useState<string | null>(null)
  const [createdId, setCreatedId] = useState<string | null>(null)
  const [localIssue, setLocalIssue] = useState<{ readonly field: LocalCommandField; readonly message: string } | null>(
    null,
  )
  const panelRef = useRef<HTMLDivElement>(null)
  // The id of the control that should take focus once the next step or flow swap has rendered.
  const focusTarget = useRef<string | null>(null)

  // A registry agent is downloaded when it is chosen, before any instance runs it. One that ends up unused (the
  // wizard closes, or another choice replaces it) has its files removed again. Main refuses to remove an agent an
  // instance still runs, so a stale answer here is harmless and a refusal is not worth reporting.
  const instancesRef = useRef(instances)
  useEffect(() => {
    instancesRef.current = instances
  })
  const releaseAgent = useCallback(
    (agentId: string) => {
      const current = instancesRef.current
      if (current !== null && isConfiguredRegistryAgent(current, agentId)) return
      void uninstallAgent({ agentId })
    },
    [uninstallAgent],
  )
  const unusedAgentId = useRef<string | null>(null)
  useEffect(() => {
    unusedAgentId.current = createdId === null && agent !== null ? agent.id : null
  })
  useEffect(
    () => () => {
      if (unusedAgentId.current !== null) releaseAgent(unusedAgentId.current)
    },
    [releaseAgent],
  )

  const busy = saving.pending || preparing
  useEffect(() => onBusyChange(busy), [busy, onBusyChange])

  const flow = wizardFlow(driver, localCommand)
  const steps = WIZARD_STEPS[flow]
  const info = harnessDriverInfo(driver)
  const identity = getIdentityDraft(identities, driver)
  const config = configs[driver] ?? {}
  const idsInUse = useMemo(
    () => (instances === null ? reservedIds : wizardIdsInUse(driver, instances, shownInstanceIds)),
    [driver, instances, reservedIds, shownInstanceIds],
  )
  const instanceId = identity.instanceIdOverride ?? suggestInstanceId(driver, identity.label, idsInUse)
  const idIssue = instanceIdIssue(instanceId, idsInUse)
  const selectionIssue = acpSelectionIssue(flow, { agentId: agent?.id ?? null, commandPath: local.commandPath })
  const defaultName = flow === 'registry' && agent !== null ? agent.name : info.label
  const previewName = identity.label.trim() || defaultName
  const gates: readonly WizardGate[] = [
    { step: PROVIDER_STEP, error: selectionIssue },
    { step: IDENTITY_STEP, error: idIssue },
  ]
  const summaries = [
    flow === 'local' ? 'Local ACP command' : flow === 'registry' ? (agent?.name ?? null) : info.label,
    previewName,
    null,
  ]
  const locked = busy || createdId !== null
  const lastStep = steps.length - 1
  const atCreation = step === creationStep(flow)

  const setIdentity = (update: Partial<IdentityDraft>) =>
    setIdentities(current => updateIdentityDraft(current, driver, update))
  const reset = () => {
    setAttempted(false)
    setIssue(null)
    setLocalIssue(null)
  }
  const selectDriver = (next: HarnessDriver) => {
    setDriver(next)
    setLocalCommand(false)
    reset()
  }

  const createInstance = async () => {
    if (locked) return
    setAttempted(true)
    setIssue(null)
    setLocalIssue(null)
    if (selectionIssue !== null) {
      setStep(PROVIDER_STEP)
      return
    }
    if (idIssue !== null) {
      setStep(IDENTITY_STEP)
      return
    }
    const built = buildHarnessInstance({
      flow,
      driver,
      label: identity.label,
      accentColor: identity.accentColor,
      config,
      encryptionAvailable,
      agentId: agent?.id ?? null,
      local,
      environment,
    })
    if (!built.ok) {
      if (flow === 'local' && built.field !== undefined) {
        // The command, its arguments and its variables are all entered on the Provider step: go back to the one at fault.
        if (built.field === 'environment') setIssue(built.message)
        else setLocalIssue({ field: built.field, message: built.message })
        focusTarget.current = built.field === 'commandPath' ? LOCAL_COMMAND_INPUT_ID : LOCAL_ARGS_INPUT_ID
        setShowMore(true)
        setStep(PROVIDER_STEP)
        return
      }
      setIssue(built.message)
      return
    }
    // A default instance that is not listed yet is synthesized, so `create` would refuse it: set it up in place.
    const save = isDriverDefaultInstance(driver, instanceId) ? upsert : create
    const created = await saving.run(() => save(instanceId, built.instance))
    if (!created) return
    onCreated(instanceId)
    if (flow === 'registry') {
      setCreatedId(instanceId)
      setStep(lastStep)
      return
    }
    toast.success('Provider added', { description: `${previewName} was added as "${instanceId}".` })
    onClose()
  }

  const navigate = (requested: number) => {
    if (locked) return
    const result = resolveWizardNavigation(step, requested, steps.length, gates)
    if (result.kind === 'blocked') setAttempted(true)
    if (flow === 'registry' && result.kind === 'navigate' && result.step === lastStep) {
      void createInstance()
      return
    }
    setIssue(null)
    setStep(result.step)
  }

  const back = () => {
    if (step === PROVIDER_STEP) {
      onClose()
      return
    }
    setIssue(null)
    setStep(step - 1)
  }
  const primary = () => (atCreation ? void createInstance() : navigate(step + 1))
  const submitOnEnter = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    primary()
  }

  const handlePrepared = (prepared: AcpRegistryAgent) => {
    if (agent !== null && agent.id !== prepared.id) releaseAgent(agent.id)
    setAgent(prepared)
    setDriver(ACP_DRIVER)
    setLocalCommand(false)
    setIdentities(current =>
      updateIdentityDraft(current, ACP_DRIVER, { label: prepared.name, instanceIdOverride: null }),
    )
    reset()
    setStep(IDENTITY_STEP)
  }
  const handleLocalCommand = () => {
    if (agent !== null) releaseAgent(agent.id)
    focusTarget.current = LOCAL_COMMAND_INPUT_ID
    setAgent(null)
    setDriver(ACP_DRIVER)
    setLocalCommand(true)
    setIdentities(current => updateIdentityDraft(current, ACP_DRIVER, { label: 'Local ACP', instanceIdOverride: null }))
    reset()
  }

  const fields = visibleConfigFields(driver, config, encryptionAvailable)
  const aboutUrl = agent?.website ?? agent?.repository ?? null
  const showIdError = attempted && idIssue !== null && step >= IDENTITY_STEP
  const showSelectionError = attempted && selectionIssue !== null && step === PROVIDER_STEP
  const commandError = showSelectionError
    ? selectionIssue
    : localIssue?.field === 'commandPath'
      ? localIssue.message
      : null
  const argsError = localIssue?.field === 'args' ? localIssue.message : null
  const error = issue ?? saving.error

  // A step or flow swap unmounts the control that had focus (Enter in a field, Configure manually, Continue to
  // sign-in), which would drop focus to the page behind the dialog. Focus goes to the control the swap was meant to
  // reveal, else to the first control of the new panel, else to the footer. Focus that is still inside the dialog on
  // a live control (the Next button, say) is left alone.
  const swapKey = `${step}:${flow}:${createdId ?? ''}`
  const shownSwap = useRef(swapKey)
  useEffect(() => {
    if (shownSwap.current === swapKey) return
    shownSwap.current = swapKey
    const panel = panelRef.current
    const popup = panel?.closest<HTMLElement>('[role="dialog"]') ?? null
    const target = focusTarget.current === null ? null : document.getElementById(focusTarget.current)
    focusTarget.current = null
    if (target !== null) {
      target.focus()
      return
    }
    const active = document.activeElement
    if (popup === null || (active !== null && active !== document.body && active !== popup && popup.contains(active)))
      return
    const enabled = ':not([disabled]):not([aria-disabled="true"])'
    const next =
      panel?.querySelector<HTMLElement>(
        `input${enabled}, textarea${enabled}, button${enabled}, [role="radio"]${enabled}`,
      ) ?? popup.querySelector<HTMLElement>(`[data-slot="wizard-footer"] button${enabled}`)
    next?.focus()
  }, [swapKey])

  return (
    <>
      <WizardHeader
        title="Add provider"
        description="Add another account, an agent from the ACP Registry, or a local ACP command."
      >
        <WizardSteps
          steps={steps}
          currentStep={step}
          summaries={summaries}
          isStepDisabled={() => locked}
          onStepChange={navigate}
        />
      </WizardHeader>

      {createdId !== null ? (
        <>
          <WizardPanel ref={panelRef}>
            <p className="text-muted-foreground text-[12.5px]">
              {previewName} was added. Sign in now, or do it later from its settings.
            </p>
            <div className="border-border rounded-lg border">
              <HarnessAuthSection instanceId={createdId} driver={ACP_DRIVER} />
            </div>
          </WizardPanel>
          <SignInFooter instanceId={createdId} onFinish={onClose} />
        </>
      ) : (
        <>
          <WizardPanel ref={panelRef}>
            {step === PROVIDER_STEP && (
              <>
                <section className="flex flex-col gap-2" aria-labelledby="add-harness-provider-heading">
                  <h3 id="add-harness-provider-heading" className="text-foreground text-[12.5px] font-medium">
                    Provider
                  </h3>
                  <ProviderGrid
                    options={FEATURED_DRIVERS}
                    value={driver}
                    disabled={preparing}
                    label="Providers"
                    onSelect={selectDriver}
                  />
                </section>
                <Collapsible open={showMore} onOpenChange={setShowMore}>
                  <CollapsibleTrigger render={<Button type="button" variant="ghost" size="xs" />} disabled={preparing}>
                    {showMore ? 'Show less' : 'Show more'}
                    <ChevronDown className={showMore ? 'rotate-180 transition-transform' : 'transition-transform'} />
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <div className="flex flex-col gap-4 pt-3">
                      {MORE_DRIVERS.length > 0 && (
                        <ProviderGrid
                          options={MORE_DRIVERS}
                          value={driver}
                          disabled={preparing}
                          label="More providers"
                          onSelect={selectDriver}
                        />
                      )}
                      <div className="text-muted-foreground flex items-center gap-3 text-[11.5px]">
                        <div aria-hidden className="border-border flex-1 border-t" />
                        <span>Or choose from ACP Registry</span>
                        <div aria-hidden className="border-border flex-1 border-t" />
                      </div>
                      {flow === 'local' ? (
                        <section className="flex flex-col gap-3" aria-label="Local ACP command">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <h3 className="text-foreground text-[12.5px] font-medium">Local ACP command</h3>
                              <p className="text-muted-foreground mt-0.5 text-[11.5px]">
                                Run an ACP executable that is already installed on this computer.
                              </p>
                            </div>
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              onClick={() => {
                                focusTarget.current = REGISTRY_SEARCH_INPUT_ID
                                setLocalCommand(false)
                              }}
                            >
                              Search registry
                            </Button>
                          </div>
                          <WizardField id={LOCAL_COMMAND_INPUT_ID} label="Executable" error={commandError}>
                            <Input
                              id={LOCAL_COMMAND_INPUT_ID}
                              size="sm"
                              className="font-mono"
                              placeholder="/usr/local/bin/my-agent"
                              autoComplete="off"
                              spellCheck={false}
                              aria-invalid={commandError !== null}
                              aria-describedby={commandError !== null ? `${LOCAL_COMMAND_INPUT_ID}-error` : undefined}
                              value={local.commandPath}
                              onChange={event => {
                                setLocalIssue(null)
                                setLocal(current => ({ ...current, commandPath: event.target.value }))
                              }}
                            />
                          </WizardField>
                          <WizardField
                            id={LOCAL_ARGS_INPUT_ID}
                            label="Arguments"
                            description="One argument per line. Credentials belong in environment variables."
                            error={argsError}
                          >
                            <Textarea
                              id={LOCAL_ARGS_INPUT_ID}
                              rows={2}
                              spellCheck={false}
                              aria-invalid={argsError !== null}
                              aria-describedby={
                                argsError !== null
                                  ? `${LOCAL_ARGS_INPUT_ID}-description ${LOCAL_ARGS_INPUT_ID}-error`
                                  : `${LOCAL_ARGS_INPUT_ID}-description`
                              }
                              className="min-h-0 font-mono text-[12px] md:text-[12px]"
                              placeholder="--acp"
                              value={local.argsText}
                              onChange={event => {
                                setLocalIssue(null)
                                setLocal(current => ({ ...current, argsText: event.target.value }))
                              }}
                            />
                          </WizardField>
                          <WizardEnvironmentEditor
                            drafts={environment}
                            encryptionAvailable={encryptionAvailable}
                            onChange={setEnvironment}
                          />
                        </section>
                      ) : (
                        <>
                          <AcpRegistrySearchStep
                            onPrepared={handlePrepared}
                            onLocalCommand={handleLocalCommand}
                            onBusyChange={setPreparing}
                          />
                          {showSelectionError && (
                            <p role="alert" className="text-destructive text-[11.5px]">
                              {selectionIssue}
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </>
            )}

            {step === IDENTITY_STEP && (
              <>
                {flow === 'registry' && agent !== null && (
                  <div className="border-border flex items-start justify-between gap-3 border-b pb-3">
                    <div className="min-w-0">
                      <p className="text-foreground truncate text-[13px] font-medium">{agent.name}</p>
                      <p className="text-muted-foreground mt-0.5 text-[11.5px]">
                        Version {agent.version}, {agent.distribution}
                      </p>
                      {agent.integrity === 'https-only' && (
                        <p className="text-muted-foreground mt-1 text-[11.5px]">
                          The registry lists no checksum for this agent, so only the secure connection protects the
                          download.
                        </p>
                      )}
                    </div>
                    {aboutUrl !== null && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        aria-label={`About ${agent.name}`}
                        onClick={() => openExternal(aboutUrl)}
                      >
                        About <ExternalLink />
                      </Button>
                    )}
                  </div>
                )}
                <WizardField id="add-harness-label" label="Label" description="Shown in the provider list.">
                  <Input
                    id="add-harness-label"
                    size="sm"
                    placeholder="e.g. Work"
                    maxLength={64}
                    autoComplete="off"
                    aria-describedby="add-harness-label-description"
                    value={identity.label}
                    onChange={event => setIdentity({ label: event.target.value })}
                    onKeyDown={submitOnEnter}
                  />
                </WizardField>
                <WizardField
                  id="add-harness-instance-id"
                  label="Instance ID"
                  description="Letters, digits, - and _. It cannot be changed later."
                  error={showIdError ? idIssue : null}
                >
                  <Input
                    id="add-harness-instance-id"
                    size="sm"
                    className="font-mono"
                    placeholder={`${driver}_work`}
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={showIdError}
                    aria-describedby={
                      showIdError
                        ? 'add-harness-instance-id-description add-harness-instance-id-error'
                        : 'add-harness-instance-id-description'
                    }
                    value={instanceId}
                    onChange={event => setIdentity({ instanceIdOverride: event.target.value })}
                    onKeyDown={submitOnEnter}
                  />
                </WizardField>
                <div className="flex items-center justify-between gap-3">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-foreground text-[12.5px] font-medium">Accent colour</span>
                    <span className="text-muted-foreground text-[11px]">Optional marker shown in the picker.</span>
                  </div>
                  <AccentColorPicker
                    name={previewName}
                    value={normalizeAccentColor(identity.accentColor)}
                    onCommit={color => setIdentity({ accentColor: color ?? '' })}
                  />
                </div>
              </>
            )}

            {flow === 'standard' && step === lastStep && (
              <>
                {fields.length > 0 ? (
                  <WizardConfigFields
                    fields={fields}
                    draft={config}
                    idPrefix={`add-harness-${driver}`}
                    onChange={(key, value) =>
                      setConfigs(current => ({
                        ...current,
                        [driver]: setConfigValue(current[driver] ?? {}, key, value),
                      }))
                    }
                  />
                ) : (
                  <p className="text-muted-foreground text-[12.5px]">
                    This provider has no settings to configure. You can add it now.
                  </p>
                )}
                {driver === 'antigravity' && (
                  <p className="text-muted-foreground text-[11.5px]">
                    After it is added, install the runtime and sign in from the instance's settings.
                  </p>
                )}
              </>
            )}

            {error !== null && (
              <p role="alert" className="text-destructive text-[11.5px] break-words">
                {error}
              </p>
            )}
          </WizardPanel>

          <WizardFooter>
            <Button type="button" variant={step === PROVIDER_STEP ? 'ghost' : 'outline'} disabled={busy} onClick={back}>
              {step === PROVIDER_STEP ? 'Cancel' : 'Back'}
            </Button>
            <Button type="button" disabled={busy} onClick={primary}>
              {atCreation
                ? saving.pending
                  ? 'Adding…'
                  : flow === 'registry'
                    ? 'Continue to sign-in'
                    : 'Add instance'
                : 'Next'}
            </Button>
          </WizardFooter>
        </>
      )}
    </>
  )
}

/** Done once the agent is signed in, Skip for now before that. */
function SignInFooter({ instanceId, onFinish }: { readonly instanceId: string; readonly onFinish: () => void }) {
  const auth = useHarnessAuthStore(instanceId).state.data
  return (
    <WizardFooter>
      <Button type="button" onClick={onFinish}>
        {auth?.signedIn === true ? 'Done' : 'Skip for now'}
      </Button>
    </WizardFooter>
  )
}
