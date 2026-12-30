import {
  DIRECTOR_LESSON_MAX_CHARS,
  DIRECTOR_MESSAGE_MAX_CHARS,
  type DirectorLessonDraft,
  type DirectorLessonScope,
  type DirectorProposalView,
} from '@watchtower/shared/schemas/director'
import { ArrowUp, ArrowUpRight, Check, Pencil, SkipForward } from 'lucide-react'
import { type ReactNode, useState } from 'react'

import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { Textarea } from '@/renderer/components/ui/textarea'
import { compactElapsedTime } from '@/renderer/features/workspace/public'
import { useTick } from '@/renderer/platform/hooks/use-tick'

import { useOpenProposalChat, useProposalActions } from './director-hooks.js'
import { ProjectLabel } from './LessonScope.js'

type Remember = 'no' | DirectorLessonScope['_tag']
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

function closedLabel(proposal: DirectorProposalView): string {
  switch (proposal.status) {
    case 'sent':
      return proposal.sentMessage === proposal.message ? 'Sent' : 'Sent with your changes'
    case 'dismissed':
      return 'Skipped'
    case 'expired':
      return 'The chat moved on'
    case 'noted':
      return proposal.outcome === 'finished' ? 'Finished' : 'Nothing to do'
    case 'waiting':
      return 'Waiting for you'
  }
}

function Label({ children }: { readonly children: ReactNode }) {
  return <p className="text-muted-foreground mb-1.5 text-xs font-medium">{children}</p>
}

export function ProposalCard({ proposal }: { readonly proposal: DirectorProposalView }) {
  const openChat = useOpenProposalChat()
  const now = useTick(60_000)
  const waiting = proposal.status === 'waiting'
  const message = proposal.sentMessage ?? proposal.message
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
        <span className="text-muted-foreground ml-auto shrink-0 text-xs">{waiting ? age : closedLabel(proposal)}</span>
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
      <p className="text-muted-foreground text-xs">{proposal.reason}</p>
      {waiting && <ProposalAnswer proposal={proposal} />}
    </article>
  )
}

function ProposalAnswer({ proposal }: { readonly proposal: DirectorProposalView }) {
  const { approve, dismiss } = useProposalActions(proposal.id)
  const [editing, setEditing] = useState(false)
  const [settling, setSettling] = useState(false)
  // A settled proposal leaves this view, so only a failure gives the buttons back.
  const settle = (answer: Promise<boolean>) => {
    setSettling(true)
    void answer.then(ok => {
      if (!ok) setSettling(false)
    })
  }
  const { message } = proposal
  if (editing)
    return (
      <ProposalReply
        proposal={proposal}
        disabled={settling}
        onCancel={() => setEditing(false)}
        onSend={(reply, lesson) => settle(approve(reply, lesson))}
      />
    )
  return (
    <div className="flex items-center gap-2">
      {message === null ? (
        <Button size="sm" disabled={settling} onClick={() => setEditing(true)}>
          <Pencil />
          Reply
        </Button>
      ) : (
        <>
          <Button size="sm" disabled={settling} onClick={() => settle(approve(message))}>
            <Check />
            Approve and send
          </Button>
          <Button size="sm" variant="outline" disabled={settling} onClick={() => setEditing(true)}>
            <Pencil />
            Correct
          </Button>
        </>
      )}
      <Button
        size="sm"
        variant="ghost"
        className="text-muted-foreground"
        disabled={settling}
        onClick={() => settle(dismiss())}
      >
        <SkipForward />
        Skip
      </Button>
    </div>
  )
}

function ProposalReply({
  proposal,
  disabled,
  onSend,
  onCancel,
}: {
  readonly proposal: DirectorProposalView
  readonly disabled: boolean
  readonly onSend: (reply: string, lesson?: DirectorLessonDraft) => void
  readonly onCancel: () => void
}) {
  const [reply, setReply] = useState(proposal.message ?? '')
  const [remember, setRemember] = useState<Remember>('no')
  const [lesson, setLesson] = useState('')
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
          autoFocus
          value={reply}
          maxLength={DIRECTOR_MESSAGE_MAX_CHARS}
          onChange={event => setReply(event.target.value)}
        />
      </label>
      <div>
        <Label>Remember this for next time</Label>
        <SegTabs
          aria-label="Where the lesson applies"
          options={REMEMBER_OPTIONS}
          value={remember}
          onChange={value => setRemember(value as Remember)}
        />
        {scope && (
          <Input
            className="mt-2 h-8 text-sm"
            aria-label="Lesson"
            placeholder="For example: prefer the smallest fix, with a regression test."
            value={lesson}
            maxLength={DIRECTOR_LESSON_MAX_CHARS}
            onChange={event => setLesson(event.target.value)}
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
