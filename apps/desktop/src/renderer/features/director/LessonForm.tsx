import {
  DIRECTOR_LESSON_MAX_CHARS,
  type DirectorLesson,
  type DirectorLessonScope,
} from '@watchtower/shared/schemas/director'
import type { ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import { useState } from 'react'

import { RemoteNotice } from '@/renderer/components/blocks/RemoteBoundary'
import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { useAllProjects, useProjectName } from '@/renderer/features/workspace/public'
import { remoteData } from '@/renderer/platform/lib/remote'

import { useLessonActions } from './director-hooks.js'

const EVERYWHERE = 'everywhere'
const ONE_CHAT = 'chat'
const ALL_PROJECTS: DirectorLessonScope = { _tag: 'everywhere' }

export function LessonForm({
  lesson,
  initialScope = ALL_PROJECTS,
  onClose,
}: {
  readonly lesson?: DirectorLesson
  readonly initialScope?: DirectorLessonScope
  readonly onClose: () => void
}) {
  const { save, saving } = useLessonActions()
  const [text, setText] = useState(lesson?.text ?? '')
  const [scope, setScope] = useState<DirectorLessonScope>(lesson?.scope ?? initialScope)
  const firstScope = lesson?.scope ?? initialScope
  const chat = firstScope._tag === 'chat' ? firstScope.taskId : undefined
  const trimmed = text.trim()
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={event => {
        event.preventDefault()
        if (!trimmed) return
        void save({ ...(lesson ? { id: lesson.id } : {}), text: trimmed, scope }).then(ok => {
          if (ok) onClose()
        })
      }}
    >
      <Input
        autoFocus
        aria-label="Lesson"
        placeholder="For example: run the tests before you say it is done."
        className="h-8 min-w-64 flex-1 text-sm"
        value={text}
        maxLength={DIRECTOR_LESSON_MAX_CHARS}
        onChange={event => setText(event.target.value)}
      />
      <ScopeSelect scope={scope} chat={chat} onChange={setScope} />
      <Button type="submit" size="sm" disabled={saving || !trimmed}>
        Save
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={onClose}>
        Cancel
      </Button>
    </form>
  )
}

function ScopeSelect({
  scope,
  chat,
  onChange,
}: {
  readonly scope: DirectorLessonScope
  /** Offered only where the form is about one chat. */
  readonly chat: TaskId | undefined
  readonly onChange: (scope: DirectorLessonScope) => void
}) {
  const projects = useAllProjects()
  const selected = scope._tag === 'project' ? scope.projectId : undefined
  const selectedName = useProjectName(selected)
  return (
    <Select
      value={selected ?? (scope._tag === 'chat' ? ONE_CHAT : EVERYWHERE)}
      onValueChange={value => {
        if (value === null || value === EVERYWHERE) onChange(ALL_PROJECTS)
        else if (value === ONE_CHAT) {
          if (chat !== undefined) onChange({ _tag: 'chat', taskId: chat })
        } else onChange({ _tag: 'project', projectId: value as ProjectId })
      }}
    >
      <SelectTrigger size="sm" aria-label="Where the lesson applies" className="w-44">
        <SelectValue>{selected ? selectedName : scope._tag === 'chat' ? 'This chat' : 'Everywhere'}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {chat !== undefined && <SelectItem value={ONE_CHAT}>This chat</SelectItem>}
        <SelectItem value={EVERYWHERE}>Everywhere</SelectItem>
        <RemoteNotice remote={projects} />
        {remoteData(projects)
          ?.filter(project => !project.archivedAt || project.id === selected)
          .map(project => (
            <SelectItem key={project.id} value={project.id}>
              {project.name}
            </SelectItem>
          ))}
      </SelectContent>
    </Select>
  )
}
