import type { DirectorProposalView } from '@watchtower/shared/schemas/director'

import { Button } from '@/renderer/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/renderer/components/ui/empty'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { useProjectName } from '@/renderer/features/workspace/public'
import { ProjectLabel } from '@/renderer/features/workspace/public-ui'

import { useDirectorProject } from './director-hooks.js'
import { projectCounts } from './proposal-view.js'

/** Hidden while there is nothing to choose between. */
export function ProjectFilter({
  proposals,
  shown = proposals,
}: {
  readonly proposals: ReadonlyArray<DirectorProposalView>
  /** The ones the other filters leave, which the numbers count. */
  readonly shown?: ReadonlyArray<DirectorProposalView>
}) {
  const [project, setProject] = useDirectorProject()
  const projects = projectCounts(proposals, shown, project)
  if (projects.length < 2 && project === null) return null
  return (
    <Select value={project} onValueChange={setProject}>
      <SelectTrigger size="sm" aria-label="Project" className="max-w-56 text-xs">
        <SelectValue>{project === null ? 'All projects' : <ProjectLabel projectId={project} />}</SelectValue>
      </SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false} className="w-64">
        <SelectItem value={null}>
          <span className="flex-1 text-xs">All projects</span>
          <ItemCount value={shown.length} />
        </SelectItem>
        {projects.map(({ projectId, count }) => (
          <SelectItem key={projectId} value={projectId}>
            <span className="flex min-w-0 flex-1">
              <ProjectLabel projectId={projectId} />
            </span>
            <ItemCount value={count} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function ItemCount({ value }: { readonly value: number }) {
  return <span className="text-muted-foreground text-xs tabular-nums">{value}</span>
}

/** Says that the filter hides the rest, so an empty list is not mistaken for the whole. */
export function NothingInProject({ title, elsewhere }: { readonly title: string; readonly elsewhere: string }) {
  const [project, setProject] = useDirectorProject()
  const name = useProjectName(project ?? undefined)
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          {title} in {name}
        </EmptyTitle>
        <EmptyDescription>{elsewhere}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" size="sm" onClick={() => setProject(null)}>
          Show all projects
        </Button>
      </EmptyContent>
    </Empty>
  )
}
