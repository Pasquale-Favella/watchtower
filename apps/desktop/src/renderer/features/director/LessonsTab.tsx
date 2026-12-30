import {
  DIRECTOR_LESSON_MAX_CHARS,
  type DirectorLesson,
  type DirectorLessonScope,
} from '@watchtower/shared/schemas/director'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { RemoteNotice } from '@/renderer/components/blocks/RemoteBoundary'
import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Button } from '@/renderer/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/renderer/components/ui/empty'
import { Input } from '@/renderer/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { Switch } from '@/renderer/components/ui/switch'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { remoteData } from '@/renderer/platform/lib/remote'
import { cn } from '@/renderer/platform/lib/utils'

import { useDirectorProjectName, useDirectorProjects, useLessonActions } from './director-hooks.js'
import { LessonScope } from './LessonScope.js'

type Filter = 'all' | 'everywhere' | 'narrow'
const FILTERS: ReadonlyArray<{ readonly value: Filter; readonly label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'everywhere', label: 'Everywhere' },
  { value: 'narrow', label: 'One project or chat' },
]
const EVERYWHERE = 'everywhere'

export function LessonsTab({ lessons }: { readonly lessons: readonly DirectorLesson[] }) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [editing, setEditing] = useState<DirectorLesson['id'] | 'new' | null>(null)
  const needle = search.trim().toLocaleLowerCase()
  const shown = lessons.filter(
    lesson =>
      (filter === 'all' || (filter === 'everywhere') === (lesson.scope._tag === 'everywhere')) &&
      lesson.text.toLocaleLowerCase().includes(needle),
  )
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          aria-label="Search lessons"
          placeholder="Search lessons"
          className="h-8 w-56 text-xs"
          value={search}
          onChange={event => setSearch(event.target.value)}
        />
        <SegTabs
          aria-label="Show lessons"
          options={FILTERS}
          value={filter}
          onChange={value => setFilter(value as Filter)}
        />
        <Button size="sm" className="ml-auto" disabled={editing === 'new'} onClick={() => setEditing('new')}>
          <Plus />
          Add lesson
        </Button>
      </div>
      {editing === 'new' && <LessonForm onClose={() => setEditing(null)} />}
      {shown.length > 0 ? (
        <ul className="bg-card divide-y rounded-lg border">
          {shown.map(lesson => (
            <li key={lesson.id} className="px-4 py-2.5">
              {editing === lesson.id ? (
                <LessonForm lesson={lesson} onClose={() => setEditing(null)} />
              ) : (
                <LessonRow lesson={lesson} onEdit={() => setEditing(lesson.id)} />
              )}
            </li>
          ))}
        </ul>
      ) : (
        editing !== 'new' && (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{lessons.length === 0 ? 'No lessons yet' : 'No lesson matches'}</EmptyTitle>
              {lessons.length === 0 && (
                <EmptyDescription>
                  Correct a proposal, tell Director a rule in its chat, or add one here. It applies from the next check.
                </EmptyDescription>
              )}
            </EmptyHeader>
          </Empty>
        )
      )}
      <p className="text-muted-foreground text-xs">Lessons stay on this computer.</p>
    </div>
  )
}

function LessonRow({ lesson, onEdit }: { readonly lesson: DirectorLesson; readonly onEdit: () => void }) {
  const { save, remove } = useLessonActions()
  return (
    <div className="flex min-w-0 items-center gap-3 text-sm">
      <Switch
        size="sm"
        checked={!lesson.paused}
        aria-label={`Use lesson: ${lesson.text}`}
        onCheckedChange={checked =>
          void save({ id: lesson.id, text: lesson.text, scope: lesson.scope, paused: !checked })
        }
      />
      <p className={cn('min-w-0 flex-1 break-words', lesson.paused && 'text-muted-foreground')}>{lesson.text}</p>
      <LessonScope scope={lesson.scope} />
      <div className="flex shrink-0 items-center">
        <TextTooltip
          label="Edit"
          trigger={
            <Button size="icon-xs" variant="ghost" aria-label={`Edit lesson: ${lesson.text}`} onClick={onEdit}>
              <Pencil />
            </Button>
          }
        />
        <TextTooltip
          label="Delete"
          trigger={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={`Delete lesson: ${lesson.text}`}
              onClick={() => void remove(lesson.id)}
            >
              <Trash2 />
            </Button>
          }
        />
      </div>
    </div>
  )
}

function LessonForm({ lesson, onClose }: { readonly lesson?: DirectorLesson; readonly onClose: () => void }) {
  const { save, saving } = useLessonActions()
  const [text, setText] = useState(lesson?.text ?? '')
  const [scope, setScope] = useState<DirectorLessonScope>(lesson?.scope ?? { _tag: 'everywhere' })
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
