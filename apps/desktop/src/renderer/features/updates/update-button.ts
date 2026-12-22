import type { UpdateStatus } from '@watchtower/shared/schemas/updates'

import {
  everythingSummary,
  isRunActive,
  isRunPendingRestart,
  type UpdateEverythingPlan,
  type UpdateEverythingRun,
} from '@/renderer/features/updates/update-everything'

export type UpdateButtonActivity = 'check' | 'download' | 'install' | null

/** What the Update icon button looks like: drives the icon and the data attribute e2e tests read. */
export type UpdateButtonIcon =
  'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'everything' | 'working' | 'error'

/** What a click does. `install` and `everything` open a confirmation first. */
export type UpdateButtonAction = 'none' | 'check' | 'download' | 'install' | 'everything'

export interface UpdateButtonInput {
  readonly status: UpdateStatus | null
  /** The app update machine's in-flight command. */
  readonly activity: UpdateButtonActivity
  /** Failure message of the last app update request, if any. */
  readonly requestError: string | null
  readonly loadFailed: boolean
  /** A manual Harness version check is running. */
  readonly harnessChecking: boolean
  readonly plan: UpdateEverythingPlan
  readonly run: UpdateEverythingRun | null
}

export interface UpdateButtonView {
  readonly icon: UpdateButtonIcon
  readonly action: UpdateButtonAction
  /** Busy or nothing to do: the click is ignored, the tooltip still explains why. */
  readonly disabled: boolean
  /** Tooltip headline. */
  readonly title: string
  /** Optional second tooltip line. */
  readonly detail: string | null
  /** Download progress 0-100 for the progress ring. */
  readonly progress: number | null
  /** The app update has release notes worth a popover. */
  readonly appUpdate: boolean
  /** Automatic app updates are unavailable, so offer the release page as the fallback. */
  readonly offerReleasePage: boolean
}

const UNSUPPORTED_MESSAGE = 'Automatic app updates are not available in this build.'

function percent(status: UpdateStatus | null): number {
  const value = status?.progress
  return value === null || value === undefined || !Number.isFinite(value) ? 0 : Math.min(100, Math.max(0, value))
}

function make(
  partial: Pick<UpdateButtonView, 'icon' | 'action' | 'title'> & Partial<UpdateButtonView>,
): UpdateButtonView {
  return {
    disabled: false,
    detail: null,
    progress: null,
    appUpdate: false,
    offerReleasePage: false,
    ...partial,
  }
}

/** Pure decision for the sidebar Update button; every state in the Wave 2 plan maps to one branch here. */
export function resolveUpdateButton(input: UpdateButtonInput): UpdateButtonView {
  const { status, activity, requestError, loadFailed, harnessChecking, plan, run } = input
  const phase = status?.phase ?? null
  const appUpdate =
    status !== null &&
    status.updateAvailable &&
    (phase === 'available' || phase === 'downloading' || phase === 'ready' || phase === 'installing')

  if (isRunActive(run)) {
    return make({
      icon: 'working',
      action: 'none',
      disabled: true,
      title:
        run?.phase === 'downloading' && phase === 'downloading'
          ? `Downloading update… ${Math.floor(percent(status))}%`
          : 'Updating everything…',
      progress: phase === 'downloading' ? percent(status) : null,
      appUpdate,
    })
  }

  if (isRunPendingRestart(run)) {
    return make({
      icon: 'downloaded',
      action: 'install',
      title: 'Restart to update',
      detail: status?.latestVersion ? `Version ${status.latestVersion} is ready.` : null,
      appUpdate,
    })
  }

  if (activity === 'download' || phase === 'downloading') {
    return make({
      icon: 'downloading',
      action: 'none',
      disabled: true,
      title: `Downloading update… ${Math.floor(percent(status))}%`,
      progress: percent(status),
      appUpdate,
    })
  }

  if (activity === 'install' || phase === 'installing') {
    return make({
      icon: 'working',
      action: 'none',
      disabled: true,
      title: 'Restarting to install the update…',
      appUpdate,
    })
  }

  if (activity === 'check' || phase === 'checking' || harnessChecking) {
    return make({ icon: 'checking', action: 'none', disabled: true, title: 'Checking for updates…', appUpdate })
  }

  if (plan.harnesses.length > 0) {
    return make({
      icon: 'everything',
      action: 'everything',
      title: 'Update everything',
      detail: everythingSummary(plan),
      appUpdate,
    })
  }

  if (status === null) {
    return make({
      icon: 'idle',
      action: 'none',
      disabled: true,
      title: loadFailed ? 'Unable to read update status' : 'Update status is loading…',
    })
  }

  if (phase === 'unsupported' || (status.updateAvailable && !status.installSupported)) {
    return make({
      icon: status.updateAvailable ? 'available' : 'idle',
      action: 'check',
      title: status.updateAvailable
        ? `Update available${status.latestVersion ? `: ${status.latestVersion}` : ''}`
        : 'Check for updates',
      detail: requestError ?? status.message ?? UNSUPPORTED_MESSAGE,
      appUpdate,
      offerReleasePage: true,
    })
  }

  if (phase === 'available' && status.updateAvailable) {
    return make({
      icon: 'available',
      action: 'download',
      title: `Update available${status.latestVersion ? `: ${status.latestVersion}` : ''}`,
      // The message says what went wrong with an earlier download or install; the click tries again.
      detail: requestError ?? status.message ?? 'Click to download it.',
      appUpdate,
      offerReleasePage: status.message !== null,
    })
  }

  if (phase === 'ready') {
    return make({
      icon: 'downloaded',
      action: 'install',
      title: 'Restart to update',
      detail: requestError ?? (status.latestVersion ? `Version ${status.latestVersion} is ready to install.` : null),
      appUpdate,
    })
  }

  if (phase === 'error' || requestError !== null) {
    return make({
      icon: 'error',
      action: 'check',
      title: 'Update check failed',
      detail: requestError ?? status.message ?? 'Click to try again.',
      offerReleasePage: true,
    })
  }

  return make({
    icon: 'idle',
    action: 'check',
    title: 'Check for updates',
    detail: phase === 'current' ? 'Watchtower is up to date.' : null,
  })
}
