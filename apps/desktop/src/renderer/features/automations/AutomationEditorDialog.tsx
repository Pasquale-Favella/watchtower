import {
  AUTOMATION_NAME_MAX_CHARS,
  AUTOMATION_PROMPT_MAX_CHARS,
  type AutomationDestination,
  type AutomationView,
} from '@watchtower/shared/schemas/automation'
import type { AgentChoice } from '@watchtower/shared/schemas/execution'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import { useState } from 'react'

import { RemoteNotice } from '@/renderer/components/blocks/RemoteBoundary'
import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Button } from '@/renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/renderer/components/ui/dialog'
import { Field, FieldDescription, FieldLabel, FieldTitle } from '@/renderer/components/ui/field'
import { Input } from '@/renderer/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { Textarea } from '@/renderer/components/ui/textarea'
import {
  accessModeConfig,
  resolveAccessMode,
  useAllProjects,
  useProjectName,
  useWorkspaceAgentPreferences,
  useWorkspaceConnectionCatalog,
  useWorkspaceConnections,
} from '@/renderer/features/workspace/public'
import { ScopedAgentPicker } from '@/renderer/features/workspace/public-ui'
import { useTick } from '@/renderer/platform/hooks/use-tick'
import { remoteData } from '@/renderer/platform/lib/remote'

import { changedSince, keepLatest } from './automation-edit.js'
import { useAutomationActions, useAutomations } from './automations-hooks.js'
import { isStartable, newTimingDraft, readTiming, timingDraftOf } from './timing-draft.js'
import { WhenField } from './WhenField.js'

const DESTINATIONS: Readonly<Record<AutomationDestination, { readonly label: string; readonly description: string }>> =
  {
    newChat: { label: 'New chat each time', description: 'Every run opens its own chat.' },
    sameChat: { label: 'Same chat', description: 'Every run continues one chat and remembers the earlier ones.' },
    sameChatFresh: {
      label: 'Same chat, fresh session',
      description: 'Every run writes in one chat, and the agent starts without the earlier messages.',
    },
  }
const DESTINATION_OPTIONS = Object.entries(DESTINATIONS).map(([value, { label }]) => ({ value, label }))

export function AutomationEditorDialog({
  open,
  automation,
  onClose,
}: {
  readonly open: boolean
  /** Absent for a new one. */
  readonly automation?: AutomationView | undefined
  readonly onClose: () => void
}) {
  return (
    <Dialog open={open} disablePointerDismissal onOpenChange={next => !next && onClose()}>
      <DialogContent className="max-h-[calc(100%-4rem)] grid-rows-[auto_minmax(0,1fr)] gap-0 p-0 sm:max-w-xl">
        <DialogHeader className="border-b p-4">
          <DialogTitle>{automation ? 'Edit automation' : 'New automation'}</DialogTitle>
          <DialogDescription className="sr-only">
            Starts an agent with your prompt at the times you set.
          </DialogDescription>
        </DialogHeader>
        <AutomationForm automation={automation} onClose={onClose} />
      </DialogContent>
    </Dialog>
  )
}

/** What the user has not chosen yet comes from their last new chat. */
function useDefaultAgent(): AgentChoice | null {
  const { connectionId, modelId, modeId, configValues } = useWorkspaceAgentPreferences()
  const connection = remoteData(useWorkspaceConnections())?.items.find(item => item.connectionId === connectionId)
  if (!connection) return null
  return { driverId: connection.driverId, connectionId, modelId: modelId || null, modeId: modeId || null, configValues }
}

