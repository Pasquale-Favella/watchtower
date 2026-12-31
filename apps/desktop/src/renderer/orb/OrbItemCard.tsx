import { requestDescription } from '@watchtower/shared/lib/request-text'
import { DIRECTOR_MESSAGE_MAX_CHARS } from '@watchtower/shared/schemas/director'
import type { AgentRequest } from '@watchtower/shared/schemas/execution'
import type { OrbChat } from '@watchtower/shared/schemas/orb-chats'
import { ArrowUp, ArrowUpRight, Pencil } from 'lucide-react'
import type { ReactNode } from 'react'

import { ProposalActions } from '@/renderer/components/blocks/ProposalActions'
import { WatchtowerMascot } from '@/renderer/components/mascot/WatchtowerMascot'
import { Button } from '@/renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'
import { Textarea } from '@/renderer/components/ui/textarea'
import type { OrbAnswer } from '@/renderer/orb/answers'
import { itemKey, itemKind, itemLabel, ORB_LOOKS, type OrbItem } from '@/renderer/orb/chats-view'
import { useOrbAnswer } from '@/renderer/orb/now-store'
import { ChatProject, IconAction } from '@/renderer/orb/panel-parts'
import { ORB_TONE_TEXT } from '@/renderer/orb/tones'
import { approvalActions, approvalScopeLabel, questionDecision } from '@/renderer/platform/lib/agent-request-answers'
import { compactElapsedTime } from '@/renderer/platform/lib/elapsed-time'
import { cn } from '@/renderer/platform/lib/utils'

/** The words of an agent, which can be longer than the panel is wide. */
const WRAPPED = 'h-auto min-h-8 py-1 text-left whitespace-normal shrink'

type Answering = ReturnType<typeof useOrbAnswer>
type Proposal = Extract<OrbItem, { _tag: 'Proposal' }>

export function OrbItemCard({
  item,
  armed,
  now,
  onOpenChat,
}: {
  readonly item: OrbItem
  /** False for a moment after the item appears. */
  readonly armed: boolean
  readonly now: number
  readonly onOpenChat: (chat: OrbChat) => void
}) {
  const answering = useOrbAnswer(itemKey(item))
  const look = ORB_LOOKS[itemKind(item)]
  const openChat = () => onOpenChat(item)
  return (
    <article aria-label={item.title} className="flex flex-col gap-2.5" inert={!armed}>
      <header className="flex min-w-0 items-center gap-2">
        <span
          className={cn('grid size-7 shrink-0 place-items-center rounded-lg bg-current/10', ORB_TONE_TEXT[look.tone])}
        >
          <WatchtowerMascot character={look.character} mood={look.mood} motion="still" size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <p className={cn('truncate text-[11px] font-medium', ORB_TONE_TEXT[look.tone])}>{itemLabel(item)}</p>
          <h3 className="truncate text-[13px] leading-tight font-semibold" title={item.title}>
            {item.title}
          </h3>
        </div>
        <span className="text-muted-foreground flex shrink-0 items-center gap-1 text-[11px]">
          <ChatProject chat={item} />
          {compactElapsedTime(item.since, now)}
        </span>
        <IconAction label="Open chat" onClick={openChat}>
          <ArrowUpRight />
        </IconAction>
      </header>
      <ItemBody item={item} answering={answering} onOpenChat={openChat} />
      {answering.failed && (
        <p role="alert" className="text-destructive text-[11px]">
          {item._tag === 'Request'
            ? 'Your answer may not have arrived. Open the chat to check.'
            : 'It was not sent. Try again or open the chat.'}
        </p>
      )}
    </article>
  )
}

