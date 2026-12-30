import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceProjectReadPage } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'

import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query.js'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'

import { registerScopedWorkspaceQueries } from '../workspace-atoms.js'

const PROJECTS_PAGE = 50

const listProjects = Effect.gen(function* () {
  const rpc = yield* ApplicationClient
  const projects: Array<WorkspaceProjectReadPage['items'][number]> = []
  let afterId: ProjectId | undefined
  do {
    const page = yield* rpc('workspace:listProjects', { options: { limit: PROJECTS_PAGE, afterId } })
    projects.push(...page.items)
    afterId = page.nextAfterId ?? undefined
  } while (afterId)
  return projects.filter(project => !project.isScratch)
})

export const allProjectsRequest = {}
/** Archived Projects too: a lesson, a proposal or an automation can still name one. */
export const allProjectsSlot = createRpcQuerySlot({
  key: () => 'workspace-all-projects',
  query: () => ApplicationClient.runtime.atom(listProjects),
})

registerScopedWorkspaceQueries([allProjectsSlot])
