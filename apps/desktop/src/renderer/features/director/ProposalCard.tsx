import {
  DIRECTOR_LESSON_MAX_CHARS,
  DIRECTOR_MESSAGE_MAX_CHARS,
  type DirectorLessonDraft,
  type DirectorLessonScope,
  type DirectorProposalView,
} from '@watchtower/shared/schemas/director'
import { ArrowUp, ArrowUpRight, Check, Pencil, RotateCw, SkipForward } from 'lucide-react'
import type { ReactNode } from 'react'

import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { Textarea } from '@/renderer/components/ui/textarea'
import { ProjectLabel } from '@/renderer/features/workspace/public-ui'
import { useTick } from '@/renderer/platform/hooks/use-tick'
import { compactElapsedTime } from '@/renderer/platform/lib/elapsed-time'

import { type ProposalReplyDraft, useOpenProposalChat, useProposalActions, useProposalReply } from './director-hooks.js'
import { proposalLabel, shownMessage } from './proposal-view.js'

type Remember = ProposalReplyDraft['remember']
const REMEMBER_OPTIONS: ReadonlyArray<{ readonly value: Remember; readonly label: string }> = [
  { value: 'no', label: 'Do not remember' },
  { value: 'chat', label: 'This chat' },
  { value: 'project', label: 'This project' },
  { value: 'everywhere', label: 'All projects' },
]

function lessonScope(remember: Remember, proposal: DirectorProposalView): DirectorLessonScope | null {
  switch (remember) {
    case 'no':
      return null
    case 'chat':
      return { _tag: 'chat', taskId: proposal.taskId }
    case 'project':
      return { _tag: 'project', projectId: proposal.projectId }
    case 'everywhere':
      return { _tag: 'everywhere' }
  }
}

function Label({ children }: { readonly children: ReactNode }) {
  return <span className="text-muted-foreground mb-1.5 block text-xs font-medium">{children}</span>
}

export function ProposalCard({ proposal }: { readonly proposal: DirectorProposalView }) {
  const openChat = useOpenProposalChat()
  const now = useTick(60_000)
  const waiting = proposal.status === 'waiting'
  const message = shownMessage(proposal)
  const age = compactElapsedTime(proposal.createdAt, now)
  return (
    <article
      data-slot="proposal-card"
      aria-label={`Proposal for ${proposal.chatTitle}`}
      className="bg-card flex flex-col gap-3 rounded-lg border p-4 text-sm"
    >
      <header className="flex min-w-0 items-center gap-2.5">
        <h3 className="min-w-0 truncate font-semibold">{proposal.chatTitle}</h3>
        <ProjectLabel projectId={proposal.projectId} />
        <span className="text-muted-foreground ml-auto shrink-0 text-xs">
          {waiting ? age : proposalLabel(proposal).text}
        </span>
        <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => openChat(proposal)}>
          Open chat
          <ArrowUpRight />
        </Button>
      </header>
      {waiting && proposal.excerpt && (
        <blockquote className="text-muted-foreground max-h-32 overflow-y-auto border-l-2 pl-3 text-xs leading-relaxed break-words whitespace-pre-wrap">
          {proposal.excerpt}
        </blockquote>
      )}
      {message !== null && (
        <div>
          {waiting && <Label>Director wants to reply</Label>}
          <p className="bg-primary/8 rounded-lg px-3.5 py-2.5 leading-relaxed break-words whitespace-pre-wrap">
            {message}
          </p>
        </div>
      )}
      {waiting && proposal.outcome === 'retry' && <Label>Director wants to start the failed turn again</Label>}
      <p className="text-muted-foreground text-xs">{proposal.reason}</p>
      {waiting && <ProposalAnswer proposal={proposal} />}
    </article>
  )
}

function ProposalAnswer({ proposal }: { readonly proposal: DirectorProposalView }) {
  const { approve, dismiss, settling } = useProposalActions(proposal.id)
  const [draft, setDraft] = useProposalReply(proposal.id)
  const { message } = proposal
  const retry = proposal.outcome === 'retry'
  const write = () => setDraft({ reply: message ?? '', remember: 'no', lesson: '' })
  if (draft)
    return (
      <ProposalReply
        proposal={proposal}
        draft={draft}
        onChange={change => setDraft({ ...draft, ...change })}
        disabled={settling}
        onCancel={() => setDraft(null)}
        onSend={(reply, lesson) => void approve(reply, lesson)}
      />
    )
  return (
    <div className="flex items-center gap-2">
      {message === null && !retry ? (
        <Button size="sm" disabled={settling} onClick={write}>
          <Pencil />
          Reply
        </Button>
      ) : (
        <>
          <Button size="sm" disabled={settling} onClick={() => void approve(message)}>
            {retry ? <RotateCw /> : <Check />}
            {retry ? 'Start again' : 'Approve and send'}
          </Button>
          <Button size="sm" variant="outline" disabled={settling} onClick={write}>
            <Pencil />
            {retry ? 'Reply instead' : 'Correct'}
          </Button>
        </>
      )}
      <Button
        size="sm"
        variant="ghost"
        className="text-muted-foreground"
        disabled={settling}
        onClick={() => void dismiss()}
      >
        <SkipForward />
        Skip
      </Button>
    </div>
  )
}

function ProposalReply({
  proposal,
  draft: { reply, remember, lesson },
  onChange,
  disabled,
  onSend,
  onCancel,
}: {
  readonly proposal: DirectorProposalView
  readonly draft: ProposalReplyDraft
  readonly onChange: (change: Partial<ProposalReplyDraft>) => void
  readonly disabled: boolean
  readonly onSend: (reply: string, lesson?: DirectorLessonDraft) => void
  readonly onCancel: () => void
}) {
  const scope = lessonScope(remember, proposal)
  const ready = reply.trim() !== '' && (scope === null || lesson.trim() !== '')
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={event => {
        event.preventDefault()
        if (ready) onSend(reply.trim(), scope ? { text: lesson.trim(), scope } : undefined)
      }}
    >
      <label>
        <Label>Your reply</Label>
        <Textarea
          // A draft that comes back with the filter must not take the focus from it.
          autoFocus={reply === (proposal.message ?? '') && remember === 'no'}
          value={reply}
          maxLength={DIRECTOR_MESSAGE_MAX_CHARS}
          onChange={event => onChange({ reply: event.target.value })}
        />
      </label>
      <div>
        <Label>Remember this for next time</Label>
        <SegTabs
          aria-label="Where the lesson applies"
          options={REMEMBER_OPTIONS}
          value={remember}
          onChange={value => onChange({ remember: value as Remember })}
        />
        {scope && (
          <Input
            className="mt-2 h-8 text-sm"
            aria-label="Lesson"
            placeholder="For example: prefer the smallest fix, with a regression test."
            value={lesson}
            maxLength={DIRECTOR_LESSON_MAX_CHARS}
            onChange={event => onChange({ lesson: event.target.value })}
          />
        )}
      </div>
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={disabled || !ready}>
          <ArrowUp />
          {scope ? 'Send and save lesson' : 'Send'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="text-muted-foreground"
          disabled={disabled}
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </form>
  )
}
