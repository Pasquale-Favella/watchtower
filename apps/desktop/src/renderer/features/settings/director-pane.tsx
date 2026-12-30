import {
  DIRECTOR_DEFAULT_INSTRUCTIONS,
  DIRECTOR_INSTRUCTIONS_MAX_CHARS,
  type DirectorSettings,
} from '@watchtower/shared/schemas/director'
import { ChevronDown } from 'lucide-react'
import { useState } from 'react'

import { RemoteBoundary, RemoteNotice } from '@/renderer/components/blocks/RemoteBoundary'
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
  useDirectorAgentScope,
  useDirectorOverview,
  useDirectorProjects,
  useDirectorSettings,
} from '@/renderer/features/director/public'
import { ScopedAgentPicker } from '@/renderer/features/workspace/public-ui'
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
const minutes = (value: number) => (value === 1 ? '1 minute' : `${value} minutes`)

export function DirectorPane(): React.JSX.Element {
  const overview = useDirectorOverview()
  return (
    <RemoteBoundary remote={overview} loadingLabel="Loading Director settings…">
      {({ settings }) => <DirectorSettingsForm settings={settings} />}
    </RemoteBoundary>
  )
}

function DirectorSettingsForm({ settings }: { readonly settings: DirectorSettings }) {
  const { change } = useDirectorSettings()
  const scope = useDirectorAgentScope(settings.agent)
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
            <Select
              value={String(settings.idleMinutes)}
              onValueChange={value => {
                if (value) void change({ idleMinutes: Number(value) })
              }}
            >
              <SelectTrigger id="settings-director-idle" size="sm" className="w-32">
                <SelectValue>{minutes(settings.idleMinutes)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {IDLE_MINUTES.map(value => (
                  <SelectItem key={value} value={String(value)}>
                    {minutes(value)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsRowControl>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="Instructions">
        <InstructionsRow value={settings.instructions} onSave={instructions => change({ instructions })} />
      </SettingsSection>
    </div>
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
