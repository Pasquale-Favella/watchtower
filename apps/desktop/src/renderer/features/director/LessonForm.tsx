import {
  DIRECTOR_LESSON_MAX_CHARS,
  type DirectorLesson,
  type DirectorLessonScope,
} from '@watchtower/shared/schemas/director'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import { useState } from 'react'

import { RemoteNotice } from '@/renderer/components/blocks/RemoteBoundary'
import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { remoteData } from '@/renderer/platform/lib/remote'

import { useDirectorProjectName, useDirectorProjects, useLessonActions } from './director-hooks.js'
import { LessonScope } from './LessonScope.js'

const EVERYWHERE = 'everywhere'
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
      {scope._tag === 'chat' ? <LessonScope scope={scope} /> : <ScopeSelect scope={scope} onChange={setScope} />}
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
  onChange,
}: {
  readonly scope: DirectorLessonScope
  readonly onChange: (scope: DirectorLessonScope) => void
}) {
  const projects = useDirectorProjects()
  const selected = scope._tag === 'project' ? scope.projectId : undefined
  const selectedName = useDirectorProjectName(selected)
  return (
    <Select
      value={selected ?? EVERYWHERE}
      onValueChange={value =>
        onChange(
          value === null || value === EVERYWHERE
            ? { _tag: 'everywhere' }
            : { _tag: 'project', projectId: value as ProjectId },
        )
      }
    >
      <SelectTrigger size="sm" aria-label="Where the lesson applies" className="w-44">
        <SelectValue>{selected ? selectedName : 'Everywhere'}</SelectValue>
      </SelectTrigger>
      <SelectContent>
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
