import {
  DIRECTOR_DEFAULT_INSTRUCTIONS,
  DIRECTOR_INSTRUCTIONS_MAX_CHARS,
  type DirectorSettings,
} from '@watchtower/shared/schemas/director'
import { ChevronDown } from 'lucide-react'
import { useState } from 'react'

import { RemoteBoundary, RemoteNotice } from '@/renderer/components/blocks/RemoteBoundary'
import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Button } from '@/renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { Textarea } from '@/renderer/components/ui/textarea'
import {
  automaticChecksText,
  type CheckTimes,
  useDirectorAgentScope,
  useDirectorOverview,
  useDirectorProjects,
  useDirectorSettings,
} from '@/renderer/features/director/public'
import { ScopedAgentPicker } from '@/renderer/features/workspace/public-ui'
import { useTick } from '@/renderer/platform/hooks/use-tick'
import { remoteData } from '@/renderer/platform/lib/remote'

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

const IDLE_MINUTES = [1, 3, 5, 10, 30, 60]
const CHECK_MINUTES = [5, 15, 30, 60, 120, 240, 1440]
const minutes = (value: number) => {
  if (value < 60 || value % 60 !== 0) return value === 1 ? '1 minute' : `${value} minutes`
  return value === 60 ? '1 hour' : `${value / 60} hours`
}
const MODES = [
  { value: 'off', label: 'Off' },
  { value: 'learning', label: 'Learning' },
]

export function DirectorPane(): React.JSX.Element {
  const overview = useDirectorOverview()
  return (
    <RemoteBoundary remote={overview} loadingLabel="Loading Director settings…">
      {data => <DirectorSettingsForm settings={data.settings} times={data} />}
    </RemoteBoundary>
  )
}

function DirectorSettingsForm({
  settings,
  times,
}: {
  readonly settings: DirectorSettings
  readonly times: CheckTimes
}) {
  const { change } = useDirectorSettings()
  const scope = useDirectorAgentScope(settings.agent)
  const now = useTick(60_000)
  return (
    <div className="flex flex-col gap-5">
      <SettingsSection title="How it works">
        <SettingsRow>
          <SettingsRowContent>
            <SettingsRowLabel>Agent</SettingsRowLabel>
            <SettingsRowDescription>
              Reads stopped chats and drafts the replies. New chats keep their own agent.
            </SettingsRowDescription>
          </SettingsRowContent>
          <SettingsRowControl className="rounded-md border">
            <ScopedAgentPicker scope={scope} />
          </SettingsRowControl>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="Automatic checks">
        <SettingsRow>
          <SettingsRowContent>
            <SettingsRowLabel>Mode</SettingsRowLabel>
            <SettingsRowDescription>
              In Learning, Director reads your stopped chats by itself and drafts replies. You approve each one.
            </SettingsRowDescription>
          </SettingsRowContent>
          <SettingsRowControl>
            <SegTabs
              aria-label="Director mode"
              options={MODES}
              value={settings.mode}
              onChange={mode => void change({ mode: mode as DirectorSettings['mode'] })}
            />
          </SettingsRowControl>
        </SettingsRow>
        <SettingsRow>
          <SettingsRowContent>
            <SettingsRowLabel htmlFor="settings-director-every">Check every</SettingsRowLabel>
            <SettingsRowDescription>{automaticChecksText(settings.mode, times, now)}</SettingsRowDescription>
          </SettingsRowContent>
          <SettingsRowControl>
            <MinutesSelect
              id="settings-director-every"
              options={CHECK_MINUTES}
              value={settings.checkEveryMinutes}
              disabled={settings.mode === 'off'}
              onChange={checkEveryMinutes => void change({ checkEveryMinutes })}
            />
          </SettingsRowControl>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="Where it works">
        <SettingsRow>
          <SettingsRowContent>
            <SettingsRowLabel>Projects</SettingsRowLabel>
            <SettingsRowDescription>Director reads only the projects you choose.</SettingsRowDescription>
          </SettingsRowContent>
          <SettingsRowControl>
            <ProjectsMenu selected={settings.projectIds} onChange={projectIds => void change({ projectIds })} />
          </SettingsRowControl>
        </SettingsRow>
        <SettingsRow>
          <SettingsRowContent>
            <SettingsRowLabel htmlFor="settings-director-idle">Wait before checking a chat</SettingsRowLabel>
            <SettingsRowDescription>Gives you time to answer first.</SettingsRowDescription>
          </SettingsRowContent>
          <SettingsRowControl>
            <MinutesSelect
              id="settings-director-idle"
              options={IDLE_MINUTES}
              value={settings.idleMinutes}
              onChange={idleMinutes => void change({ idleMinutes })}
            />
          </SettingsRowControl>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="Instructions">
        <InstructionsRow value={settings.instructions} onSave={instructions => change({ instructions })} />
      </SettingsSection>
    </div>
  )
}

