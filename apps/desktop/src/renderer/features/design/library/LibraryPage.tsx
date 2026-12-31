import type { Project } from '@watchtower/shared/schemas/workspace'
import { useRef } from 'react'

import { RemoteBoundary } from '@/renderer/components/blocks/RemoteBoundary'
import { ProjectAvatar } from '@/renderer/features/workspace/public-ui'

import { DesignHeader } from '../DesignHeader'
import { ComponentGrid } from './ComponentGrid'
import { TokensPanel } from './TokensPanel'
import { UpdateScreens } from './UpdateScreens'
import { useLibrary, useRetryLibrary, useTokenHistoryKeys } from './use-library'

/** What the designs of a Project share. */
export function LibraryPage({ project }: { readonly project: Project }) {
  const library = useLibrary(project.id)
  const retry = useRetryLibrary(project.id)
  const page = useRef<HTMLDivElement>(null)
  useTokenHistoryKeys(project.id)
  return (
    <>
      <DesignHeader>
        <ProjectAvatar projectId={project.id} name={project.name} />
        <h1 className="min-w-0 flex-1 truncate font-medium">Components and tokens</h1>
      </DesignHeader>
      <RemoteBoundary remote={library} onRetry={retry} loadingLabel="Loading components and tokens…">
        {data => (
          <div className="flex min-h-0 flex-1">
            <div ref={page} tabIndex={-1} className="flex min-w-0 flex-1 flex-col overflow-y-auto outline-none">
              <UpdateScreens library={data} page={page} />
              <ComponentGrid library={data} onDeleted={() => page.current?.focus()} />
            </div>
            <TokensPanel library={data} />
          </div>
        )}
      </RemoteBoundary>
    </>
  )
}
