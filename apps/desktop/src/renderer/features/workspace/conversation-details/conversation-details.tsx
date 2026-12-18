import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import type { ProjectId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import {
  ArrowUpRight,
  FileDiff,
  Folder,
  GitBranchPlus,
  GitPullRequest,
  LoaderCircle,
  MessageSquare,
} from 'lucide-react'
import { type ReactNode, useId, useMemo, useState } from 'react'

import { LoadingRegion } from '@/renderer/components/blocks/skeletons'
import { Button } from '@/renderer/components/ui/button'
import { Skeleton } from '@/renderer/components/ui/skeleton'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { showErrorToast, useErrorToast } from '@/renderer/platform/lib/error-toast.js'
import { remoteData, remoteError, remoteErrorMessage } from '@/renderer/platform/lib/remote.js'

import { CheckoutStrip } from '../composer/WorkspaceCheckoutStrip.js'
import { DelegationDetails } from '../delegation/DelegationDetails.js'
import {
  useInitializeProjectGit,
  useSwitchBranch,
  useWorkspaceBranches,
  useWorkspaceProject,
  useWorkspaceSideChatSnapshot,
} from '../hooks.js'
import { ChangeStats } from '../right-panel/inspection-ui.js'
import { useCheckoutDiffPreview } from '../right-panel/use-checkout-inspection.js'
import { useCheckoutFocusRefresh } from '../right-panel/use-checkout-refresh.js'
import { useSideChatRunningCount, useSideChats } from '../side-chat/hooks.js'
import { sideChatStatus, sideChatStatusLabel } from '../side-chat/status.js'
import {
  ConversationDetailsContext,
  type ConversationDetailsTarget,
  useConversationDetails,
} from './conversation-details-context.js'
import {
  INITIALIZE_GIT_SUCCESS_MESSAGE,
  initializeGitBlockedReason,
  shouldShowInitializeGit,
} from './initialize-git-visibility.js'
import { openProjectRequest } from './project-request.js'
import type { ConversationDetailsItems } from './use-conversation-details-items.js'
import { useDeferredFocus, useTransientAnnouncement } from './use-conversation-details-sync.js'

/**
 * The action sections of the conversation details card. The root holds the target, the visible items and the shared
 * run state; each section reads them and renders nothing when it does not apply:
 *
 * ```tsx
 * <ConversationDetailsSections target={target} visible={visible} activeRun={activeRun}>
 *   <ConversationDetailsWorkspace />
 *   <ConversationDetailsVersionControl />
 *   <ConversationDetailsSideChats />
 *   <ConversationDetailsDelegations />
 * </ConversationDetailsSections>
 * ```
 */
export function ConversationDetailsSections({
  target,
  visible,
  activeRun,
  children,
}: {
  readonly target: ConversationDetailsTarget
  readonly visible: ConversationDetailsItems
  readonly activeRun: boolean
  readonly children: ReactNode
}): React.JSX.Element | null {
  const [announcement, announce] = useTransientAnnouncement()
  const { projectId, checkoutId } = target
  const scope = useMemo(
    () => (projectId ? { projectId, ...(checkoutId ? { checkoutId } : {}) } : null),
    [projectId, checkoutId],
  )
  const value = useMemo(
    () => ({ target, visible, scope, activeRun, announce }),
    [target, visible, scope, activeRun, announce],
  )
  if (!scope && !target.workspacePath && !target.onOpenDiff && !target.onOpenPullRequests && !target.taskId) return null
  return (
    <ConversationDetailsContext value={value}>
      <div data-slot="conversation-details-sections" className="divide-border/65 divide-y">
        <p role="status" className="sr-only">
          {announcement}
        </p>
        {children}
      </div>
    </ConversationDetailsContext>
  )
}

/** The workspace folder, and a Files row when the panel can open. */
export function ConversationDetailsWorkspace(): React.JSX.Element | null {
  const { target, visible, scope } = useConversationDetails()
  const workspacePath = target.workspacePath
  if (!visible.workspace || !workspacePath) return null
  const workspaceName = workspacePath.split(/[\\/]/).filter(Boolean).at(-1) ?? workspacePath
  return (
    <section data-slot="conversation-details-workspace" aria-label="Workspace" className="p-2">
      <div className="flex h-8 min-w-0 items-center gap-2.5 px-2.5">
        <Folder aria-hidden="true" className="text-muted-foreground size-4 shrink-0" />
        <TextTooltip
          label={workspacePath}
          side="left"
          trigger={<span className="min-w-0 flex-1 truncate text-xs">{workspaceName}</span>}
        />
      </div>
      {scope && target.onOpenFiles && (
        <ActionRow icon={<Folder aria-hidden="true" />} label="Files" onClick={target.onOpenFiles} />
      )}
    </section>
  )
}

/** Branch, Diff and Pull requests rows, or Initialize Git for a folder without a repository. */
export function ConversationDetailsVersionControl(): React.JSX.Element | null {
  const { target, visible, scope, activeRun, announce } = useConversationDetails()
  const project = useWorkspaceProject(openProjectRequest(target.projectId))
  const initializeGit = shouldShowInitializeGit(remoteData(project), target.checkoutId)
  const headingId = useId()
  // The Initialize Git row unmounts once the project refreshes, so focus moves to the section heading, which stays.
  // The heading can lag the refresh by a render, so the focus waits for it to mount, then gives up after a moment.
  const [heading, focusHeading] = useDeferredFocus(!initializeGit)
  if (
    !scope ||
    target.isScratch ||
    remoteData(project)?.project.isCoach ||
    !(initializeGit || target.taskId || target.checkoutControls || target.onOpenDiff) ||
    !(visible.branch || visible.changes || visible.pullRequests)
  )
    return null
  return (
    <section data-slot="conversation-details-version-control" aria-labelledby={headingId} className="p-2">
      <h3 id={headingId} ref={heading} tabIndex={-1} className="sr-only outline-none">
        Version control
      </h3>
      {initializeGit ? (
        <InitializeGitRow
          projectId={scope.projectId}
          activeRun={activeRun}
          onInitialized={() => {
            announce(INITIALIZE_GIT_SUCCESS_MESSAGE)
            focusHeading()
          }}
        />
      ) : (
        <>
          {visible.branch && target.checkoutControls}
          {!target.checkoutControls && target.taskId && target.checkoutId && (
            <TaskGitControls
              key={target.checkoutId}
              projectId={scope.projectId}
              checkoutId={target.checkoutId}
              workspacePath={target.workspacePath}
              disabled={activeRun}
              showBranch={visible.branch}
              onOpenDiff={visible.changes ? target.onOpenDiff : undefined}
              onOpenPullRequests={visible.pullRequests ? target.onOpenPullRequests : undefined}
            />
          )}
          {!target.taskId && visible.changes && target.onOpenDiff && (
            <ConversationDiffRow scope={scope} onOpen={target.onOpenDiff} />
          )}
          {!target.taskId && visible.pullRequests && target.onOpenPullRequests && (
            <ActionRow
              icon={<GitPullRequest aria-hidden="true" />}
              label="Pull requests"
              onClick={target.onOpenPullRequests}
            />
          )}
        </>
      )}
    </section>
  )
}

/** The Task's side chats in this conversation, each with its live status. */
export function ConversationDetailsSideChats(): React.JSX.Element | null {
  const { target, visible } = useConversationDetails()
  const { taskId, conversationId, onOpenSideChat } = target
  const sideChats = useSideChats(visible.sideChats ? (taskId ?? null) : null)
  const items = sideChats.items.filter(item => !conversationId || item.parentConversationId === conversationId)
  // Each row reads its side chat Task's snapshot; the count reads the same per-Task snapshots.
  const running = useSideChatRunningCount(items.map(item => item.taskId))
  if (!taskId)
    return remoteErrorMessage(sideChats.remote) ? (
      <p role="alert" className="text-destructive px-2.5 py-1 text-xs">
        {remoteErrorMessage(sideChats.remote)}
      </p>
    ) : null
  if (!visible.sideChats || (items.length === 0 && !remoteErrorMessage(sideChats.remote))) return null
  return (
    <section data-slot="conversation-details-side-chats" aria-label="Side chats" className="space-y-1 p-2">
      <div className="text-muted-foreground flex items-center gap-2 px-1 text-xs">
        <MessageSquare aria-hidden="true" className="size-3.5" />
        <span>{running > 0 ? `Side chats · ${running} running` : 'Side chats'}</span>
      </div>
      {remoteErrorMessage(sideChats.remote) && (
        <p role="alert" className="text-destructive px-1 text-xs">
          {remoteErrorMessage(sideChats.remote)}
        </p>
      )}
      {items.map(item => (
        <SideChatRelationshipRow
          key={item.id}
          item={item}
          disabled={!onOpenSideChat}
          onOpen={() => onOpenSideChat?.(item.id)}
        />
      ))}
    </section>
  )
}

/** Tasks delegated from this conversation. */
export function ConversationDetailsDelegations(): React.JSX.Element | null {
  const { target, visible } = useConversationDetails()
  if (!visible.delegations || !target.taskId) return null
  return (
    <DelegationDetails
      key={target.conversationId ?? target.taskId}
      taskId={target.taskId}
      conversationId={target.conversationId ?? null}
      projectId={target.projectId ?? null}
    />
  )
}

function SideChatRelationshipRow({
  item,
  disabled,
  onOpen,
}: {
  readonly item: ReturnType<typeof useSideChats>['items'][number]
  readonly disabled: boolean
  readonly onOpen: () => void
}): React.JSX.Element {
  const snapshot = useWorkspaceSideChatSnapshot(item.taskId)
  const status =
    snapshot._tag === 'Failed' || (snapshot._tag === 'Ready' && snapshot.staleError !== null)
      ? 'Status unavailable'
      : snapshot._tag === 'Ready'
        ? sideChatStatusLabel(sideChatStatus(snapshot.data.runs))
        : 'Checking status…'
  const statusClass =
    status === 'Running' || status === 'Waiting' || status === 'Stopping' || status === 'Queued'
      ? 'text-primary'
      : status === 'Failed' || status === 'Needs attention' || status === 'Recovering'
        ? 'text-destructive'
        : 'text-muted-foreground'
  return (
    <TextTooltip
      label={`${item.title} · ${status}`}
      side="left"
      trigger={
        <button
          type="button"
          disabled={disabled}
          className="hover:bg-muted flex w-full min-w-0 items-center gap-2 rounded px-1 py-1 text-left text-xs disabled:cursor-default disabled:opacity-70"
          onClick={onOpen}
        >
          <span className="min-w-0 flex-1 truncate">{item.title}</span>
          <span className={`shrink-0 text-[10px] ${statusClass}`} role="status">
            {status}
          </span>
        </button>
      }
    />
  )
}

function ActionRow({
  icon,
  label,
  onClick,
  disabled,
  blockedReason,
}: {
  readonly icon: React.ReactNode | null
  readonly label: string
  readonly onClick: () => void
  readonly disabled?: boolean
  /** Keeps the row focusable but inert, and explains why in a tooltip. */
  readonly blockedReason?: string | null
}): React.JSX.Element {
  const blocked = blockedReason != null
  const row = (
    <Button
      type="button"
      variant="ghost"
      className="text-foreground/80 h-8 w-full min-w-0 justify-start gap-2.5 px-2.5 text-left text-[13px] aria-disabled:cursor-default aria-disabled:opacity-50"
      onClick={() => {
        if (!blocked) onClick()
      }}
      disabled={disabled}
      aria-disabled={blocked || undefined}
    >
      {icon ? <span className="text-muted-foreground [&_svg]:size-4">{icon}</span> : null}
      <span className="flex-1">{label}</span>
      <ArrowUpRight aria-hidden="true" className="text-muted-foreground size-3" />
    </Button>
  )
  return blocked ? <TextTooltip label={blockedReason} side="left" trigger={row} /> : row
}

function InitializeGitRow({
  projectId,
  activeRun,
  onInitialized,
}: {
  readonly projectId: ProjectId
  readonly activeRun?: boolean | undefined
  readonly onInitialized: () => void
}): React.JSX.Element {
  const initialize = useInitializeProjectGit()
  return (
    <ActionRow
      icon={<GitBranchPlus aria-hidden="true" />}
      label={initialize.pending ? 'Initializing...' : 'Initialize Git'}
      disabled={initialize.pending}
      blockedReason={initializeGitBlockedReason(activeRun)}
      onClick={() => {
        initialize
          .execute({ projectId })
          .then(onInitialized)
          .catch(cause => {
            showErrorToast(
              `workspace:project:${projectId}:initialize-git`,
              'Git initialization failed',
              cause instanceof Error ? cause.message : 'Git could not initialize the folder.',
            )
          })
      }}
    />
  )
}

/** The checkout's uncommitted totals; they follow window focus and refresh when the Task's Runs settle. */
function ConversationDiffRow({
  scope,
  onOpen,
}: {
  readonly scope: CheckoutScope
  readonly onOpen: () => void
}): React.JSX.Element {
  useCheckoutFocusRefresh(true)
  const preview = useCheckoutDiffPreview(scope, { kind: 'working-tree' })
  const previewData = remoteData(preview)
  const previewError = remoteError(preview)
  const totals = previewData?.files.reduce(
    (total, file) => ({ additions: total.additions + file.additions, deletions: total.deletions + file.deletions }),
    { additions: 0, deletions: 0 },
  )
  return (
    <>
      <TextTooltip
        label="Open the Diff tab. Totals show uncommitted changes."
        side="left"
        trigger={
          <Button
            type="button"
            variant="ghost"
            aria-label="Diff"
            className="text-foreground/80 h-8 w-full min-w-0 justify-start gap-2.5 px-2.5 text-[13px]"
            onClick={onOpen}
          >
            <FileDiff aria-hidden="true" className="text-muted-foreground size-4" />
            <span className="min-w-0 flex-1 text-left">Diff</span>
            {totals && <ChangeStats additions={totals.additions} deletions={totals.deletions} />}
            {preview._tag === 'Loading' && (
              <LoaderCircle aria-label="Loading diff totals" className="text-muted-foreground size-3.5 animate-spin" />
            )}
          </Button>
        }
      />
      {previewData?.truncated && (
        <p className="text-muted-foreground px-2.5 text-xs">
          Totals cover the loaded files. More changes are available in Diff.
        </p>
      )}
      {previewError && (
        <p role="alert" className="text-destructive px-2.5 pb-1.5 text-xs">
          {preview._tag === 'Ready' ? `Refresh failed: ${previewError.message}` : previewError.message}
        </p>
      )}
    </>
  )
}

function TaskGitControls({
  projectId,
  checkoutId,
  workspacePath,
  disabled,
  showBranch,
  onOpenDiff,
  onOpenPullRequests,
}: {
  readonly projectId: ProjectId
  readonly checkoutId: WorkspaceCheckoutId
  readonly workspacePath?: string | undefined
  readonly disabled: boolean
  readonly showBranch: boolean
  readonly onOpenDiff?: (() => void) | undefined
  readonly onOpenPullRequests?: (() => void) | undefined
}): React.JSX.Element {
  const project = useWorkspaceProject({ projectId })
  const switchBranch = useSwitchBranch()
  const [error, setError] = useState<string | null>(null)
  useErrorToast(`workspace:checkout:${checkoutId}:branch`, "Couldn't switch branch", error)
  const checkout = [remoteData(project)?.mainCheckout, ...(remoteData(project)?.otherCheckouts ?? [])].find(
    item => item?.id === checkoutId,
  )
  const branches = useWorkspaceBranches(checkout && checkout.kind !== 'directory' ? { projectId, checkoutId } : null)
  const branchesData = remoteData(branches)
  if (!checkout) {
    if (remoteErrorMessage(project))
      return (
        <p role="alert" className="text-destructive px-2 py-1 text-xs">
          {remoteErrorMessage(project)}
        </p>
      )
    return (
      <LoadingRegion label="Loading checkout…" className="flex items-center gap-2 px-2 py-1.5">
        <Skeleton className="size-3.5 shrink-0 rounded-sm" />
        <Skeleton className="h-3 w-28" />
      </LoadingRegion>
    )
  }
  if (checkout.kind === 'directory') return <></>
  const kind = checkout.kind
  const mode = kind === 'worktree' ? 'worktree' : 'local'
  return (
    <>
      {showBranch && (
        <div className="py-1">
          <CheckoutStrip
            layout="details"
            workspacePath={workspacePath ?? checkout.path}
            mode={mode}
            lockedKind={kind}
            branch={branchesData?.current ?? null}
            branches={branchesData}
            pending={switchBranch.pending}
            disabled={disabled || switchBranch.pending}
            onBranchSelect={branch => {
              setError(null)
              switchBranch.execute({ projectId, checkoutId, branch }).catch(cause => {
                setError(cause instanceof Error ? cause.message : 'Could not switch branches.')
              })
            }}
            error={remoteErrorMessage(branches)}
          />
        </div>
      )}
      {onOpenDiff && <ConversationDiffRow scope={{ projectId, checkoutId }} onOpen={onOpenDiff} />}
      {onOpenPullRequests && (
        <ActionRow icon={<GitPullRequest aria-hidden="true" />} label="Pull requests" onClick={onOpenPullRequests} />
      )}
    </>
  )
}
