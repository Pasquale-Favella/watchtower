import { RegistryContext, useAtomMount, useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import { useContext } from 'react'

import {
  selectSettingsGroupAtom,
  selectSettingsPaneAtom,
  setSettingsOpenAtom,
} from '@/renderer/platform/atoms/settings-dialog-atoms.js'
import { remoteOf } from '@/renderer/platform/hooks/use-remote-query.js'
import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'
import { openExternalAtom } from '@/renderer/platform/lib/native-capabilities.js'
import type { Remote } from '@/renderer/platform/lib/remote.js'

import type { PullRequestCommand, PullRequestInput, PullRequestResult } from './lib.js'
import {
  pullRequestByUrlQueryAtom,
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

const idleReadAtom = Atom.make(AsyncResult.initial<never, never>())

/**
 * A failed refresh keeps the data with a stale error. `null` reads nothing and returns null, so the view renders
 * nothing rather than a loading state.
 */
function usePullRequestRead<Request, A>(
  family: (key: string) => PullRequestReadAtom<A>,
  request: Request | null,
): Remote<A> | null {
  const atom: PullRequestReadAtom<A> = request === null ? idleReadAtom : family(JSON.stringify(request))
  const result = useAtomValue(atom)
  return request === null ? null : remoteOf(result)
}

function useRequiredPullRequestRead<Request, A>(
  family: (key: string) => PullRequestReadAtom<A>,
  request: Request,
): Remote<A> {
  return remoteOf(useAtomValue(family(JSON.stringify(request))))
}

export const usePullRequestList = (request: PullRequestInput<'pull-requests:list'>) =>
  useRequiredPullRequestRead(pullRequestListQueryAtom, request)
export const usePullRequestDetail = (request: PullRequestInput<'pull-requests:detail'>) =>
  useRequiredPullRequestRead(pullRequestDetailQueryAtom, request)
export const usePullRequestChecks = (request: PullRequestInput<'pull-requests:checks'> | null) =>
  usePullRequestRead(pullRequestChecksQueryAtom, request)
export const usePullRequestDiff = (request: PullRequestInput<'pull-requests:diff'> | null) =>
  usePullRequestRead(pullRequestDiffQueryAtom, request)
export const usePullRequestThreads = (request: PullRequestInput<'pull-requests:threads'> | null) =>
  usePullRequestRead(pullRequestThreadsQueryAtom, request)

/** `null` contacts no forge. */
export function usePullRequestByUrl(url: string | null) {
  const atom: PullRequestReadAtom<PullRequestResult<'pull-requests:byUrl'>> =
    url === null ? idleReadAtom : pullRequestByUrlQueryAtom(url)
  const result = useAtomValue(atom)
  return { remote: url === null ? null : remoteOf(result), refresh: useAtomRefresh(atom) }
}

/** One toast slot, so a repeated failure updates the visible toast. */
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
 * `number: null` creates one. A write asked for while another to the same target is in flight is dropped and resolves
 * as not done; other pull requests do not block it.
 */
export function usePullRequestCommands(target: PullRequestWriteTarget) {
  const registry = useContext(RegistryContext)
  const inFlightAtom = pullRequestWritesInFlightAtom(pullRequestWriteKey(target))
  const inFlight = useAtomValue(inFlightAtom)
  const openExternal = useAtomSet(openExternalAtom, { mode: 'promise' })
  const busy = () => registry.get(inFlightAtom) > 0
  return {
    pending: inFlight > 0,
    // Own atom per run, so two in flight never resolve with each other's result.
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

/** The returned command refreshes now; while `visible` it also happens every 30 seconds and on window focus. */
export function usePullRequestRefresh(scope: Pick<CheckoutScope, 'projectId' | 'checkoutId'>, visible: boolean) {
  const key = pullRequestsKey(scope)
  useAtomMount(visible ? pullRequestPollAtom(key) : idlePollAtom)
  const refresh = useAtomSet(refreshPullRequestsAtom)
  return () => refresh(key)
}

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