function ItemBody({
  item,
  answering,
  onOpenChat,
}: {
  readonly item: OrbItem
  readonly answering: Answering
  readonly onOpenChat: () => void
}) {
  switch (item._tag) {
    case 'Proposal':
      return <ProposalBody proposal={item} answering={answering} />
    case 'Request':
      // The answer may have arrived, so the panel never sends a second one.
      if (answering.failed)
        return (
          <>
            {answering.draft && (
              <p className="bg-muted max-h-32 overflow-y-auto rounded-lg px-3 py-2 text-[13px] leading-snug break-words whitespace-pre-wrap select-text">
                {answering.draft}
              </p>
            )}
            <OpenChat onClick={onOpenChat}>Open chat</OpenChat>
          </>
        )
      if (item.request?.kind === 'approval' && canChoose(item.request))
        return <ApprovalBody request={item.request} answering={answering} />
      if (item.request?.kind === 'question') return <QuestionBody request={item.request} answering={answering} />
      return (
        <>
          <Excerpt>{item.text}</Excerpt>
          <OpenChat onClick={onOpenChat}>Answer in the chat</OpenChat>
        </>
      )
    case 'Alert':
    case 'Failed':
      return <OpenChat onClick={onOpenChat}>Open chat</OpenChat>
  }
}

function canChoose(request: AgentRequest): boolean {
  const { approve, decline, more, unavailable } = approvalActions(request)
  return unavailable.length === 0 && (approve ?? decline ?? more[0]) != null
}

function OpenChat({ onClick, children }: { readonly onClick: () => void; readonly children: ReactNode }) {
  return (
    <Button size="sm" variant="outline" className="self-start" onClick={onClick}>
      {children}
      <ArrowUpRight />
    </Button>
  )
}

/** Opens at its end, where an agent asks. */
function Excerpt({ children }: { readonly children: string | undefined }) {
  if (!children?.trim()) return null
  return (
    <blockquote className="text-muted-foreground flex max-h-24 flex-col-reverse overflow-y-auto border-l-2 pl-2.5 text-xs leading-relaxed break-words">
      <p className="whitespace-pre-wrap">{children}</p>
    </blockquote>
  )
}

