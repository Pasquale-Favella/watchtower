import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { useContext, useEffect } from 'react'

import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query.js'
import { pinWindowAtom, resultErrorMessage, useRemote } from '@/renderer/platform/hooks/use-remote-query.js'
import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'

import { workspaceQueryKey, type WorkspaceRequest } from '../lib.js'

const directoryListingSlot = createRpcQuerySlot({
  key: workspaceQueryKey,
  query: (request: WorkspaceRequest<'workspace:browseDirectories'>, selectionId: string) =>
    ApplicationClient.query('workspace:browseDirectories', request, { serializationKey: selectionId }),
})

/** Listings are re-read when a browsing view mounts, so folders created meanwhile appear. */
export function useWorkspaceDirectoryListing(request: WorkspaceRequest<'workspace:browseDirectories'> | null) {
  const remote = useRemote(directoryListingSlot, request, undefined, workspaceQueryKey)
  const refresh = useAtomSet(directoryListingSlot.refreshAtom)
  useEffect(() => {
    refresh(undefined)
  }, [refresh])
  return remote
}

const remoteSourceReadinessSlot = createRpcQuerySlot({
  key: workspaceQueryKey,
  query: (request: WorkspaceRequest<'workspace:remoteSourceReadiness'>, selectionId: string) =>
    ApplicationClient.query('workspace:remoteSourceReadiness', request, { serializationKey: selectionId }),
})
const READINESS_REQUEST = {}

/** Whether `gh` can reach GitHub; checked again each time the add-project dialog opens. */
export function useRemoteSourceReadiness() {
  const remote = useRemote(remoteSourceReadinessSlot, READINESS_REQUEST, undefined, workspaceQueryKey)
  const refresh = useAtomSet(remoteSourceReadinessSlot.refreshAtom)
  useEffect(() => {
    refresh(undefined)
  }, [refresh])
  return remote
}

const runtime = ApplicationClient.runtime.factory(get =>
  Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer),
)

const lookupGitHubRepositoryAtom = runtime.fn<string>()(repository =>
  Effect.gen(function* () {
    const client = yield* ApplicationClient
    return yield* client('workspace:lookupGitHubRepository', { repository })
  }),
)

export function useLookupGitHubRepository() {
  const registry = useContext(RegistryContext)
  useEffect(() => pinWindowAtom(registry, lookupGitHubRepositoryAtom), [registry])
  const result = useAtomValue(lookupGitHubRepositoryAtom)
  const execute = useAtomSet(lookupGitHubRepositoryAtom, { mode: 'promise' })
  return { execute, pending: result.waiting }
}

const chooseDirectoryAtom = runtime.fn<undefined>()(() =>
  Effect.gen(function* () {
    const client = yield* ApplicationClient
    return yield* client('workspace:chooseProjectDirectory', {})
  }),
)

export function useChooseWorkspaceProjectDirectory() {
  const registry = useContext(RegistryContext)
  useEffect(() => pinWindowAtom(registry, chooseDirectoryAtom), [registry])
  const result = useAtomValue(chooseDirectoryAtom)
  const execute = useAtomSet(chooseDirectoryAtom, { mode: 'promise' })
  return { execute: () => execute(undefined), pending: result.waiting, error: resultErrorMessage(result) }
}
