import { RegistryContext, useAtomMount, useAtomValue } from '@effect/atom-react'
import type {
  CheckoutScope,
  DirectoryListing,
  ListEntriesRequest,
} from '@watchtower/shared/schemas/checkout-inspection'
import * as Option from 'effect/Option'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { useCallback, useContext } from 'react'

import { runtime as windowRuntime } from '@/renderer/platform/renderer-runtime.js'

import { runWorkspaceOperation } from '../workspace-operation.js'
import { checkoutListEntriesAtom } from './checkout-inspection-atoms.js'
import { CHECKOUT_INSPECTION_KEY, checkoutInspectionKey, parseCheckoutInspectionKey } from './checkout-refresh-atoms.js'

interface QueuedDirectoryLoad {
  readonly run: () => Promise<void>
  readonly resolve: () => void
  readonly reject: (error: unknown) => void
}

/** Expanding a large tree never starts every filesystem request at once. */
export class DirectoryLoadQueue {
  private readonly waiting: QueuedDirectoryLoad[] = []
  private active = 0
  private closed = false

  constructor(private readonly concurrency = 4) {}

  run(work: () => Promise<void>): Promise<void> {
    if (this.closed) return Promise.resolve()
    return new Promise((resolve, reject) => {
      this.waiting.push({ run: work, resolve, reject })
      this.drain()
    })
  }

  close(): void {
    this.closed = true
    for (const pending of this.waiting.splice(0)) pending.resolve()
  }

  private drain(): void {
    while (!this.closed && this.active < this.concurrency) {
      const pending = this.waiting.shift()
      if (!pending) return
      this.active++
      void pending
        .run()
        .then(pending.resolve, pending.reject)
        .finally(() => {
          this.active--
          this.drain()
        })
    }
  }
}

/** Shares an in-flight directory read across explorers in the same window registry. */
export class DirectoryRequestCoordinator {
  private readonly requests = new Map<string, Promise<void>>()
  private readonly generations = new Map<string, number | symbol | undefined>()
  private readonly refreshes = new Map<string, Promise<void>>()
  private closed = false

  isClosed(): boolean {
    return this.closed
  }

  close(): void {
    this.closed = true
    this.requests.clear()
    this.generations.clear()
    this.refreshes.clear()
  }

  get(key: string): Promise<void> | undefined {
    return this.requests.get(key)
  }

  run(key: string, work: () => Promise<void>, generation?: number | symbol): Promise<void> {
    if (this.closed) return Promise.resolve()
    const existing = this.requests.get(key)
    if (existing) {
      if (generation === undefined || this.generations.get(key) === generation) return existing
      const refresh = this.refreshes.get(key)
      if (refresh) return refresh
      const start = () => {
        this.refreshes.delete(key)
        return this.run(key, work, generation)
      }
      const next = existing.then(start, start)
      this.refreshes.set(key, next)
      return next
    }
    const request = work().finally(() => {
      if (this.requests.get(key) === request) {
        this.requests.delete(key)
        this.generations.delete(key)
      }
    })
    this.requests.set(key, request)
    this.generations.set(key, generation)
    return request
  }
}

type DirectoryCache = ReadonlyMap<string, DirectoryListing>
interface DirectoryTreeState {
  readonly scopeKey: string
  readonly listings: DirectoryCache
  readonly requests: DirectoryRequestCoordinator
  readonly queue: DirectoryLoadQueue
  /** The targets an explorer shows, by their JSON: a checkout refresh rereads what each of them has cached. */
  readonly shown: Map<string, DirectoryTarget>
}

type DirectoryTreeStateWrite = { readonly path: string; readonly listing: DirectoryListing }
type DirectoryTreeStateAtom = Atom.Writable<DirectoryTreeState, DirectoryTreeStateWrite>