function AutomationForm({
  automation,
  onClose,
}: {
  readonly automation: AutomationView | undefined
  readonly onClose: () => void
}) {
  const now = useTick(15_000)
  const { save, saving } = useAutomationActions()
  // The form stays on screen while the dialog closes, where a second click must not save again.
  const [saved, setSaved] = useState(false)
  const latest = remoteData(useAutomations())?.find(item => item.id === automation?.id)
  const preferences = useWorkspaceAgentPreferences()
  const defaultAgent = useDefaultAgent()
  const [name, setName] = useState(automation?.name ?? '')
  const [prompt, setPrompt] = useState(automation?.prompt ?? '')
  const [openedWhen] = useState(() => (automation ? timingDraftOf(automation.timing, now) : newTimingDraft(now)))
  const [when, setWhen] = useState(openedWhen)
  const [projectId, setProjectId] = useState<ProjectId | null>(automation?.projectId ?? null)
  const [chosenAgent, setChosenAgent] = useState<AgentChoice | null>(automation?.agent ?? null)
  const [accessMode, setAccessMode] = useState(automation?.accessMode ?? preferences.accessMode)
  const [destination, setDestination] = useState<AutomationDestination>(automation?.destination ?? 'newChat')

  const agent = chosenAgent ?? defaultAgent
  const inspection = remoteData(useWorkspaceConnectionCatalog(agent?.connectionId ?? '').inspection)
  const access = resolveAccessMode(accessMode, inspection?.accessModes)
  // Reading an untouched form could write the same time in another way, which would count as an edit.
  const untouched = automation && JSON.stringify(when) === JSON.stringify(openedWhen)
  const timing = untouched ? automation.timing : readTiming(when)
  const sameTiming = automation !== undefined && JSON.stringify(automation.timing) === JSON.stringify(timing)
  // Its time can pass while the dialog is open; the rest can still be saved, and only a new time starts it again.
  const finished = automation?.timing._tag === 'once' && automation.timing.at <= now
  const startable = isStartable(timing, now) || (finished && sameTiming)
  const ready = name.trim() !== '' && prompt.trim() !== '' && projectId !== null && agent !== null && startable

  const submit = () => {
    if (!ready || saving || saved || timing._tag === 'problem') return
    const draft = {
      name: name.trim(),
      prompt: prompt.trim(),
      projectId,
      agent,
      accessMode: access.mode,
      destination,
      timing,
    }
    void save({ id: automation?.id, draft: automation && latest ? keepLatest(draft, automation, latest) : draft }).then(
      ok => {
        if (!ok) return
        setSaved(true)
        onClose()
      },
    )
  }
  return (
    <form
      noValidate
      className="grid min-h-0 grid-rows-[minmax(0,1fr)_auto]"
      onSubmit={event => {
        event.preventDefault()
        submit()
      }}
    >
      <div className="flex min-h-0 flex-col gap-5 overflow-y-auto p-4">
        {automation && latest && !saved && changedSince(automation, latest) && (
          <p role="status" className="bg-muted/40 rounded-lg border px-3 py-2 text-sm">
            This automation changed while you were editing. Saving keeps your edits, and those changes everywhere else.
          </p>
        )}
        <Field>
          <FieldLabel htmlFor="automation-name">Name</FieldLabel>
          <Input
            id="automation-name"
            autoFocus
            placeholder="Morning dependency check"
            value={name}
            maxLength={AUTOMATION_NAME_MAX_CHARS}
            onChange={event => setName(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="automation-prompt">What should the agent do?</FieldLabel>
          <Textarea
            id="automation-prompt"
            className="max-h-48 min-h-20"
            placeholder="Check for outdated dependencies and list the ones worth updating."
            value={prompt}
            maxLength={AUTOMATION_PROMPT_MAX_CHARS}
            onChange={event => setPrompt(event.target.value)}
          />
        </Field>
        <Field>
          <FieldTitle>When</FieldTitle>
          <WhenField
            draft={when}
            onChange={setWhen}
            preview={{
              now,
              plannedAt: sameTiming ? automation.nextDueAt : null,
              finished: finished && sameTiming,
              paused: automation !== undefined && !automation.enabled && (!finished || sameTiming),
            }}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="automation-project">Project</FieldLabel>
          <ProjectSelect id="automation-project" projectId={projectId} onChange={setProjectId} />
        </Field>
        <Field>
          <FieldTitle>Agent</FieldTitle>
          <div className="flex flex-wrap items-center gap-2">
            <div className="rounded-lg border">
              <ScopedAgentPicker
                scope={{ agent, update: change => setChosenAgent(current => change(current ?? defaultAgent)) }}
              />
            </div>
            <Select value={access.mode} onValueChange={mode => mode && setAccessMode(mode)}>
              <SelectTrigger aria-label="Permissions">
                <SelectValue>{accessModeConfig[access.mode].label}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {access.options.map(option => (
                  <SelectItem key={option.mode} value={option.mode}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <FieldDescription className="text-xs">
            {accessModeConfig[access.mode].description}
            {access.mode !== 'full-access' && ' A run that asks waits for you in its chat.'}
          </FieldDescription>
        </Field>
        <Field>
          <FieldTitle>Where it runs</FieldTitle>
          <SegTabs
            aria-label="Where it runs"
            options={DESTINATION_OPTIONS}
            value={destination}
            onChange={value => setDestination(value as AutomationDestination)}
          />
          <FieldDescription className="text-xs">{DESTINATIONS[destination].description}</FieldDescription>
        </Field>
      </div>
      <DialogFooter className="mx-0 mb-0">
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={!ready || saving || saved}>
          {automation ? 'Save' : 'Create automation'}
        </Button>
      </DialogFooter>
    </form>
  )
}

function ProjectSelect({
  id,
  projectId,
  onChange,
}: {
  readonly id: string
  readonly projectId: ProjectId | null
  readonly onChange: (projectId: ProjectId) => void
}) {
  const projects = useAllProjects()
  const name = useProjectName(projectId ?? undefined)
  return (
    <Select value={projectId} onValueChange={next => next && onChange(next)}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue>{projectId === null ? 'Choose a project' : name}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <RemoteNotice remote={projects} />
        {remoteData(projects)
          ?.filter(project => !project.archivedAt || project.id === projectId)
          .map(project => (
            <SelectItem key={project.id} value={project.id}>
              {project.archivedAt ? `${project.name} (archived)` : project.name}
            </SelectItem>
          ))}
      </SelectContent>
    </Select>
  )
}
