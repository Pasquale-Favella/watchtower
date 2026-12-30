import type { DesignScreen, DesignSummary } from '@watchtower/shared/schemas/design'
import type { Project } from '@watchtower/shared/schemas/workspace'
import { Frame, Plus } from 'lucide-react'
import { useState } from 'react'

import { RemoteBoundary } from '@/renderer/components/blocks/RemoteBoundary'
import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Button } from '@/renderer/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/renderer/components/ui/empty'
import { ProjectAvatar } from '@/renderer/features/workspace/public-ui'
import { useTick } from '@/renderer/platform/hooks/use-tick'

import {
  DESIGN_FILTERS,
  type DesignFilter,
  designStatus,
  editedLabel,
  isDesignFilter,
  matchesFilter,
  screenCountLabel,
} from './design-text'
import { DesignHeader } from './DesignHeader'
import { ScreenFrame, ScreenImage } from './ScreenFrame'
import { StatusBadge } from './StatusBadge'
import { useDesignCommands, useDesignList, useDesignNavigation, useRetryDesignList } from './use-designs'

export function DesignLibrary({ project }: { readonly project: Project }) {
  const { create, creating } = useDesignCommands()
  const { openDesign } = useDesignNavigation()
  const list = useDesignList(project.id)
  const retry = useRetryDesignList(project.id)
  const [filter, setFilter] = useState<DesignFilter>('all')
  const nowMs = useTick(60_000)
  const newDesign = (
    <Button type="button" variant="outline" size="sm" disabled={creating} onClick={() => void create(project.id)}>
      <Plus data-icon="inline-start" />
      New design
    </Button>
  )

  return (
    <>
      <DesignHeader>
        <ProjectAvatar projectId={project.id} name={project.name} />
        <h1 className="min-w-0 flex-1 truncate font-medium">{project.name}</h1>
        {newDesign}
      </DesignHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <RemoteBoundary remote={list} onRetry={retry} loadingLabel="Loading designs…">
          {({ designs, screensUrl }) => {
            if (designs.length === 0) return <NoDesigns action={newDesign} />
            const shown = designs.filter(design => matchesFilter(design, filter))
            return (
              <section aria-label="Designs" className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-6 py-8">
                <div className="flex items-center justify-between gap-4">
                  <h2 className="text-sm font-medium">Designs</h2>
                  <SegTabs
                    aria-label="Filter designs"
                    options={DESIGN_FILTERS}
                    value={filter}
                    onChange={value => {
                      if (isDesignFilter(value)) setFilter(value)
                    }}
                  />
                </div>
                {shown.length === 0 ? (
                  <p className="text-muted-foreground py-12 text-center text-sm">No designs match this filter.</p>
                ) : (
                  <ul className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-x-5 gap-y-7">
                    {shown.map(design => (
                      <DesignCard
                        key={design.id}
                        design={design}
                        screensUrl={screensUrl}
                        nowMs={nowMs}
                        onOpen={() => openDesign(project.id, design.id)}
                      />
                    ))}
                  </ul>
                )}
              </section>
            )
          }}
        </RemoteBoundary>
      </div>
    </>
  )
}

function NoDesigns({ action }: { readonly action: React.ReactNode }) {
  return (
    <Empty className="h-full">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Frame />
        </EmptyMedia>
        <EmptyTitle>No designs yet</EmptyTitle>
        <EmptyDescription>Start one, then add blank screens or import HTML files.</EmptyDescription>
      </EmptyHeader>
      {action}
    </Empty>
  )
}

function DesignCard({
  design,
  screensUrl,
  nowMs,
  onOpen,
}: {
  readonly design: DesignSummary
  readonly screensUrl: string
  readonly nowMs: number
  readonly onOpen: () => void
}) {
  return (
    <li className="[contain-intrinsic-size:260px_220px] [content-visibility:auto]">
      <button
        type="button"
        className="group/card focus-visible:ring-ring block w-full rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-inset"
        onClick={onOpen}
      >
        <DesignCover screens={design.cover} screensUrl={screensUrl} />
        <span className="mt-2.5 flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium">{design.name}</span>
          <StatusBadge status={designStatus(design)} />
        </span>
        <span className="text-muted-foreground mt-0.5 block truncate text-xs">
          {screenCountLabel(design.screenCount)}, edited {editedLabel(design.updatedAt, nowMs)}
        </span>
      </button>
    </li>
  )
}

const COVER = { width: 260, height: 170, top: 18, gap: 10 }

/** Phones stand side by side; a wide screen fills the cover alone. */
function DesignCover({
  screens,
  screensUrl,
}: {
  readonly screens: readonly DesignScreen[]
  readonly screensUrl: string
}) {
  const first = screens[0]
  const wide = first !== undefined && first.width > first.height
  const shown = wide ? [first] : screens
  const scale = first ? (wide ? COVER.width * 0.86 : COVER.width * 0.28) / first.width : 1
  return (
    <span
      aria-hidden
      className="bg-muted/60 group-hover/card:border-foreground/25 flex w-full justify-center-safe overflow-hidden rounded-xl border transition-colors"
      style={{ height: COVER.height, gap: COVER.gap, paddingTop: COVER.top }}
    >
      {shown.map(screen => (
        <span
          key={screen.id}
          className="block shrink-0 overflow-hidden rounded-t-md shadow-md"
          style={{ width: screen.width * scale, height: screen.height * scale }}
        >
          {screen.thumbnailVersion === screen.version ? (
            <ScreenImage screensUrl={screensUrl} screen={screen} />
          ) : (
            <span className="block origin-top-left" style={{ transform: `scale(${scale})` }}>
              <ScreenFrame screensUrl={screensUrl} screen={screen} version={screen.version} />
            </span>
          )}
        </span>
      ))}
    </span>
  )
}
