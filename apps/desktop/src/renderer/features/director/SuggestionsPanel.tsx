import {
  DIRECTOR_LESSON_MAX_CHARS,
  type DirectorLesson,
  type DirectorLessonScope,
  lessonScopeCovers,
} from '@watchtower/shared/schemas/director'
import type { DirectorLearning, DirectorSuggestion } from '@watchtower/shared/schemas/director-learning'
import { Check, Pencil } from 'lucide-react'
import { useState } from 'react'

import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { useProjectName } from '@/renderer/features/workspace/public'
import { useTick } from '@/renderer/platform/hooks/use-tick'
import { compactElapsedTime } from '@/renderer/platform/lib/elapsed-time'

import {
  useOpenProposalChat,
  useRejectSuggestions,
  useSuggestionActions,
  useSuggestionDraft,
} from './director-hooks.js'
import { DirectorMascot } from './DirectorMascot.js'
import { LessonScope } from './LessonScope.js'
import { leftOutText, readText, suggestionsTitle } from './suggestion-view.js'

type Reading = NonNullable<DirectorLearning['reading']>

/** An answer removes the focused button, so the focus moves to the next suggestion or to the panel. */
function focusNextSuggestion(button: HTMLElement) {
  const item = button.closest('li')
  const next = item?.nextElementSibling ?? item?.previousElementSibling ?? button.closest('[data-suggestions]')
  if (next instanceof HTMLElement) next.focus()
}

export function SuggestionsPanel({
  learning: { reading, suggestions },
  lessons,
  onRetry,
}: {
  readonly learning: DirectorLearning
  readonly lessons: ReadonlyArray<DirectorLesson>
  readonly onRetry: () => void
}) {
  if (!reading) return null
  const asking = reading.status !== 'reading' && suggestions.length > 0
  return (
    <div data-suggestions tabIndex={-1} className="outline-none">
      <div role="status" className={asking ? 'sr-only' : undefined}>
        {asking ? suggestionsTitle(suggestions.length) : <ReadingStatus reading={reading} onRetry={onRetry} />}
      </div>
      {asking && <Suggestions reading={reading} suggestions={suggestions} lessons={lessons} />}
    </div>
  )
}

function ReadingStatus({ reading, onRetry }: { readonly reading: Reading; readonly onRetry: () => void }) {
  const now = useTick(60_000)
  if (reading.status === 'reading')
    return (
      <p className="bg-card flex items-center gap-2.5 rounded-lg border px-4 py-3 text-sm">
        <DirectorMascot mood="working" className="size-5 shrink-0" />
        Looking for habits in what you wrote in {readText(reading)}…
      </p>
    )
  if (reading.status === 'failed')
    return (
      <div className="bg-card flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm">
        <p className="min-w-0 flex-1">Director stopped before it had finished reading your chats.</p>
        <Button size="sm" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      </div>
    )
  const age = compactElapsedTime(reading.startedAt, now)
  return (
    <p className="text-muted-foreground text-xs">
      Nothing to approve. Director read {readText(reading)}
      <span aria-live="off">, {age === 'now' ? 'just now' : `${age} ago`}</span>. {leftOutText(reading.leftOut)}
    </p>
  )
}

function Suggestions({
  reading,
  suggestions,
  lessons,
}: {
  readonly reading: Reading
  readonly suggestions: DirectorLearning['suggestions']
  readonly lessons: ReadonlyArray<DirectorLesson>
}) {
  const { reject, rejecting } = useRejectSuggestions()
  return (
    <section aria-labelledby="director-suggestions" className="bg-card rounded-lg border">
      <header className="flex items-center gap-3 border-b px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 id="director-suggestions" className="text-sm font-semibold">
            {suggestionsTitle(suggestions.length)}
          </h2>
          <p className="text-muted-foreground text-xs">
            Read {readText(reading)}. {leftOutText(reading.leftOut)}
          </p>
        </div>
        {suggestions.length > 1 && (
          <Button
            size="sm"
            variant="ghost"
            className="text-muted-foreground"
            disabled={rejecting}
            onClick={event => {
              focusNextSuggestion(event.currentTarget)
              void reject(suggestions.map(suggestion => suggestion.id))
            }}
          >
            Reject all
          </Button>
        )}
      </header>
      <ul className="divide-y">
        {suggestions.map(suggestion => (
          <li
            key={suggestion.id}
            tabIndex={-1}
            aria-label={suggestion.text}
            className="focus-visible:ring-ring px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-inset"
          >
            <Suggestion suggestion={suggestion} similar={lessons.find(lesson => lesson.id === suggestion.similarTo)} />
          </li>
        ))}
      </ul>
    </section>
  )
}

