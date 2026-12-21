import { RegistryContext } from '@effect/atom-react'
import { CheckoutInspectionRpcError } from '@watchtower/shared/rpc/checkout-inspection'
import type { CheckoutScope, DirectoryListing, FileContent } from '@watchtower/shared/schemas/checkout-inspection'
import type { PromptAttachment } from '@watchtower/shared/schemas/prompt-context'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { RpcClientDefect, RpcClientError } from 'effect/rpc/RpcClientError'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { promptAttachmentPreviewQueryAtom } from '@/renderer/features/workspace/prompt/prompt-context-atoms.js'
import { usePromptAttachmentSource } from '@/renderer/features/workspace/prompt/use-prompt-attachment-source.js'
import type { PullRequestInput, PullRequestResult } from '@/renderer/features/workspace/pull-requests/lib.js'
import {
  pullRequestDiffQueryAtom,
  pullRequestListQueryAtom,
} from '@/renderer/features/workspace/pull-requests/pull-request-atoms.js'
import {
  usePullRequestDiff,
  usePullRequestList,
} from '@/renderer/features/workspace/pull-requests/use-pull-requests.js'
import { checkoutDirectoryQueryAtom } from '@/renderer/features/workspace/right-panel/checkout-inspection-atoms.js'
import {
  fileContentRemote,
  inspectionRemote,
  useCheckoutDirectory,
} from '@/renderer/features/workspace/right-panel/use-checkout-inspection.js'

const disconnected = () =>
  new RpcClientError({ reason: new RpcClientDefect({ message: 'RPC port disconnected', cause: new Error('closed') }) })

/** Renders `read` once inside `registry` and returns what it read. Static rendering runs no effects. */
function readHook<A>(registry: AtomRegistry.AtomRegistry, read: () => A): A {
  const captured: A[] = []
  function Probe(): null {
    captured.push(read())
    return null
  }
  renderToStaticMarkup(createElement(RegistryContext.Provider, { value: registry }, createElement(Probe)))
  const value = captured.at(-1)
  if (value === undefined) throw new Error('the probe did not render')
  return value
}

const stale = <A>(previous: A, error: unknown) =>
  AsyncResult.fail(error, { previousSuccess: Option.some(AsyncResult.success(previous)) })

const scope: CheckoutScope = { projectId: 'project-1' as ProjectId }

describe('checkout inspection reads', () => {
  it.effect('keep the RPC failure code in a tagged error', () =>
    Effect.sync(() => {
      expect(inspectionRemote(AsyncResult.fail(CheckoutInspectionRpcError.of('path-not-found')))).toEqual({
        _tag: 'Failed',
        error: {
          _tag: 'InspectionFailure',
          kind: 'failed',
          code: 'path-not-found',
          message: CheckoutInspectionRpcError.of('path-not-found').message,
        },
      })
      expect(inspectionRemote(AsyncResult.fail(disconnected()))).toEqual({
        _tag: 'Failed',
        error: {
          _tag: 'InspectionFailure',
          kind: 'disconnected',
          code: null,
          message: 'Application connection unavailable. Reconnecting.',
        },
      })
      expect(inspectionRemote(AsyncResult.failure(Cause.die('boom')))).toMatchObject({
        _tag: 'Failed',
        error: { code: null, message: 'Unable to inspect the checkout. Try again.' },
      })
    }),
  )

  it.effect('keep the listing on screen when a refresh fails, with the failure as stale', () =>
    Effect.sync(() => {
      const listing = { path: 'src', entries: [] } as unknown as DirectoryListing
      const request = { ...scope, path: 'src', includeIgnored: true }
      const registry = AtomRegistry.make({
        initialValues: [
          [
            checkoutDirectoryQueryAtom(JSON.stringify(request)),
            stale(listing, CheckoutInspectionRpcError.of('unavailable')),
          ],
        ],
      })
      try {
        expect(readHook(registry, () => useCheckoutDirectory(scope, 'src'))).toMatchObject({
          _tag: 'Ready',
          data: listing,
          staleError: { _tag: 'InspectionFailure', code: 'unavailable' },
        })
      } finally {
        registry.dispose()
      }
    }),
  )

  it.effect("show a remounted file's last read while its own read runs, and load a new file", () =>
    Effect.sync(() => {
      const content = { path: 'a.ts', content: 'a' } as unknown as FileContent
      expect(fileContentRemote(AsyncResult.initial(true), Exit.succeed(content))).toEqual({
        _tag: 'Ready',
        data: content,
        refreshing: true,
        staleError: null,
      })
      expect(fileContentRemote(AsyncResult.initial(true), null)).toEqual({ _tag: 'Loading' })
      expect(
        fileContentRemote(AsyncResult.initial(true), Exit.fail(CheckoutInspectionRpcError.of('path-not-found'))),
      ).toMatchObject({
        _tag: 'Failed',
        error: { _tag: 'InspectionFailure', code: 'path-not-found' },
      })
    }),
  )

  it.effect('let its own settled read win over the last read, keeping a failed reread as stale', () =>
    Effect.sync(() => {
      const before = { path: 'a.ts', content: 'a' } as unknown as FileContent
      const after = { path: 'a.ts', content: 'b' } as unknown as FileContent
      expect(fileContentRemote(AsyncResult.success(after), Exit.succeed(before))).toMatchObject({
        _tag: 'Ready',
        data: after,
      })
      expect(
        fileContentRemote(stale(before, CheckoutInspectionRpcError.of('unavailable')), Exit.succeed(before)),
      ).toMatchObject({ _tag: 'Ready', data: before, staleError: { code: 'unavailable' } })
    }),
  )
})

