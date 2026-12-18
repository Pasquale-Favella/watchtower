import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import type {
  WorkspacePullRequestDetail,
  WorkspacePullRequestReviewRequest,
} from '@watchtower/shared/schemas/workspace-pull-requests'
import { MoreHorizontal } from 'lucide-react'
import { useState } from 'react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/renderer/components/ui/alert-dialog'
import { Button } from '@/renderer/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/renderer/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'
import { withOccurrenceKeys } from '@/renderer/platform/lib/occurrence-keys'

import {
  effectiveMergeMethod,
  MERGE_METHOD_OPTIONS,
  type MergeMethod,
  useSourceControlPreferences,
} from '../source-control-preferences.js'
import { capitalize, forgeWording } from './pull-request-presentation.js'
import { usePullRequestReviewDraft } from './use-pull-request-preferences.js'
import { usePullRequestCommands } from './use-pull-requests.js'

const FIELD = 'border-input bg-background w-full rounded-md border px-2 py-1.5 text-sm'
interface Props {
  readonly scope: CheckoutScope
  readonly detail: WorkspacePullRequestDetail
  readonly onChanged: () => void
}

export function PullRequestActions(props: Props): React.JSX.Element {
  const commands = usePullRequestCommands({ ...props.scope, number: props.detail.number })
  const [mergeOpen, setMergeOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const { capabilities, label, terminology } = forgeWording(props.detail.repositoryIdentity.kind)
  const can = (value: 'close' | 'reopen' | 'ready' | 'draft' | 'merge' | 'update-branch') =>
    capabilities.actions.has(value)
  const action = (value: 'close' | 'reopen' | 'ready' | 'draft' | 'update-branch') => {
    void commands
      .execute({
        tag: 'pull-requests:action',
        request: {
          ...props.scope,
          expectedRepository: props.detail.repositoryIdentity,
          number: props.detail.number,
          action: value,
        },
      })
      .then(changed => {
        if (changed) props.onChanged()
      })
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon-xs" aria-label={`${capitalize(terminology.singular)} actions`} />}
        >
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem onClick={() => setEditOpen(true)}>Edit title and description</DropdownMenuItem>
          <DropdownMenuItem onClick={() => commands.openExternal(props.detail.url)}>Open on {label}</DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              void navigator.clipboard.writeText(props.detail.url).catch(() => undefined)
            }}
          >
            Copy {terminology.singular} URL
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {props.detail.state === 'open' && can(props.detail.isDraft ? 'ready' : 'draft') && (
            <DropdownMenuItem
              disabled={commands.pending}
              onClick={() => action(props.detail.isDraft ? 'ready' : 'draft')}
            >
              {props.detail.isDraft ? 'Mark ready for review' : 'Convert to draft'}
            </DropdownMenuItem>
          )}
          {props.detail.state === 'open' && can('update-branch') && (
            <DropdownMenuItem disabled={commands.pending} onClick={() => action('update-branch')}>
              Update branch
            </DropdownMenuItem>
          )}
          {props.detail.state !== 'merged' && can(props.detail.state === 'open' ? 'close' : 'reopen') && (
            <DropdownMenuItem
              disabled={commands.pending}
              onClick={() => action(props.detail.state === 'open' ? 'close' : 'reopen')}
            >
              {props.detail.state === 'open' ? `Close ${terminology.singular}` : `Reopen ${terminology.singular}`}
            </DropdownMenuItem>
          )}
          {can('merge') && (
            <DropdownMenuItem
              disabled={commands.pending || props.detail.state !== 'open' || props.detail.isDraft}
              onClick={() => setMergeOpen(true)}
            >
              Merge {terminology.singular}…
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {editOpen && <EditPullRequest {...props} onClose={() => setEditOpen(false)} />}
      {mergeOpen && <MergePullRequest {...props} onClose={() => setMergeOpen(false)} />}
    </>
  )
}

/** Mounted only while open, so every open starts from the configured default merge method. */
function MergePullRequest(props: Props & { readonly onClose: () => void }): React.JSX.Element {
  const commands = usePullRequestCommands({ ...props.scope, number: props.detail.number })
  const preferences = useSourceControlPreferences()
  const [chosenMergeMethod, setMergeMethod] = useState<MergeMethod | null>(null)
  const { capabilities, terminology } = forgeWording(props.detail.repositoryIdentity.kind)
  const methods = MERGE_METHOD_OPTIONS.filter(option => capabilities.mergeMethods.has(option.value))
  const configured = capabilities.mergeMethods.has(preferences.mergeMethod)
    ? preferences.mergeMethod
    : (methods[0]?.value ?? 'merge')
  const mergeMethod = effectiveMergeMethod(chosenMergeMethod, configured)
  return (
    <AlertDialog
      open
      onOpenChange={open => {
        if (!open) props.onClose()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Merge #{props.detail.number}?</AlertDialogTitle>
          <AlertDialogDescription>
            {props.detail.title}. This merges commit {props.detail.headRevision.slice(0, 8)} into{' '}
            {props.detail.baseRefName}.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <select
          aria-label="Merge method"
          value={mergeMethod}
          onChange={event => setMergeMethod(event.target.value as typeof mergeMethod)}
          className={FIELD}
        >
          {methods.map(option => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={commands.pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={commands.pending}
            onClick={() => {
              void commands
                .execute({
                  tag: 'pull-requests:action',
                  request: {
                    ...props.scope,
                    expectedRepository: props.detail.repositoryIdentity,
                    number: props.detail.number,
                    action: 'merge',
                    mergeMethod,
                    headRevision: props.detail.headRevision,
                  },
                })
                .then(changed => {
                  if (changed) props.onChanged()
                })
            }}
          >
            Merge {terminology.singular}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function EditPullRequest(props: Props & { readonly onClose: () => void }): React.JSX.Element {
  const commands = usePullRequestCommands({ ...props.scope, number: props.detail.number })
  const [title, setTitle] = useState(props.detail.title)
  const [body, setBody] = useState(props.detail.body)
  const [addLabels, setAddLabels] = useState('')
  const [removeLabels, setRemoveLabels] = useState('')
  const [addReviewers, setAddReviewers] = useState('')
  const [removeReviewers, setRemoveReviewers] = useState('')
  const { capabilities, terminology } = forgeWording(props.detail.repositoryIdentity.kind)
  const entries = (value: string) =>
    value
      .split(',')
      .map(part => part.trim())
      .filter(Boolean)
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open && !commands.pending) props.onClose()
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit {terminology.singular}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={event => {
            event.preventDefault()
            void commands
              .execute({
                tag: 'pull-requests:update',
                request: {
                  ...props.scope,
                  expectedRepository: props.detail.repositoryIdentity,
                  number: props.detail.number,
                  title,
                  body,
                  ...(capabilities.labels
                    ? { addLabels: entries(addLabels), removeLabels: entries(removeLabels) }
                    : {}),
                  ...(capabilities.reviewers
                    ? { addReviewers: entries(addReviewers), removeReviewers: entries(removeReviewers) }
                    : {}),
                },
              })
              .then(changed => {
                if (changed) {
                  props.onChanged()
                  props.onClose()
                }
              })
          }}
        >
          <label className="block space-y-1 text-xs">
            Title
            <input
              value={title}
              maxLength={4096}
              required
              onChange={event => setTitle(event.target.value)}
              disabled={commands.pending}
              className={FIELD}
            />
          </label>
          <label className="block space-y-1 text-xs">
            Description
            <textarea
              value={body}
              maxLength={65_536}
              rows={6}
              onChange={event => setBody(event.target.value)}
              disabled={commands.pending}
              className={FIELD}
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            {[
              ...(capabilities.labels
                ? [
                    { label: 'Add labels', value: addLabels, change: setAddLabels },
                    { label: 'Remove labels', value: removeLabels, change: setRemoveLabels },
                  ]
                : []),
              ...(capabilities.reviewers
                ? [
                    { label: 'Request reviewers', value: addReviewers, change: setAddReviewers },
                    { label: 'Remove reviewers', value: removeReviewers, change: setRemoveReviewers },
                  ]
                : []),
            ].map(field => (
              <label key={field.label} className="block space-y-1 text-xs">
                {field.label}
                <input
                  value={field.value}
                  onChange={event => field.change(event.target.value)}
                  placeholder="Comma-separated names"
                  disabled={commands.pending}
                  className={FIELD}
                />
              </label>
            ))}
          </div>
          <Button type="submit" size="sm" disabled={commands.pending || !title.trim()}>
            Save changes
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export interface ReviewLine {
  readonly path: string
  readonly line: number
  readonly side: 'LEFT' | 'RIGHT'
}
export function PullRequestReviewDialog(
  props: Props & {
    readonly open: boolean
    readonly onOpenChange: (open: boolean) => void
    readonly line: ReviewLine | null
  },
): React.JSX.Element {
  const commands = usePullRequestCommands({ ...props.scope, number: props.detail.number })
  const draft = usePullRequestReviewDraft(
    `${props.scope.projectId}:${props.detail.number}:${props.detail.headRevision}`,
  )
  const { body, verdict, comments } = draft.value
  const setBody = (body: string) => draft.update(previous => ({ ...previous, body }))
  const setVerdict = (verdict: WorkspacePullRequestReviewRequest['verdict']) =>
    draft.update(previous => ({ ...previous, verdict }))
  const setComments = (
    change:
      | NonNullable<WorkspacePullRequestReviewRequest['comments']>
      | ((
          comments: NonNullable<WorkspacePullRequestReviewRequest['comments']>,
        ) => NonNullable<WorkspacePullRequestReviewRequest['comments']>),
  ) =>
    draft.update(previous => ({
      ...previous,
      comments: typeof change === 'function' ? change(previous.comments) : change,
    }))
  const [lineBody, setLineBody] = useState('')
  const { capabilities, terminology } = forgeWording(props.detail.repositoryIdentity.kind)
  const line = capabilities.inlineReviewComments ? props.line : null
  const submit = () => {
    const included = line && lineBody.trim() ? [...comments, { ...line, body: lineBody.trim() }] : comments
    if (verdict !== 'approve' && !body.trim() && included.length === 0) return
    void commands
      .execute({
        tag: 'pull-requests:review',
        request: {
          ...props.scope,
          expectedRepository: props.detail.repositoryIdentity,
          number: props.detail.number,
          headRevision: props.detail.headRevision,
          verdict,
          body,
          comments: included,
        },
      })
      .then(sent => {
        if (sent) {
          setBody('')
          setLineBody('')
          setComments([])
          props.onOpenChange(false)
          props.onChanged()
        }
      })
  }
  return (
    <Dialog
      open={props.open}
      onOpenChange={open => {
        if (!commands.pending) props.onOpenChange(open)
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            Review {terminology.singular} #{props.detail.number}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          {line && (
            <label className="block space-y-1 text-xs">
              {line.path}:{line.line} · {line.side === 'RIGHT' ? 'New' : 'Old'}
              <textarea
                aria-label="Inline review comment"
                rows={3}
                className={FIELD}
                value={lineBody}
                maxLength={65_536}
                onChange={event => setLineBody(event.target.value)}
                disabled={commands.pending}
              />
            </label>
          )}
          {line && (
            <Button
              size="xs"
              variant="outline"
              disabled={!lineBody.trim() || commands.pending || comments.length >= 99}
              onClick={() => {
                const selectedLine = line
                if (selectedLine && lineBody.trim()) {
                  setComments(previous => [...previous, { ...selectedLine, body: lineBody.trim() }])
                  setLineBody('')
                  props.onOpenChange(false)
                }
              }}
            >
              Add to pending review
            </Button>
          )}
          {comments.length > 0 && (
            <div className="space-y-1 text-xs">
              <p>{comments.length} pending review comments</p>
              {withOccurrenceKeys(
                comments,
                comment => `${comment.path}:${comment.line}:${comment.side}:${comment.body}`,
              ).map(({ key, item: comment, index }) => (
                <div key={key} className="flex items-center gap-2 rounded border px-2 py-1">
                  <span className="min-w-0 flex-1 truncate">
                    {comment.path}:{comment.line} · {comment.body}
                  </span>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={commands.pending}
                    onClick={() => setComments(previous => previous.filter((_, item) => item !== index))}
                  >
                    Remove
                  </Button>
                </div>
              ))}
            </div>
          )}
          <textarea
            aria-label="Review summary"
            placeholder="Review summary…"
            rows={4}
            className={FIELD}
            value={body}
            maxLength={65_536}
            onChange={event => setBody(event.target.value)}
            disabled={commands.pending}
          />
          <select
            aria-label="Review decision"
            value={verdict}
            onChange={event => setVerdict(event.target.value as typeof verdict)}
            className={FIELD}
            disabled={commands.pending}
          >
            <option value="comment">Comment</option>
            {capabilities.approve && <option value="approve">Approve</option>}
            {capabilities.requestChanges && <option value="request-changes">Request changes</option>}
          </select>
          <Button
            size="sm"
            disabled={
              commands.pending ||
              (verdict !== 'approve' && !body.trim() && !comments.length && !lineBody.trim()) ||
              (verdict === 'request-changes' && !body.trim())
            }
            onClick={submit}
          >
            Submit review
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function CreatePullRequestDialog(props: {
  readonly scope: CheckoutScope
  readonly repositoryIdentity: WorkspacePullRequestDetail['repositoryIdentity']
  readonly base: string
  readonly head: string
  readonly onClose: () => void
  readonly onCreated: (number: number) => void
}): React.JSX.Element {
  const commands = usePullRequestCommands({ ...props.scope, number: null })
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [base, setBase] = useState(props.base)
  const [head, setHead] = useState(props.head)
  const [draft, setDraft] = useState(false)
  const { terminology } = forgeWording(props.repositoryIdentity.kind)
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open && !commands.pending) props.onClose()
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Create {terminology.singular}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={event => {
            event.preventDefault()
            void commands
              .create({
                ...props.scope,
                expectedRepository: props.repositoryIdentity,
                title,
                body,
                base,
                ...(head ? { head } : {}),
                draft,
              })
              .then(created => {
                if (created) {
                  props.onCreated(created.number)
                  props.onClose()
                }
              })
          }}
        >
          <label className="block space-y-1 text-xs">
            Title
            <input
              value={title}
              maxLength={4096}
              required
              onChange={event => setTitle(event.target.value)}
              disabled={commands.pending}
              className={FIELD}
            />
          </label>
          <label className="block space-y-1 text-xs">
            Description
            <textarea
              value={body}
              maxLength={65_536}
              rows={5}
              onChange={event => setBody(event.target.value)}
              disabled={commands.pending}
              className={FIELD}
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-1 text-xs">
              Base branch
              <input
                value={base}
                required
                onChange={event => setBase(event.target.value)}
                disabled={commands.pending}
                className={FIELD}
              />
            </label>
            <label className="block space-y-1 text-xs">
              Head branch
              <input
                value={head}
                required
                onChange={event => setHead(event.target.value)}
                disabled={commands.pending}
                className={FIELD}
              />
            </label>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={draft}
              onChange={event => setDraft(event.target.checked)}
              disabled={commands.pending}
            />
            Create as draft
          </label>
          <Button type="submit" size="sm" disabled={commands.pending || !title.trim() || !base.trim() || !head.trim()}>
            Create {terminology.singular}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