function Suggestion({
  suggestion,
  similar,
}: {
  readonly suggestion: DirectorSuggestion
  readonly similar: DirectorLesson | undefined
}) {
  const { approve, reject, settling } = useSuggestionActions(suggestion.id)
  const [edited, setEdited] = useSuggestionDraft(suggestion.id)
  // A draft kept from before must not take the focus when the tab opens again.
  const [editPressed, setEditPressed] = useState(false)
  const { text, scope } = edited ?? suggestion
  const lesson = { text: text.trim(), scope }
  const ready = !settling && lesson.text !== ''
  const replaces = similar && lessonScopeCovers(scope, similar.scope) ? similar.id : undefined
  const accept = (from: HTMLElement, replaced?: DirectorLesson['id']) => {
    focusNextSuggestion(from)
    void approve(lesson, replaced)
  }
  const stopEditing = (from: HTMLElement) => {
    from.closest('li')?.focus()
    setEdited(null)
  }
  const answers = (
    <>
      <Button size="sm" disabled={!ready} onClick={event => accept(event.currentTarget, replaces)}>
        <Check />
        {replaces ? 'Replace it' : similar ? 'Keep both' : 'Approve'}
      </Button>
      {replaces && (
        <Button size="sm" variant="outline" disabled={!ready} onClick={event => accept(event.currentTarget)}>
          Keep both
        </Button>
      )}
      {!edited && (
        <TextTooltip
          label="Edit"
          trigger={
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Edit suggestion: ${suggestion.text}`}
              disabled={settling}
              onClick={() => {
                setEditPressed(true)
                setEdited({ text, scope })
              }}
            >
              <Pencil />
            </Button>
          }
        />
      )}
      <Button
        size="sm"
        variant="ghost"
        className="text-muted-foreground"
        disabled={settling}
        onClick={event => {
          if (edited) return stopEditing(event.currentTarget)
          focusNextSuggestion(event.currentTarget)
          void reject()
        }}
      >
        {edited ? 'Cancel' : 'Reject'}
      </Button>
    </>
  )
  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="flex min-w-64 flex-1 flex-col gap-1.5">
          {edited ? (
            <Input
              autoFocus={editPressed}
              aria-label="Lesson"
              className="h-8 text-sm"
              value={edited.text}
              maxLength={DIRECTOR_LESSON_MAX_CHARS}
              onChange={event => setEdited({ ...edited, text: event.target.value })}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Enter' && ready && !similar) accept(event.currentTarget)
                else if (event.key === 'Escape') stopEditing(event.currentTarget)
              }}
            />
          ) : (
            <p className="font-medium break-words">{text}</p>
          )}
          <Evidence suggestion={suggestion} />
          {edited ? (
            <ScopeChoice
              suggestion={suggestion}
              scope={scope}
              onChange={next => setEdited({ ...edited, scope: next })}
            />
          ) : (
            <LessonScope scope={scope} />
          )}
        </div>
        {!similar && <div className="flex items-center gap-1">{answers}</div>}
      </div>
      {similar && (
        <div className="bg-warning/10 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg px-3 py-2">
          <div className="flex min-w-48 flex-1 flex-col gap-1">
            <p className="break-words">
              <span className="text-warning font-medium">Close to a lesson you have:</span> “{similar.text}”
              {similar.paused && <span className="text-muted-foreground"> (paused)</span>}
            </p>
            <LessonScope scope={similar.scope} />
          </div>
          <div className="flex items-center gap-1">{answers}</div>
        </div>
      )}
    </div>
  )
}

function Evidence({ suggestion: { chats, quote, scope } }: { readonly suggestion: DirectorSuggestion }) {
  const openChat = useOpenProposalChat()
  const project = useProjectName(quote.projectId)
  return (
    <p className="text-muted-foreground text-xs leading-relaxed break-words">
      You said this in {chats} chats. <q>{quote.text}</q> in{' '}
      <button
        type="button"
        className="text-foreground focus-visible:ring-ring inline-block max-w-72 truncate rounded-sm align-bottom underline underline-offset-2 outline-none focus-visible:ring-2"
        onClick={() => openChat(quote)}
      >
        {quote.chatTitle || 'a chat'}
      </button>
      {scope._tag === 'everywhere' && project && `, ${project}`}
    </p>
  )
}

function ScopeChoice({
  suggestion,
  scope,
  onChange,
}: {
  readonly suggestion: DirectorSuggestion
  readonly scope: DirectorLessonScope
  readonly onChange: (scope: DirectorLessonScope) => void
}) {
  const projectId = suggestion.scope._tag === 'project' ? suggestion.scope.projectId : suggestion.quote.projectId
  const project = useProjectName(projectId)
  return (
    <SegTabs
      aria-label="Where the lesson applies"
      options={[
        { value: 'everywhere', label: 'Everywhere' },
        { value: 'project', label: project || 'This project' },
      ]}
      value={scope._tag}
      onChange={value => onChange(value === 'everywhere' ? { _tag: 'everywhere' } : { _tag: 'project', projectId })}
    />
  )
}
