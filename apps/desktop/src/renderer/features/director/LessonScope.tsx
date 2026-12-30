import type { DirectorLessonScope } from '@watchtower/shared/schemas/director'

import { ProjectAvatar } from '@/renderer/features/workspace/public-ui'

import { useDirectorProjectName } from './director-hooks.js'

export function ProjectLabel({ projectId }: { readonly projectId: string }) {
  const name = useDirectorProjectName(projectId) ?? 'Unknown project'
  return (
    <span className="text-muted-foreground inline-flex min-w-0 shrink items-center gap-1.5 text-xs">
      <ProjectAvatar projectId={projectId} name={name} />
      <span className="truncate">{name}</span>
    </span>
  )
}

export function LessonScope({ scope }: { readonly scope: DirectorLessonScope }) {
  if (scope._tag === 'project') return <ProjectLabel projectId={scope.projectId} />
  return (
    <span className="text-muted-foreground shrink-0 text-xs">{scope._tag === 'chat' ? 'One chat' : 'Everywhere'}</span>
  )
}