function ApprovalBody({ request, answering }: { readonly request: AgentRequest; readonly answering: Answering }) {
  const { approve, decline, more } = approvalActions(request)
  const { sending, send } = answering
  const { command, url, cwd, paths = [] } = request.tool ?? {}
  const respond = (decision: Extract<OrbAnswer, { _tag: 'Respond' }>['decision']) =>
    send({ _tag: 'Respond', request, decision })
  const words = [request.prompt, requestDescription(request)].filter(text => text && text !== command)
  const targets = [...new Set([url, ...paths, cwd && `in ${cwd}`])].filter(Boolean)
  const primaryScope = approve?.option.scope === 'once' ? null : approve?.option.scope
  return (
    <>
      {words.map(text => (
        <p key={text} className="text-xs leading-relaxed break-words whitespace-pre-wrap">
          {text}
        </p>
      ))}
      {command && (
        <pre className="bg-muted rounded-md px-2.5 py-2 font-mono text-[11.5px] leading-relaxed break-all whitespace-pre-wrap">
          {command}
        </pre>
      )}
      {targets.map(target => (
        <p key={target} className="text-muted-foreground font-mono text-[11px] break-all">
          {target}
        </p>
      ))}
      {primaryScope && (
        <p className="text-muted-foreground text-[11px]">
          {approve?.option.label}: {approvalScopeLabel(primaryScope).toLowerCase()}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {approve && (
          <Button size="sm" className={WRAPPED} disabled={sending} onClick={() => respond(approve.decision)}>
            {approve.option.label}
          </Button>
        )}
        {decline && (
          <Button
            size="sm"
            variant="outline"
            className={WRAPPED}
            disabled={sending}
            onClick={() => respond(decline.decision)}
          >
            {decline.option.label}
          </Button>
        )}
        {more.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button size="sm" variant="ghost" className="text-muted-foreground" disabled={sending} />}
            >
              More options
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto">
              {more.map(({ option, decision }) => (
                <DropdownMenuItem key={option.id} onClick={() => respond(decision)}>
                  {option.label}
                  <span className="text-muted-foreground ml-auto pl-3 text-xs">{approvalScopeLabel(option.scope)}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </>
  )
}

function QuestionBody({ request, answering }: { readonly request: AgentRequest; readonly answering: Answering }) {
  const { sending, draft, write, send } = answering
  const [question] = request.questions
  if (!question) return null
  const answer = (value: string) => {
    const decision = questionDecision(request, { [question.id]: value })
    if (decision) send({ _tag: 'Respond', request, decision })
  }
  const preamble = request.prompt.trim()
  const described = question.options.some(option => option.description)
  const writable = question.options.length === 0 || question.allowCustomAnswer === true
  return (
    <>
      {preamble && preamble !== question.prompt.trim() && (
        <p className="text-[13px] leading-relaxed break-words whitespace-pre-wrap">{preamble}</p>
      )}
      <div>
        {question.header && <p className="text-muted-foreground mb-0.5 text-[11px]">{question.header}</p>}
        <p className="text-[13px] leading-relaxed break-words whitespace-pre-wrap">{question.prompt}</p>
      </div>
      {draft !== null ? (
        <ReplyForm text={draft} disabled={sending} onWrite={write} onSend={answer} />
      ) : (
        <div className={cn('flex gap-1.5', described ? 'flex-col items-stretch' : 'flex-wrap items-center')}>
          {question.options.map(option => (
            <Button
              key={option.id}
              size="sm"
              variant="outline"
              className={cn(WRAPPED, described && 'flex-col items-start gap-0')}
              disabled={sending}
              onClick={() => answer(option.id)}
            >
              <span>
                {option.label}
                {option.recommended && <span className="text-muted-foreground font-normal"> (recommended)</span>}
              </span>
              {option.description && (
                <span className="text-muted-foreground text-xs font-normal">{option.description}</span>
              )}
            </Button>
          ))}
          {writable && (
            <Button
              size="sm"
              variant={question.options.length === 0 ? 'default' : 'ghost'}
              className="self-start"
              disabled={sending}
              onClick={() => write('')}
            >
              <Pencil />
              Reply
            </Button>
          )}
        </div>
      )}
    </>
  )
}

function ProposalBody({ proposal, answering }: { readonly proposal: Proposal; readonly answering: Answering }) {
  const { sending, draft, write, send } = answering
  const { proposalId, message } = proposal
  const approve = (reply: string | null) => send({ _tag: 'Approve', proposalId, message: reply })
  return (
    <>
      <Excerpt>{proposal.excerpt}</Excerpt>
      {draft === null && message !== null && (
        <div>
          <p className="text-muted-foreground mb-1 text-[11px] font-medium">Director wants to reply</p>
          <p className="bg-primary/8 rounded-lg px-3 py-2 text-[13px] leading-snug break-words whitespace-pre-wrap">
            {message}
          </p>
        </div>
      )}
      <p className="text-muted-foreground text-xs break-words">{proposal.reason}</p>
      {draft === null ? (
        <ProposalActions
          proposal={proposal}
          disabled={sending}
          onApprove={() => approve(message)}
          onReply={() => write(message ?? '')}
          onSkip={() => send({ _tag: 'Skip', proposalId })}
        />
      ) : (
        <ReplyForm text={draft} disabled={sending} onWrite={write} onSend={approve} />
      )}
    </>
  )
}

function ReplyForm({
  text,
  disabled,
  onWrite,
  onSend,
}: {
  readonly text: string
  readonly disabled: boolean
  readonly onWrite: (text: string | null) => void
  readonly onSend: (text: string) => void
}) {
  const reply = text.trim()
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={event => {
        event.preventDefault()
        if (reply !== '' && !disabled) onSend(reply)
      }}
    >
      <Textarea
        autoFocus
        aria-label="Your reply"
        className="max-h-32 min-h-16 text-[13px]"
        value={text}
        disabled={disabled}
        maxLength={DIRECTOR_MESSAGE_MAX_CHARS}
        onChange={event => onWrite(event.target.value)}
        onKeyDown={event => {
          // While text is being composed, the keys belong to the input method.
          if (event.nativeEvent.isComposing) event.stopPropagation()
          else if (event.key === 'Escape' && reply === '') {
            event.stopPropagation()
            onWrite(null)
          } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey))
            event.currentTarget.form?.requestSubmit()
        }}
      />
      <div className="flex items-center gap-1.5">
        <Button type="submit" size="sm" disabled={disabled || reply === ''}>
          <ArrowUp />
          Send
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="text-muted-foreground"
          disabled={disabled}
          onClick={() => onWrite(null)}
        >
          Cancel
        </Button>
      </div>
    </form>
  )
}
