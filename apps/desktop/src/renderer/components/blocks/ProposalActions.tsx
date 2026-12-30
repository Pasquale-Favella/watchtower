import type { DirectorProposal } from '@watchtower/shared/schemas/director'
import { Check, Pencil, RotateCw, SkipForward } from 'lucide-react'

import { Button } from '@/renderer/components/ui/button'

/** Without a message from Director the user writes the reply, unless the failed turn can start again. */
export function ProposalActions({
  proposal,
  disabled,
  onApprove,
  onReply,
  onSkip,
}: {
  readonly proposal: Pick<DirectorProposal, 'outcome' | 'message'>
  readonly disabled: boolean
  readonly onApprove: () => void
  readonly onReply: () => void
  readonly onSkip: () => void
}) {
  const retry = proposal.outcome === 'retry'
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {proposal.message === null && !retry ? (
        <Button size="sm" disabled={disabled} onClick={onReply}>
          <Pencil />
          Reply
        </Button>
      ) : (
        <>
          <Button size="sm" disabled={disabled} onClick={onApprove}>
            {retry ? <RotateCw /> : <Check />}
            {retry ? 'Start again' : 'Approve and send'}
          </Button>
          <Button size="sm" variant="outline" disabled={disabled} onClick={onReply}>
            <Pencil />
            {retry ? 'Reply instead' : 'Correct'}
          </Button>
        </>
      )}
      <Button size="sm" variant="ghost" className="text-muted-foreground" disabled={disabled} onClick={onSkip}>
        <SkipForward />
        Skip
      </Button>
    </div>
  )
}
