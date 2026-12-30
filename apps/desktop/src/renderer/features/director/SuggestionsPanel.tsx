import {
  DIRECTOR_LESSON_MAX_CHARS,
  type DirectorLesson,
  type DirectorLessonScope,
} from '@watchtower/shared/schemas/director'
import type { DirectorLearning, DirectorSuggestion } from '@watchtower/shared/schemas/director-learning'
import { Check, Pencil } from 'lucide-react'
import { useState } from 'react'

import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { compactElapsedTime, useProjectName } from '@/renderer/features/workspace/public'
import { useTick } from '@/renderer/platform/hooks/use-tick'

import { useOpenProposalChat, useRejectSuggestions, useSuggestionActions } from './director-hooks.js'
import { DirectorMascot } from './DirectorMascot.js'
import { LessonScope } from './LessonScope.js'
import { leftOutText, readText, suggestionsTitle } from './suggestion-view.js'

export function SuggestionsPanel({
  learning: { reading, suggestions },
  lessons,
  onRetry,
}: {
  readonly learning: DirectorLearning
  readonly lessons: ReadonlyArray<DirectorLesson>
  readonly onRetry: () => void
}) {
  const now = useTick(60_000)
  const { reject, rejecting } = useRejectSuggestions()
  if (!reading) return null
  const leftOut = leftOutText(reading.leftOut)
  if (reading.status === 'reading')
    return (
      <p role="status" className="bg-card flex items-center gap-2.5 rounded-lg border px-4 py-3 text-sm">
        <DirectorMascot mood="working" className="size-5 shrink-0" />
        Looking for habits in what you wrote in {readText(reading)}…
      </p>
    )
  if (reading.status === 'failed' && suggestions.length === 0)
    return (
      <div role="status" className="bg-card flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm">
        <p className="min-w-0 flex-1">Director stopped before it had finished reading your chats.</p>
        <Button size="sm" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      </div>
    )
  if (suggestions.length === 0) {
    const age = compactElapsedTime(reading.startedAt, now)
    return (
      <p role="status" className="text-muted-foreground text-xs">
        Nothing to approve. Director read {readText(reading)}, {age === 'now' ? 'just now' : `${age} ago`}. {leftOut}
      </p>
    )
  }
  return (
    <section aria-labelledby="director-suggestions" className="bg-card rounded-lg border">
      <header className="flex items-center gap-3 border-b px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 id="director-suggestions" className="text-sm font-semibold">
            {suggestionsTitle(suggestions.length)}
          </h2>
          <p className="text-muted-foreground text-xs">
            Read {readText(reading)}. {leftOut}
          </p>
        </div>
        {suggestions.length > 1 && (
          <Button
            size="sm"
            variant="ghost"
            className="text-muted-foreground"
            disabled={rejecting}
            onClick={() => void reject(suggestions.map(suggestion => suggestion.id))}
          >
            Reject all
          </Button>
        )}
      </header>
      <ul className="divide-y">
        {suggestions.map(suggestion => (
          <li key={suggestion.id} aria-label={suggestion.text} className="px-4 py-3">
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
  const [edited, setEdited] = useState<{ readonly text: string; readonly scope: DirectorLessonScope } | null>(null)
  const { text, scope } = edited ?? suggestion
  const lesson = { text: text.trim(), scope }
  const ready = !settling && lesson.text !== ''
  const answers = (
    <>
      <Button size="sm" disabled={!ready} onClick={() => void approve(lesson, similar?.id)}>
        <Check />
        {similar ? 'Replace it' : 'Approve'}
      </Button>
      {similar && (
        <Button size="sm" variant="outline" disabled={!ready} onClick={() => void approve(lesson)}>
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
              onClick={() => setEdited({ text, scope })}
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
        onClick={() => (edited ? setEdited(null) : void reject())}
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
              autoFocus
              aria-label="Lesson"
              className="h-8 text-sm"
              value={edited.text}
              maxLength={DIRECTOR_LESSON_MAX_CHARS}
              onChange={event => setEdited({ ...edited, text: event.target.value })}
              onKeyDown={event => {
                if (event.key === 'Enter' && ready && !similar) void approve(lesson)
                else if (event.key === 'Escape') setEdited(null)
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
          <p className="min-w-48 flex-1 break-words">
            <span className="text-warning font-medium">Close to a lesson you have:</span> “{similar.text}”
            {similar.paused && <span className="text-muted-foreground"> (paused)</span>}
          </p>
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
