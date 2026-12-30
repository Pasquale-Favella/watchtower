import { ProjectAvatar } from '@/renderer/components/blocks/ProjectAvatar'

import { useProjectName } from './use-all-projects.js'

export function ProjectLabel({ projectId }: { readonly projectId: string }) {
  const name = useProjectName(projectId)
  return (
    <span className="text-muted-foreground inline-flex min-w-0 shrink items-center gap-1.5 text-xs">
      <ProjectAvatar projectId={projectId} name={name} />
      <span className="truncate">{name}</span>
    </span>
  )
}
