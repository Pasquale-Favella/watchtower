import type { ProjectId } from '@watchtower/shared/schemas/workspace'

import { Button } from '@/renderer/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/renderer/components/ui/empty'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { useProjectName } from '@/renderer/features/workspace/public'
import { ProjectLabel } from '@/renderer/features/workspace/public-ui'

import { useDirectorProject } from './director-hooks.js'
import type { ProjectChoice } from './proposal-view.js'

export function ProjectFilter({ choices }: { readonly choices: ReadonlyArray<ProjectChoice> }) {
  const [project, setProject] = useDirectorProject()
  const total = choices.reduce((sum, { count = 0 }) => sum + count, 0)
  return (
    <Select value={project} onValueChange={setProject}>
      <SelectTrigger size="sm" aria-label="Project" className="max-w-56 text-xs">
        <SelectValue>{project === null ? 'All projects' : <ProjectLabel projectId={project} />}</SelectValue>
      </SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false} className="w-64">
        <SelectItem value={null} label="All projects">
          <span className="flex-1 text-xs">All projects</span>
          {total > 0 && <ItemCount value={total} />}
        </SelectItem>
        {choices.map(choice => (
          <ProjectItem key={choice.projectId} {...choice} />
        ))}
      </SelectContent>
    </Select>
  )
}

function ProjectItem({ projectId, count }: ProjectChoice) {
  // Typing finds the name, without the letter of the avatar.
  const name = useProjectName(projectId)
  return (
    <SelectItem value={projectId} label={name}>
      <span className="flex min-w-0 flex-1">
        <ProjectLabel projectId={projectId} />
      </span>
      {count !== undefined && <ItemCount value={count} />}
    </SelectItem>
  )
}

function ItemCount({ value }: { readonly value: number }) {
  return <span className="text-muted-foreground text-xs tabular-nums">{value}</span>
}

/** Says that the filter hides the rest, so an empty list is not mistaken for the whole. */
export function NothingInProject({
  projectId,
  title,
  children,
}: {
  readonly projectId: ProjectId
  readonly title: string
  readonly children: string
}) {
  const [, setProject] = useDirectorProject()
  const name = useProjectName(projectId)
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          {title} in {name}
        </EmptyTitle>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" size="sm" onClick={() => setProject(null)}>
          Show all projects
        </Button>
      </EmptyContent>
    </Empty>
  )
}
