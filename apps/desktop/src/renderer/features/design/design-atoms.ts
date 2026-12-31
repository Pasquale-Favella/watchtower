import { type applyDesignRequestSchema, DesignRpcError } from '@watchtower/shared/rpc/design'
import type { DesignId, DesignScreenId } from '@watchtower/shared/schemas/design'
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
