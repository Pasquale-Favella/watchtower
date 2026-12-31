import {
  type applyDesignLibraryRequestSchema,
  type applyDesignRequestSchema,
  DesignRpcError,
} from '@watchtower/shared/rpc/design'
import type { DesignId, DesignScreenId } from '@watchtower/shared/schemas/design'
import {
  componentMark,
  type DesignComponentContent,
  designComponentIdSchema,
  type DesignComponentRef,
  type DesignLibrary,
  type DesignLibraryUse,
  type DesignTokenSet,
} from '@watchtower/shared/schemas/design-library'
import { isHiddenProject, type Project, type ProjectId } from '@watchtower/shared/schemas/workspace'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import * as Reactivity from 'effect/reactivity/Reactivity'

import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'
import { type RoleConnectionReadiness, runRoleLifecycle } from '@/renderer/platform/lib/rpc-events.js'
import { runtime } from '@/renderer/platform/renderer-runtime.js'

import { type DesignNavigation, designNavigationAtom } from './design-navigation-atoms.js'
import { guardedHtml } from './editor/document.js'
import { readContents, refsOfHtml } from './library/component-contents.js'
import { componentPage } from './library/component-page.js'
import {
  isOutdated,
  type OutdatedScreen,
  outlined,
  readOutdated,
  readUpdated,
  updateScreens,
} from './library/outdated-screens.js'

export const designRuntime = ApplicationClient.runtime.factory(get =>
  Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer),
)

/** The Projects a design can belong to. Read again each time the Design vertical opens. */
export const designProjectsAtom = designRuntime.atom(
  Effect.gen(function* () {
    const rpc = yield* ApplicationClient
    const projects: Project[] = []
    let afterId: string | undefined
    do {
      const page = yield* rpc('workspace:listProjects', { options: { limit: 50, ...(afterId ? { afterId } : {}) } })
      projects.push(
        ...page.items.filter(project => !project.isScratch && !project.archivedAt && !isHiddenProject(project)),
      )
      afterId = page.nextAfterId ?? undefined
    } while (afterId)
    return projects
  }),
)

const ALL_DESIGNS = 'designs'
const projectKey = (projectId: ProjectId) => `designs:${projectId}`
const designKey = (designId: DesignId) => `design:${designId}`

export const designListAtom = Atom.family((projectId: ProjectId) =>
  ApplicationClient.query(
    'design:list',
    { projectId },
    { serializationKey: projectKey(projectId), reactivityKeys: [ALL_DESIGNS, projectKey(projectId)] },
  ),
)

export const designAtom = Atom.family((designId: DesignId) =>
  ApplicationClient.query(
    'design:read',
    { designId },
    { serializationKey: designKey(designId), reactivityKeys: [ALL_DESIGNS, designKey(designId)] },
  ),
)

/** A remembered design that was deleted meanwhile shows its Project's library. */
export const shownNavigationAtom = Atom.make((get): DesignNavigation => {
  const navigation = get(designNavigationAtom)
  if (navigation.designId === null) return navigation
  const error = Option.getOrNull(AsyncResult.error(get(designAtom(navigation.designId))))
  return error instanceof DesignRpcError && error.code === 'not-found'
    ? { ...navigation, designId: null, pageId: null }
    : navigation
})

export const designLibraryAtom = Atom.family((projectId: ProjectId) =>
  ApplicationClient.query(
    'design:library',
    { projectId },
    { serializationKey: `design-library:${projectId}`, reactivityKeys: [ALL_DESIGNS, projectKey(projectId)] },
  ),
)

export interface TokenStep {
  readonly before: DesignTokenSet
  readonly after: DesignTokenSet
}

/** What the user did to the tokens since the app opened, the last step at the end. */
export const tokenHistoryAtom = Atom.family((projectId: ProjectId) =>
  Atom.make<{ readonly undo: readonly TokenStep[]; readonly redo: readonly TokenStep[] }>({ undo: [], redo: [] }).pipe(
    Atom.keepAlive,
    Atom.withLabel(`design-token-history:${projectId}`),
  ),
)

/** Null until both the design and its Project's library were read. */
export const libraryOfDesignAtom = Atom.family((designId: DesignId) =>
  Atom.make((get): DesignLibrary | null => {
    const view = Option.getOrNull(AsyncResult.value(get(designAtom(designId))))
    return view && Option.getOrNull(AsyncResult.value(get(designLibraryAtom(view.design.projectId))))
  }),
)