function MinutesSelect({
  id,
  options,
  value,
  disabled,
  onChange,
}: {
  readonly id: string
  readonly options: ReadonlyArray<number>
  readonly value: number
  readonly disabled?: boolean
  readonly onChange: (value: number) => void
}) {
  return (
    <Select
      value={String(value)}
      disabled={disabled}
      onValueChange={next => {
        if (next) onChange(Number(next))
      }}
    >
      <SelectTrigger id={id} size="sm" className="w-32">
        <SelectValue>{minutes(value)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map(option => (
          <SelectItem key={option} value={String(option)}>
            {minutes(option)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function ProjectsMenu({
  selected,
  onChange,
}: {
  readonly selected: DirectorSettings['projectIds']
  readonly onChange: (projectIds: DirectorSettings['projectIds']) => void
}) {
  const remote = useDirectorProjects()
  const projects = remoteData(remote)?.filter(project => !project.archivedAt || selected.includes(project.id))
  const label =
    selected.length === 0 ? 'Choose projects' : selected.length === 1 ? '1 project' : `${selected.length} projects`
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" className="font-normal" />}>
        {label}
        <ChevronDown className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-72 min-w-56 overflow-y-auto">
        <RemoteNotice remote={remote} />
        {projects?.length === 0 && <p className="text-muted-foreground px-2 py-1.5 text-xs">No projects yet</p>}
        {projects?.map(project => (
          <DropdownMenuCheckboxItem
            key={project.id}
            checked={selected.includes(project.id)}
            closeOnClick={false}
            onCheckedChange={checked =>
              onChange(checked ? [...selected, project.id] : selected.filter(id => id !== project.id))
            }
          >
            {project.archivedAt ? `${project.name} (archived)` : project.name}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function InstructionsRow({
  value,
  onSave,
}: {
  readonly value: string
  readonly onSave: (value: string) => Promise<boolean>
}) {
  /** Null while it shows the saved text. A failed save keeps what the user typed. */
  const [draft, setDraft] = useState<string | null>(null)
  const save = () => {
    const next = draft?.trim()
    if (!next || next === value) setDraft(null)
    else void onSave(next).then(ok => ok && setDraft(latest => (latest === draft ? null : latest)))
  }
  return (
    <SettingsRow layout="stacked">
      <SettingsRowHeader>
        <SettingsRowContent>
          <SettingsRowLabel htmlFor="settings-director-instructions">What Director may do</SettingsRowLabel>
          <SettingsRowDescription>
            Applies from the next check. Each chat keeps its own permissions.
          </SettingsRowDescription>
        </SettingsRowContent>
        {value !== DIRECTOR_DEFAULT_INSTRUCTIONS && (
          <SettingsRowReset
            label="Reset instructions"
            onReset={() => {
              setDraft(null)
              void onSave(DIRECTOR_DEFAULT_INSTRUCTIONS)
            }}
          />
        )}
      </SettingsRowHeader>
      <Textarea
        id="settings-director-instructions"
        className="min-h-20 text-xs md:text-xs"
        value={draft ?? value}
        maxLength={DIRECTOR_INSTRUCTIONS_MAX_CHARS}
        onChange={event => setDraft(event.target.value)}
        onBlur={save}
      />
    </SettingsRow>
  )
}
