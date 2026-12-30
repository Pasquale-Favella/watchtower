import type { DirectorLessonView } from '@watchtower/shared/schemas/director'
import type { DirectorLearning } from '@watchtower/shared/schemas/director-learning'
import { GraduationCap, Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Button } from '@/renderer/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/renderer/components/ui/empty'
import { Input } from '@/renderer/components/ui/input'
import { Switch } from '@/renderer/components/ui/switch'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { cn } from '@/renderer/platform/lib/utils'

import { useLearnFromChats, useLessonActions } from './director-hooks.js'
import { LessonForm } from './LessonForm.js'
import { LessonScope } from './LessonScope.js'
import { SuggestionsPanel } from './SuggestionsPanel.js'

type Filter = 'all' | 'everywhere' | 'narrow'
const FILTERS: ReadonlyArray<{ readonly value: Filter; readonly label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'everywhere', label: 'Everywhere' },
  { value: 'narrow', label: 'One project or chat' },
]

export function LessonsTab({
  lessons,
  learning,
}: {
  readonly lessons: readonly DirectorLessonView[]
  /** Null until it is read. */
  readonly learning: DirectorLearning | null
}) {
  const { learn, starting } = useLearnFromChats()
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [editing, setEditing] = useState<DirectorLessonView['id'] | 'new' | null>(null)
  const needle = search.trim().toLocaleLowerCase()
  const shown = lessons.filter(
    lesson =>
      (filter === 'all' || (filter === 'everywhere') === (lesson.scope._tag === 'everywhere')) &&
      lesson.text.toLocaleLowerCase().includes(needle),
  )
  return (
    <div className="flex flex-col gap-4">
      {learning && <SuggestionsPanel learning={learning} lessons={lessons} onRetry={() => void learn()} />}
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          aria-label="Search lessons"
          placeholder="Search lessons"
          className="h-8 min-w-32 flex-1 text-xs"
          value={search}
          onChange={event => setSearch(event.target.value)}
        />
        <SegTabs
          aria-label="Show lessons"
          options={FILTERS}
          value={filter}
          onChange={value => setFilter(value as Filter)}
        />
        <Button
          size="sm"
          variant="outline"
          disabled={starting || learning?.reading?.status === 'reading'}
          onClick={() => void learn()}
        >
          <GraduationCap />
          Learn from my chats
        </Button>
        <Button size="sm" disabled={editing === 'new'} onClick={() => setEditing('new')}>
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
                  Correct a proposal, tell Director a rule in its chat, or let it look for your habits in what you
                  wrote. Lessons apply from the next check.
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

function LessonRow({ lesson, onEdit }: { readonly lesson: DirectorLessonView; readonly onEdit: () => void }) {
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
      {lesson.uses > 0 && (
        <span className="text-muted-foreground shrink-0 text-xs tabular-nums">Used {lesson.uses}×</span>
      )}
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