export const screenVersionsAtom = Atom.family(
  (key: { readonly designId: DesignId; readonly screenId: DesignScreenId }) =>
    ApplicationClient.query(
      'design:versions',
      { screenId: key.screenId },
      {
        serializationKey: `design-versions:${key.screenId}`,
        reactivityKeys: [ALL_DESIGNS, designKey(key.designId)],
      },
    ),
)

const changesRuntime = runtime(get => Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer))
const changesReadinessAtom = Atom.keepAlive(Atom.make<RoleConnectionReadiness>('inactive'))

/** The only thing that refreshes a design after a write, whoever wrote it. */
export const designChangesAtom = changesRuntime.atom(get =>
  runRoleLifecycle(get, {
    readinessAtom: changesReadinessAtom,
    events: () => Effect.map(ApplicationClient, rpc => rpc('design:changes', undefined)),
    apply: ({ projectId, designId }) =>
      Effect.as(
        Reactivity.invalidate(
          projectId === null || designId === null ? [ALL_DESIGNS] : [projectKey(projectId), designKey(designId)],
        ),
        true,
      ),
  }),
)

export const createDesignAtom = () =>
  designRuntime.fn<{ readonly projectId: ProjectId; readonly name: string }>()(request =>
    Effect.flatMap(ApplicationClient, rpc => rpc('design:create', request)),
  )

export const drawFirstAtom = () =>
  designRuntime.fn<{ readonly designId: DesignId; readonly screenIds: readonly DesignScreenId[] }>()(request =>
    Effect.flatMap(ApplicationClient, rpc => rpc('design:drawFirst', request)),
  )

export const applyDesignAtom = () =>
  designRuntime.fn<typeof applyDesignRequestSchema.Type>()(request =>
    Effect.flatMap(ApplicationClient, rpc => rpc('design:apply', request)),
  )

export const deleteDesignAtom = () =>
  designRuntime.fn<{ readonly designId: DesignId }>()(request =>
    Effect.flatMap(ApplicationClient, rpc => rpc('design:delete', request)),
  )

/** Changes the tokens as they are when it runs, so changes that follow each other quickly all count. Tells what they were. */
export const changeTokensAtom = () =>
  designRuntime.fn<{
    readonly projectId: ProjectId
    readonly change: (tokens: DesignTokenSet) => DesignTokenSet
  }>()(({ projectId, change }) =>
    Effect.gen(function* () {
      const rpc = yield* ApplicationClient
      const current = yield* rpc('design:library', { projectId })
      const { tokens } = current
      const next = change(tokens)
      if (next === tokens) return { before: tokens, library: current }
      const operation = { _tag: 'writeTokens', baseRevision: current.tokenRevision, tokens: next } as const
      return { before: tokens, library: yield* rpc('design:applyLibrary', { projectId, operations: [operation] }) }
    }).pipe(
      // The client refuses a request that breaks a rule of the schema with a defect.
      Effect.catchDefect(() => Effect.fail(DesignRpcError.of('invalid-request'))),
      Effect.retry({ times: 3, while: cause => cause instanceof DesignRpcError && cause.code === 'conflict' }),
    ),
  )

export const addFileAtom = () =>
  designRuntime.fn<{ readonly data: string }>()(request =>
    Effect.flatMap(ApplicationClient, rpc => rpc('design:addFile', request)),
  )

/** A revision never changes, so it is read once. */
export const componentContentAtom = Atom.family((mark: string) => {
  const [componentId = '', revision] = mark.split(':')
  const ref = { componentId: designComponentIdSchema.make(componentId), revision: Number(revision) }
  return ApplicationClient.query('design:component', ref, { serializationKey: `design-component:${mark}` })
})

/** What a component looks like on its own, as a page. Null until everything in it was read. */
export const componentPageAtom = Atom.family(
  ({ projectId, mark }: { readonly projectId: ProjectId; readonly mark: string }) =>
    Atom.make((get): string | null => {
      const library = Option.getOrNull(AsyncResult.value(get(designLibraryAtom(projectId))))
      const contents = new Map<string, DesignComponentContent>()
      const waiting = [mark]
      for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
        if (contents.has(next)) continue
        const content = Option.getOrNull(AsyncResult.value(get(componentContentAtom(next))))
        if (!content) return null
        contents.set(next, content)
        waiting.push(...refsOfHtml(content.html).map(componentMark))
      }
      return library && guardedHtml(componentPage(mark, contents, library.tokens), library.screensUrl)
    }),
)

