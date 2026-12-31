import { FolderPlus } from 'lucide-react'

import { ReadFailure } from '@/renderer/components/blocks/ReadFailure'
import { RemoteBoundary } from '@/renderer/components/blocks/RemoteBoundary'
import { Button } from '@/renderer/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/renderer/components/ui/empty'
import { useAppVerticalStore } from '@/renderer/platform/hooks/use-app-vertical-store'

import { DesignEditor } from './DesignEditor'
import { DesignHeader } from './DesignHeader'
import { DesignLibrary } from './DesignLibrary'
import { LibraryPage } from './library/LibraryPage'
import { useDesignNavigation, useDesignProjects, useRetryDesignProjects } from './use-designs'

export function DesignView() {
  const { navigation } = useDesignNavigation()
  const projects = useDesignProjects()
  const retry = useRetryDesignProjects()

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" aria-label="Design">
      {projects._tag === 'Failed' ? (
        <>
          <DesignHeader />
          <ReadFailure message={projects.error.message} onRetry={retry} />
        </>
      ) : (
        <RemoteBoundary remote={projects} loading={<DesignHeader />}>
          {items => {
            // A remembered Project that is gone falls back to the first one.
            const project = items.find(item => item.id === navigation.projectId)
            if (project && navigation.designId)
              return <DesignEditor key={navigation.designId} project={project} designId={navigation.designId} />
            if (project && navigation.shared) return <LibraryPage key={project.id} project={project} />
            const shown = project ?? items[0]
            return shown ? <DesignLibrary key={shown.id} project={shown} /> : <NoProjects />
          }}
        </RemoteBoundary>
      )}
    </main>
  )
}

function NoProjects() {
  const { switchVertical } = useAppVerticalStore()
  return (
    <>
      <DesignHeader />
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FolderPlus />
          </EmptyMedia>
          <EmptyTitle>Add a project first</EmptyTitle>
          <EmptyDescription>Each design belongs to a project. Add one in Workspace, then come back.</EmptyDescription>
        </EmptyHeader>
        <Button type="button" size="sm" onClick={() => switchVertical('workspace')}>
          Open Workspace
        </Button>
      </Empty>
    </>
  )
}
