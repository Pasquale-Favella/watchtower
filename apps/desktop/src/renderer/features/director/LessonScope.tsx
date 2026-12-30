import type { DirectorLessonScope } from '@watchtower/shared/schemas/director'

import { ProjectLabel } from '@/renderer/features/workspace/public-ui'

export function LessonScope({ scope }: { readonly scope: DirectorLessonScope }) {
  if (scope._tag === 'project') return <ProjectLabel projectId={scope.projectId} />
  return (
    <span className="text-muted-foreground shrink-0 text-xs">{scope._tag === 'chat' ? 'One chat' : 'Everywhere'}</span>
  )
}