describe('pull request reads', () => {
  const listRequest = {
    ...scope,
    state: 'open',
    query: '',
    currentBranchOnly: false,
  } as unknown as PullRequestInput<'pull-requests:list'>
  const list = { repository: 'acme/app', items: [] } as unknown as PullRequestResult<'pull-requests:list'>

  it.effect('keep the list on screen when a refresh fails', () =>
    Effect.sync(() => {
      const registry = AtomRegistry.make({
        initialValues: [
          [pullRequestListQueryAtom(JSON.stringify(listRequest)), stale(list, new Error('Rate limited'))],
        ],
      })
      try {
        expect(readHook(registry, () => usePullRequestList(listRequest))).toEqual({
          _tag: 'Ready',
          data: list,
          refreshing: false,
          staleError: { kind: 'failed', message: 'Rate limited' },
        })
      } finally {
        registry.dispose()
      }
    }),
  )

  it.effect('fail a first read, and read nothing for a null request', () =>
    Effect.sync(() => {
      const diffRequest = { ...scope, number: 7, path: 'a.ts' } as unknown as PullRequestInput<'pull-requests:diff'>
      const registry = AtomRegistry.make({
        initialValues: [[pullRequestDiffQueryAtom(JSON.stringify(diffRequest)), AsyncResult.fail(disconnected())]],
      })
      try {
        expect(readHook(registry, () => usePullRequestDiff(diffRequest))).toEqual({
          _tag: 'Failed',
          error: { kind: 'disconnected', message: 'Application connection unavailable. Reconnecting.' },
        })
        expect(readHook(registry, () => usePullRequestDiff(null))).toBeNull()
      } finally {
        registry.dispose()
      }
    }),
  )
})

describe('prompt attachment source', () => {
  const attachment: PromptAttachment = {
    id: 'a'.repeat(64),
    name: 'shot.png',
    mediaType: 'image/png',
    size: 3,
    source: 'file',
  }
  const key = JSON.stringify(attachment)

  it.effect('reads the preview once per attachment, shared by every reader', () =>
    Effect.sync(() => {
      expect(promptAttachmentPreviewQueryAtom(key)).toBe(promptAttachmentPreviewQueryAtom(JSON.stringify(attachment)))
      const registry = AtomRegistry.make({
        initialValues: [[promptAttachmentPreviewQueryAtom(key), AsyncResult.success('data:image/png;base64,YWJj')]],
      })
      try {
        const [first, second] = readHook(registry, () => [
          usePromptAttachmentSource(attachment, true).source,
          usePromptAttachmentSource({ ...attachment }, true).source,
        ])
        expect(first).toEqual({
          _tag: 'Ready',
          data: 'data:image/png;base64,YWJj',
          refreshing: false,
          staleError: null,
        })
        expect(second).toEqual(first)
      } finally {
        registry.dispose()
      }
    }),
  )

  it.effect('stays loading while disabled, and fails with a fixed message when there is no preview', () =>
    Effect.sync(() => {
      const registry = AtomRegistry.make({
        initialValues: [[promptAttachmentPreviewQueryAtom(key), AsyncResult.success(null)]],
      })
      try {
        expect(readHook(registry, () => usePromptAttachmentSource(attachment, false).source)).toEqual({
          _tag: 'Loading',
        })
        expect(readHook(registry, () => usePromptAttachmentSource(attachment, true).source)).toEqual({
          _tag: 'Failed',
          error: { kind: 'failed', message: 'Preview is not available for this attachment.' },
        })
      } finally {
        registry.dispose()
      }
    }),
  )

  it.effect('fails a read with a fixed message, and reads a running retry as loading', () =>
    Effect.sync(() => {
      const other = { ...attachment, id: 'b'.repeat(64) }
      const registry = AtomRegistry.make({
        initialValues: [
          [promptAttachmentPreviewQueryAtom(key), AsyncResult.fail(new Error('ENOENT'))],
          [
            promptAttachmentPreviewQueryAtom(JSON.stringify(other)),
            AsyncResult.fail(new Error('ENOENT'), { waiting: true }),
          ],
        ],
      })
      try {
        expect(readHook(registry, () => usePromptAttachmentSource(attachment, true).source)).toEqual({
          _tag: 'Failed',
          error: { kind: 'failed', message: 'Could not load this attachment preview.' },
        })
        expect(readHook(registry, () => usePromptAttachmentSource(other, true).source)).toEqual({ _tag: 'Loading' })
      } finally {
        registry.dispose()
      }
    }),
  )
})
