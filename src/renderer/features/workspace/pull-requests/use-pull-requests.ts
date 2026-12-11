import { RegistryContext, useAtomMount, useAtomSet, useAtomValue } from '@effect/atom-react'
import * as Cause from 'effect/Cause'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import { useContext } from 'react'

import {
  selectSettingsGroupAtom,
  selectSettingsPaneAtom,
  setSettingsOpenAtom,
} from '@/renderer/platform/atoms/settings-dialog-atoms.js'
import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'
import { openExternalAtom } from '@/renderer/platform/lib/native-capabilities.js'
import type { CheckoutScope } from '@/shared/schemas/checkout-inspection.js'

import type { PullRequestCommand, PullRequestInput } from './lib.js'
import {
  pullRequestChecksQueryAtom,
  pullRequestCommandAtom,
  pullRequestCreateAtom,
  pullRequestDetailQueryAtom,
  pullRequestDiffQueryAtom,
  pullRequestListQueryAtom,
  type PullRequestReadAtom,
  pullRequestThreadsQueryAtom,
} from './pull-request-atoms.js'
import { pullRequestPollAtom, pullRequestsKey, refreshPullRequestsAtom } from './pull-request-refresh-atoms.js'
import {
  pullRequestWriteKey,
  pullRequestWritesInFlightAtom,
  type PullRequestWriteTarget,
  runPullRequestWrite,
} from './pull-request-writes.js'

interface ReadState<A> {
  readonly data: A | null
  readonly error: string | null
  /** True until the first result for this request arrives; a refresh keeps the previous data. */
  readonly loading: boolean
}

const idleReadAtom = Atom.make(AsyncResult.initial<never, never>())

function readState<A>(result: AsyncResult.AsyncResult<A, unknown>): ReadState<A> {
  if (AsyncResult.isSuccess(result)) return { data: result.value, error: null, loading: false }
  if (AsyncResult.isInitial(result)) return { data: null, error: null, loading: true }
  const cause = Cause.squash(result.cause)
  return { data: null, error: cause instanceof Error ? cause.message : 'Could not read pull requests.', loading: false }
}

function usePullRequestRead<Request, A>(family: (key: string) => PullRequestReadAtom<A>, request: Request | null) {
  const atom: PullRequestReadAtom<A> = request === null ? idleReadAtom : family(JSON.stringify(request))
  const result = useAtomValue(atom)
  return request === null ? { data: null, error: null, loading: false } : readState(result)
}

export const usePullRequestList = (request: PullRequestInput<'pull-requests:list'> | null) =>
  usePullRequestRead(pullRequestListQueryAtom, request)
export const usePullRequestDetail = (request: PullRequestInput<'pull-requests:detail'> | null) =>
  usePullRequestRead(pullRequestDetailQueryAtom, request)
export const usePullRequestChecks = (request: PullRequestInput<'pull-requests:checks'> | null) =>
  usePullRequestRead(pullRequestChecksQueryAtom, request)
export const usePullRequestDiff = (request: PullRequestInput<'pull-requests:diff'> | null) =>
  usePullRequestRead(pullRequestDiffQueryAtom, request)
export const usePullRequestThreads = (request: PullRequestInput<'pull-requests:threads'> | null) =>
  usePullRequestRead(pullRequestThreadsQueryAtom, request)

/** One toast slot for pull request commands, so a repeated failure updates the visible toast. */
const PULL_REQUEST_COMMAND_TOAST_ID = 'workspace:pull-request:command'

function showCommandFailure(cause: unknown): void {
  showErrorToast(
    PULL_REQUEST_COMMAND_TOAST_ID,
    'Pull request action failed',
    cause instanceof Error
      ? cause.message
      : 'The pull request operation could not be confirmed. Refresh before retrying.',
  )
}

/**
 * Writes to one pull request (`target.number`), or creates one in the checkout (`number: null`). `pending` is true
 * while a write to that same target is in flight, and a write asked for meanwhile is dropped (it resolves as not done);
 * writes to other pull requests do not block it. A failure shows the shared toast.
 */
export function usePullRequestCommands(target: PullRequestWriteTarget) {
  const registry = useContext(RegistryContext)
  const inFlightAtom = pullRequestWritesInFlightAtom(pullRequestWriteKey(target))
  const inFlight = useAtomValue(inFlightAtom)
  const openExternal = useAtomSet(openExternalAtom, { mode: 'promise' })
  const busy = () => registry.get(inFlightAtom) > 0
  return {
    pending: inFlight > 0,
    // Every run goes through its own atom, so two in flight never resolve with each other's result.
    execute: (command: PullRequestCommand): Promise<boolean> =>
      busy()
        ? Promise.resolve(false)
        : runPullRequestWrite(registry, target, pullRequestCommandAtom, command).then(
            () => true,
            (cause: unknown) => {
              showCommandFailure(cause)
              return false
            },
          ),
    create: (request: PullRequestInput<'pull-requests:create'>) =>
      busy()
        ? Promise.resolve(null)
        : runPullRequestWrite(registry, target, pullRequestCreateAtom, request).catch((cause: unknown) => {
            showCommandFailure(cause)
            return null
          }),
    openExternal: (url: string) => {
      void openExternal(url).catch(() =>
        showErrorToast(PULL_REQUEST_COMMAND_TOAST_ID, 'Could not open link', 'Could not open this link.'),
      )
    },
  }
}

const idlePollAtom = Atom.make(null)

/**
 * Refreshes the checkout's pull request reads: the returned command refreshes them now, and while `visible` they
 * refresh every 30 seconds and on window focus.
 */
export function usePullRequestRefresh(scope: Pick<CheckoutScope, 'projectId' | 'checkoutId'>, visible: boolean) {
  const key = pullRequestsKey(scope)
  useAtomMount(visible ? pullRequestPollAtom(key) : idlePollAtom)
  const refresh = useAtomSet(refreshPullRequestsAtom)
  return () => refresh(key)
}

/** Opens Settings › Workspace › Source control, where forge hosts and credentials are configured. */
export function useOpenSourceControlSettings() {
  const setOpen = useAtomSet(setSettingsOpenAtom)
  const selectGroup = useAtomSet(selectSettingsGroupAtom)
  const selectPane = useAtomSet(selectSettingsPaneAtom)
  return () => {
    selectGroup('workspace')
    selectPane('source-control')
    setOpen(true)
  }
}
