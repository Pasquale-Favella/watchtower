import type { DesignId, DesignSummary } from '@watchtower/shared/schemas/design'
import type { Project } from '@watchtower/shared/schemas/workspace'
import { ChevronDown, Component, Frame, Plus, Search } from 'lucide-react'
import { useState } from 'react'

import { RemoteBoundary } from '@/renderer/components/blocks/RemoteBoundary'
import { Button } from '@/renderer/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/renderer/components/ui/collapsible'
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarInput,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/renderer/components/ui/sidebar'
import { ProjectAvatar } from '@/renderer/features/workspace/public-ui'
import { cn } from '@/renderer/platform/lib/utils'

import { designStatus, screenCountLabel, STATUS_LABEL } from './design-text'
import {
  useDesignCommands,
  useDesignList,
  useDesignNavigation,
  useDesignProjects,
  useRetryDesignList,
  useRetryDesignProjects,
} from './use-designs'

export function DesignSidebar() {
  const { setOpen, setOpenMobile } = useSidebar()
  const projects = useDesignProjects()
  const retry = useRetryDesignProjects()
  const [search, setSearch] = useState('')

  return (
    <SidebarGroup className="min-h-0 flex-1">
      <SidebarGroupContent className="flex min-h-0 flex-1 flex-col">
        <SidebarMenu className="hidden group-data-[collapsible=icon]:flex">
          <SidebarMenuItem>
            <SidebarMenuButton tooltip="Designs" aria-label="Open design navigation" onClick={() => setOpen(true)}>
              <Frame />
              <span>Designs</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <nav aria-label="Designs" className="flex min-h-0 flex-1 flex-col gap-2 group-data-[collapsible=icon]:hidden">
          <div className="relative">
            <Search
              aria-hidden
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2"
            />
            <SidebarInput
              aria-label="Search designs"
              placeholder="Search designs"
              className="pl-7"
              value={search}
              onChange={event => setSearch(event.target.value)}
            />
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
            <RemoteBoundary remote={projects} onRetry={retry} loadingLabel="Loading projects…">
              {items =>
                items.map(project => (
                  <ProjectDesigns
                    key={project.id}
                    project={project}
                    search={search.trim().toLocaleLowerCase()}
                    onNavigate={() => setOpenMobile(false)}
                  />
                ))
              }
            </RemoteBoundary>
          </div>
        </nav>
      </SidebarGroupContent>
    </SidebarGroup>
  )
}

function ProjectDesigns({
  project,
  search,
  onNavigate,
}: {
  readonly project: Project
  readonly search: string
  readonly onNavigate: () => void
}) {
  const { navigation, openDesign, openDesigns, openShared } = useDesignNavigation()
  const { create, creating } = useDesignCommands()
  const list = useDesignList(project.id)
  const retry = useRetryDesignList(project.id)
  const isHere = navigation.projectId === project.id && navigation.designId === null

  return (
    <Collapsible defaultOpen>
      <div className="group/project flex items-center gap-1 pr-1">
        <button
          type="button"
          aria-current={isHere && !navigation.shared ? 'page' : undefined}
          className="text-muted-foreground hover:text-foreground aria-[current=page]:text-foreground focus-visible:ring-ring flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left text-xs focus-visible:ring-2"
          onClick={() => {
            openDesigns(project.id)
            onNavigate()
          }}
        >
          <ProjectAvatar projectId={project.id} name={project.name} />
          <span className="truncate">{project.name}</span>
        </button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`New design in ${project.name}`}
          disabled={creating}
          className="opacity-0 group-focus-within/project:opacity-100 group-hover/project:opacity-100"
          onClick={() => {
            void create(project.id)
            onNavigate()
          }}
        >
          <Plus />
        </Button>
        <CollapsibleTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="aria-expanded:bg-transparent"
              aria-label={`Show designs of ${project.name}`}
            />
          }
        >
          <ChevronDown className="transition-transform not-in-data-[panel-open]:-rotate-90 in-data-[panel-open]:rotate-0" />
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <RemoteBoundary remote={list} onRetry={retry} loadingLabel="Loading designs…">
          {({ designs }) => (
            <DesignRows
              designs={designs.filter(design => design.name.toLocaleLowerCase().includes(search))}
              selectedId={navigation.designId}
              onOpen={designId => {
                openDesign(project.id, designId)
                onNavigate()
              }}
            />
          )}
        </RemoteBoundary>
        <button
          type="button"
          aria-current={isHere && navigation.shared ? 'page' : undefined}
          className="text-muted-foreground hover:bg-sidebar-accent hover:text-foreground aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-foreground focus-visible:ring-ring flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-inset"
          onClick={() => {
            openShared(project.id)
            onNavigate()
          }}
        >
          <Component aria-hidden className="size-3.5 shrink-0" />
          Components and tokens
        </button>
      </CollapsibleContent>
    </Collapsible>
  )
}

function DesignRows({
  designs,
  selectedId,
  onOpen,
}: {
  readonly designs: readonly DesignSummary[]
  readonly selectedId: DesignId | null
  readonly onOpen: (designId: DesignId) => void
}) {
  if (designs.length === 0) return <p className="text-muted-foreground/70 px-2 py-1 text-xs">No designs</p>
  return (
    <ul>
      {designs.map(design => (
        <li key={design.id}>
          <button
            type="button"
            aria-current={design.id === selectedId ? 'page' : undefined}
            className={cn(
              'hover:bg-sidebar-accent focus-visible:ring-ring w-full rounded-md px-2 py-1.5 text-left focus-visible:ring-2',
              design.id === selectedId && 'bg-sidebar-accent',
            )}
            onClick={() => onOpen(design.id)}
          >
            <span className="block truncate text-[13px]">{design.name}</span>
            <span className="text-muted-foreground block truncate text-xs">
              {screenCountLabel(design.screenCount)}, {STATUS_LABEL[designStatus(design)].toLocaleLowerCase()}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}
