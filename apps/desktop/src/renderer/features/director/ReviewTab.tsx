import type { DirectorOverview } from '@watchtower/shared/schemas/director'

import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/renderer/components/ui/empty'

import { useDirectorProject } from './director-hooks.js'
import { NothingInProject, ProjectFilter } from './ProjectFilter.js'
import { approvalRecord, inProject, projectChoices } from './proposal-view.js'
import { ProposalCard } from './ProposalCard.js'

export function ReviewTab({ overview: { waiting, recent } }: { readonly overview: DirectorOverview }) {
  const [project] = useDirectorProject()
  const shown = inProject(waiting, project)
  const record = approvalRecord(recent)
  if (waiting.length === 0)
    return (
      <>
        <Empty>
          <EmptyHeader>
            <EmptyTitle>Nothing to review</EmptyTitle>
            <EmptyDescription>Replies Director drafts for your stopped chats wait here for you.</EmptyDescription>
          </EmptyHeader>
        </Empty>
        <Record text={record} />
      </>
    )
  const choices = projectChoices(
    waiting.map(proposal => proposal.projectId),
    project,
    waiting,
  )
  return (
    <>
      {choices.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <ProjectFilter choices={choices} />
          <p role="status" className="text-muted-foreground ml-auto text-xs tabular-nums">
            {shown.length > 0 && shown.length < waiting.length && `${shown.length} of ${waiting.length} waiting`}
          </p>
        </div>
      )}
      {shown.map(proposal => (
        <ProposalCard key={proposal.id} proposal={proposal} />
      ))}
      {shown.length === 0 && project !== null && (
        <NothingInProject projectId={project} title="Nothing to review">
          {waiting.length === 1
            ? 'One reply waits in another project.'
            : `${waiting.length} replies wait in other projects.`}
        </NothingInProject>
      )}
      <Record text={record} />
    </>
  )
}

function Record({ text }: { readonly text: string | null }) {
  return text && <p className="text-muted-foreground text-center text-xs">{text}</p>
}
