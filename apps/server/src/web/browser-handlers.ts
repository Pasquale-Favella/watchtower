import { MachinesRpcGroup, WindowMachineRpcGroup } from '@watchtower/shared/rpc/machines'
import { UpdatesRpcGroup } from '@watchtower/shared/rpc/native'
import { PairedBrowsersRpcGroup } from '@watchtower/shared/rpc/paired-browsers'
import { ShellRpcGroup } from '@watchtower/shared/rpc/shell'
import {
  workspacePreviewMessages,
  WorkspacePreviewRpcError,
  WorkspacePreviewRpcGroup,
} from '@watchtower/shared/rpc/workspace-preview'
import type { UpdateStatus } from '@watchtower/shared/schemas/updates'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'

import { Machines } from '../machines/machines.js'
import { PairedBrowsers } from './paired-browsers.js'

export const machinesHandlers = MachinesRpcGroup.toLayer(
  Effect.map(Machines, machines => ({
    'machines:watch': () => machines.changes,
    'machines:add': ({ host }) => machines.add(host),
    'machines:remove': ({ host }) => machines.remove(host),
    'machines:retry': ({ host }) => machines.retry(host),
  })),
)

export const pairedBrowsersHandlers = PairedBrowsersRpcGroup.toLayer(
  Effect.map(PairedBrowsers, browsers => ({
    'browsers:list': () => browsers.list,
    'browsers:pair': () => browsers.pair,
    'browsers:remove': ({ id }) => browsers.remove(id),
  })),
)

const noPreview = () =>
  Effect.fail(new WorkspacePreviewRpcError({ code: 'unavailable', message: workspacePreviewMessages.unavailable }))

/** What a browser gets in place of the desktop shell: no native window, preview or updater. */
export const browserHandlers = (options: { readonly appVersion: string; readonly machine: string | null }) => {
  const updates: UpdateStatus = {
    revision: 0,
    currentVersion: options.appVersion,
    latestVersion: null,
    updateAvailable: false,
    tag: null,
    phase: 'unsupported',
    installSupported: false,
    progress: null,
    message: null,
    releaseName: null,
    releaseNotes: null,
    releaseDate: null,
    checkedAt: null,
  }
  const updateStatus = () => Effect.succeed(updates)
  return Layer.mergeAll(
    machinesHandlers,
    WindowMachineRpcGroup.toLayer({
      'window:machine': () => Effect.succeed(options.machine),
      // The page keeps the choice and names it when it connects again.
      'window:use-machine': () => Effect.void,
    }),
    ShellRpcGroup.toLayer({
      'shell:events': () => Stream.concat(Stream.make({ _tag: 'Ready', placement: null } as const), Stream.never),
      'shell:notice': notice => Effect.logWarning('renderer.notice').pipe(Effect.annotateLogs(notice)),
      // The page opens links itself: this machine is not the one in the user's hands.
      'shell:open-external': () => Effect.void,
      'shell:open-settings': () => Effect.succeed(false),
    }),
    UpdatesRpcGroup.toLayer({
      'updates:status': updateStatus,
      'updates:check': updateStatus,
      'updates:download': updateStatus,
      'updates:install': updateStatus,
    }),
    WorkspacePreviewRpcGroup.toLayer({
      'preview:bind': noPreview,
      'preview:tabs': () => Effect.succeed([]),
      'preview:tabEvents': () => Stream.concat(Stream.make([]), Stream.never),
      'preview:configure': noPreview,
      'preview:pick': noPreview,
      'preview:cancelPick': noPreview,
      'preview:capture': noPreview,
      'preview:focusApp': noPreview,
      'preview:open': noPreview,
      'preview:navigate': noPreview,
      'preview:command': noPreview,
      'preview:layout': noPreview,
      'preview:close': noPreview,
      'preview:adopt': noPreview,
      'preview:events': () => Stream.fromEffect(noPreview()),
    }),
  )
}