export function createDirectoryTreeStateAtom(scopeKey: string): DirectoryTreeStateAtom {
  const resources = Atom.keepAlive(
    Atom.make(get => {
      const requests = new DirectoryRequestCoordinator()
      const queue = new DirectoryLoadQueue()
      const shown = new Map<string, DirectoryTarget>()
      get.addFinalizer(() => {
        requests.close()
        queue.close()
        shown.clear()
      })
      return { scopeKey, requests, queue, shown }
    }),
  )
  const listings = Atom.keepAlive(Atom.make<DirectoryCache>(new Map()))
  return Atom.keepAlive(
    Atom.writable(
      get => ({ ...get(resources), listings: get(listings) }),
      (context, update) => {
        const state = context.get(listings)
        const previous = state.get(update.path)
        if (previous && sameListing(previous, update.listing)) return
        const nextListings = new Map(state).set(update.path, update.listing)
        const parent = update.path ? `${update.path}/` : ''
        const directories = new Set(
          update.listing.entries.filter(entry => entry.kind === 'directory').map(entry => entry.path),
        )
        for (const cachedPath of nextListings.keys()) {
          if (!cachedPath.startsWith(parent) || cachedPath === update.path) continue
          const childPath = cachedPath.slice(parent.length).split('/')[0]
          if (childPath && !directories.has(parent ? `${parent}${childPath}` : childPath))
            nextListings.delete(cachedPath)
        }
        context.set(listings, nextListings)
      },
    ),
  )
}

function directoryScopeKey(scope: CheckoutScope): string {
  return JSON.stringify([scope.projectId, scope.checkoutId ?? null])
}

function sameListing(left: DirectoryListing, right: DirectoryListing): boolean {
  return (
    left.path === right.path &&
    left.truncated === right.truncated &&
    left.entries.length === right.entries.length &&
    left.entries.every((entry, index) => {
      const next = right.entries[index]
      return (
        next !== undefined &&
        entry.name === next.name &&
        entry.path === next.path &&
        entry.kind === next.kind &&
        entry.ignored === next.ignored &&
        entry.size === next.size
      )
    })
  )
}

function reachableListings(listings: ReadonlyMap<string, DirectoryListing>, root: string): ReadonlySet<string> {
  const reachable = new Set<string>()
  const pending = [root]
  while (pending.length > 0) {
    const path = pending.pop()
    if (path === undefined || reachable.has(path)) continue
    reachable.add(path)
    for (const entry of listings.get(path)?.entries ?? []) {
      if (entry.kind === 'directory') pending.push(entry.path)
    }
  }
  return reachable
}

/** One explorer's tree: a checkout and the folder it is rooted at. */
export interface DirectoryTarget {
  readonly projectId: CheckoutScope['projectId']
  readonly checkoutId: NonNullable<CheckoutScope['checkoutId']> | null
  readonly root: string
}

interface DirectoryStatus {
  readonly pending: number
  readonly error: string | null
}

const IDLE_STATUS: DirectoryStatus = { pending: 0, error: null }

function targetScope(target: DirectoryTarget): CheckoutScope {
  return { projectId: target.projectId, ...(target.checkoutId ? { checkoutId: target.checkoutId } : {}) }
}

/** Reads one folder of a checkout. */
export type DirectoryRead = (
  registry: AtomRegistry.AtomRegistry,
  request: ListEntriesRequest,
) => Promise<DirectoryListing>

/**
 * The directory tree atoms of one runtime: the shared listing cache per checkout, each target's read status, and the
 * atoms an explorer mounts. `read` lists one folder; `factory` carries the Reactivity a checkout refresh goes through.
 */