/** With all that they hold; and the newest revisions too when `library` is given. */
export const readComponentsAtom = () =>
  designRuntime.fn<{ readonly refs: readonly DesignComponentRef[]; readonly library?: DesignLibrary }>()(
    ({ refs, library }) => readContents(refs, library ? { library } : {}),
  )

export const applyLibraryAtom = () =>
  designRuntime.fn<typeof applyDesignLibraryRequestSchema.Type>()(request =>
    Effect.flatMap(ApplicationClient, rpc => rpc('design:applyLibrary', request)).pipe(
      Effect.catchDefect(() => Effect.fail(DesignRpcError.of('invalid-request'))),
    ),
  )

const libraryUsesAtom = Atom.family((projectId: ProjectId) =>
  ApplicationClient.query(
    'design:libraryUses',
    { projectId },
    { serializationKey: `design-uses:${projectId}`, reactivityKeys: [ALL_DESIGNS, projectKey(projectId)] },
  ),
)

const outdatedUsesAtom = Atom.family((projectId: ProjectId) =>
  Atom.make((get): readonly DesignLibraryUse[] => {
    const library = Option.getOrNull(AsyncResult.value(get(designLibraryAtom(projectId))))
    const uses = Option.getOrNull(AsyncResult.value(get(libraryUsesAtom(projectId))))
    return library && uses ? uses.filter(use => isOutdated(library, use)) : []
  }),
)

/** How many screens, and in how many designs, show something the library has changed since. */
export const outdatedCountAtom = Atom.family((projectId: ProjectId) =>
  Atom.make(get => {
    const uses = get(outdatedUsesAtom(projectId))
    return {
      screens: new Set(uses.map(({ screenId }) => screenId)).size,
      designs: new Set(uses.map(({ designId }) => designId)).size,
    }
  }),
)

/** How many screens an update still has to write. Null while none runs. */
export const screensLeftAtom = Atom.make<number | null>(null)

export const reviewingAtom = Atom.make(false)

/** Stays as it is during an update, which would have it read again for every screen. */
const listedUsesAtom = Atom.family((projectId: ProjectId) =>
  Atom.make((get): readonly DesignLibraryUse[] => {
    const isUpdating = get(screensLeftAtom) !== null
    const shown = isUpdating ? Option.getOrNull(get.self<readonly DesignLibraryUse[]>()) : null
    return shown ?? get(outdatedUsesAtom(projectId))
  }),
)

export const outdatedScreensAtom = Atom.family((projectId: ProjectId) =>
  designRuntime.atom(get => readOutdated(get(listedUsesAtom(projectId)))),
)

/** Stays as it is during an update, for the difference that shows meanwhile. */
const comparedLibraryAtom = Atom.family((projectId: ProjectId) =>
  Atom.make(get => {
    const library = designLibraryAtom(projectId)
    const shown = get(screensLeftAtom) === null ? null : Option.getOrNull(get.self<Atom.Type<typeof library>>())
    return shown ?? get(library)
  }),
)

/** Before and after an update, as pages. */
export const updatedScreenAtom = Atom.family(
  (key: { readonly projectId: ProjectId; readonly screenId: DesignScreenId; readonly version: number }) =>
    designRuntime.atom(get =>
      Effect.gen(function* () {
        const library = yield* get.result(comparedLibraryAtom(key.projectId))
        const { before, after, changed } = yield* readUpdated(library, { id: key.screenId, version: key.version })
        const shown = (html: string) => guardedHtml(outlined(html, changed), library.screensUrl)
        return { before: shown(before), after: shown(after) }
      }),
    ),
)

/** Succeeds with the number of screens that could not be updated. */
export const updateScreensAtom = () =>
  designRuntime.fn<{
    readonly library: DesignLibrary
    readonly screens: readonly OutdatedScreen[]
    readonly onDone: () => void
  }>()(({ library, screens, onDone }) => updateScreens(library, screens, onDone))
