import { isHiddenProject } from '@watchtower/shared/schemas/workspace'
import * as Effect from 'effect/Effect'

import type { OpenTargetProject } from '../../domain/chats/open-target.js'
import type { WorkspaceStore } from '../../ports/workspace-store.js'

const PROJECT_SCAN_MAX = 500

/** Archived projects are included so a refusal can say why. */
export const listOpenTargetProjects = Effect.fn('listOpenTargetProjects')(function* (
  store: Pick<WorkspaceStore['Service'], 'listProjects'>,
) {
  const projects: Array<OpenTargetProject> = []
  let cursor: string | undefined
  do {
    const page = yield* store.listProjects({ limit: 50, ...(cursor ? { afterId: cursor } : {}) })
    for (const project of page.items) if (!isHiddenProject(project)) projects.push(project)
    cursor = page.nextAfterId ?? undefined
  } while (cursor && projects.length < PROJECT_SCAN_MAX)
  return projects
})