export function createDirectoryTreeAtoms(factory: Atom.RuntimeFactory, read: DirectoryRead) {
  const directoryTreeStateAtom = Atom.family(createDirectoryTreeStateAtom)

  /** Reads in flight and the last failure for one target. It starts over once no explorer shows the target. */
  const directoryStatusAtom = Atom.family<DirectoryTarget, Atom.Writable<DirectoryStatus>>(() =>
    Atom.make<DirectoryStatus>(IDLE_STATUS),
  )

  /** Reads one folder into the shared cache unless it is cached or already being read; `force` reads it again. */
  function loadDirectory(
    registry: AtomRegistry.AtomRegistry,
    target: DirectoryTarget,
    path: string,
    force = false,
    generation?: number | symbol,
  ): Promise<void> {
    const stateAtom = directoryTreeStateAtom(directoryScopeKey(targetScope(target)))
    const statusAtom = directoryStatusAtom(target)
    const { requests, queue, listings } = registry.get(stateAtom)
    const shared = requests.get(path)
    if (shared && !force) return shared
    if (!force && listings.has(path)) return Promise.resolve()
    registry.update(statusAtom, status => ({ ...status, pending: status.pending + 1 }))
    const request = requests.run(
      path,
      () =>
        queue.run(async () => {
          try {
            const listing = await read(registry, { ...targetScope(target), path, includeIgnored: true })
            if (requests.isClosed()) return
            registry.set(stateAtom, { path, listing })
            registry.update(statusAtom, status => ({ ...status, error: null }))
          } catch (cause) {
            registry.update(statusAtom, status => ({
              ...status,
              error: cause instanceof Error ? cause.message : 'Could not load files.',
            }))
          }
        }),
      generation,
    )
    void request.finally(() => {
      registry.update(statusAtom, status => ({ ...status, pending: Math.max(0, status.pending - 1) }))
    })
    return request
  }

  /** Reads every cached folder reachable from the root again, and the root itself when it is not cached. */
  function refreshDirectories(
    registry: AtomRegistry.AtomRegistry,
    target: DirectoryTarget,
    generation: number | symbol,
  ): void {
    const { listings } = registry.get(directoryTreeStateAtom(directoryScopeKey(targetScope(target))))
    for (const path of reachableListings(listings, target.root)) {
      if (listings.has(path)) void loadDirectory(registry, target, path, true, generation)
    }
    if (!listings.has(target.root)) void loadDirectory(registry, target, target.root, true, generation)
  }

  /** While mounted, reads the target's root folder whenever the cache does not hold it. */
  const rootListingAtom = Atom.family((target: DirectoryTarget) =>
    Atom.readable(get => {
      const { listings } = get(directoryTreeStateAtom(directoryScopeKey(targetScope(target))))
      if (!listings.has(target.root)) void loadDirectory(get.registry, target, target.root)
      return null
    }),
  )

  /** While mounted, lists the target among the shown ones of its checkout. */
  const shownTargetAtom = Atom.family((target: DirectoryTarget) =>
    Atom.readable(get => {
      const { shown } = get.once(directoryTreeStateAtom(directoryScopeKey(targetScope(target))))
      const key = JSON.stringify(target)
      shown.set(key, target)
      get.addFinalizer(() => shown.delete(key))
      return null
    }),
  )

  /**
   * While mounted, each refresh of the checkout (its key or the shared key) rereads what every shown target has
   * cached, as one generation, so explorers of the same checkout share the reads. Mounting refreshes nothing: a tree
   * shown for the first time keeps its cached folders.
   */
  const checkoutDirectoryRefreshAtom = Atom.family((checkoutKey: string) =>
    factory.withReactivity([CHECKOUT_INSPECTION_KEY, checkoutKey])(
      Atom.readable(get => {
        if (Option.isSome(get.self<true>())) {
          const { shown } = get.once(directoryTreeStateAtom(directoryScopeKey(parseCheckoutInspectionKey(checkoutKey))))
          const generation = Symbol('checkout-refresh')
          for (const target of [...shown.values()]) refreshDirectories(get.registry, target, generation)
        }
        return true as const
      }),
    ),
  )

  return {
    directoryTreeStateAtom,
    directoryStatusAtom,
    loadDirectory,
    refreshDirectories,
    rootListingAtom,
    shownTargetAtom,
    checkoutDirectoryRefreshAtom,
  }
}

const {
  directoryTreeStateAtom,
  directoryStatusAtom,
  loadDirectory,
  refreshDirectories,
  rootListingAtom,
  shownTargetAtom,
  checkoutDirectoryRefreshAtom,
} = createDirectoryTreeAtoms(windowRuntime, (registry, request) =>
  runWorkspaceOperation(registry, checkoutListEntriesAtom, request),
)

/** Lazy listings retain loaded folders and refresh them without blanking the explorer. */
export function useDirectoryTree(scope: CheckoutScope, root: string) {
  const registry = useContext(RegistryContext)
  const target: DirectoryTarget = { projectId: scope.projectId, checkoutId: scope.checkoutId ?? null, root }
  const cacheState = useAtomValue(directoryTreeStateAtom(directoryScopeKey(scope)))
  const status = useAtomValue(directoryStatusAtom(target))
  useAtomMount(rootListingAtom(target))
  useAtomMount(shownTargetAtom(target))
  useAtomMount(checkoutDirectoryRefreshAtom(checkoutInspectionKey(scope)))
  const { projectId, checkoutId } = target
  const load = useCallback(
    (path: string, force = false, generation?: number | symbol): Promise<void> =>
      loadDirectory(registry, { projectId, checkoutId, root }, path, force, generation),
    [registry, projectId, checkoutId, root],
  )
  return {
    listings: cacheState.listings,
    load,
    refresh: () => refreshDirectories(registry, { projectId, checkoutId, root }, Symbol()),
    error: status.error,
    pending: status.pending > 0,
  }
}
