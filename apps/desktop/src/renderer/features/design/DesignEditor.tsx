import type { DesignView as DesignData } from '@watchtower/shared/rpc/design'
import type {
  DesignId,
  DesignOperation,
  DesignPageId,
  DesignScreen,
  DesignScreenId,
} from '@watchtower/shared/schemas/design'
import type { Project } from '@watchtower/shared/schemas/workspace'
import { ChevronDown, FileCode2, Monitor, Plus, Smartphone, Tablet } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'

import { ReadFailure } from '@/renderer/components/blocks/ReadFailure'
import { RemoteNotice } from '@/renderer/components/blocks/RemoteBoundary'
import { Button } from '@/renderer/components/ui/button'
import { ContextMenu, ContextMenuTrigger } from '@/renderer/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'
import { ProjectAvatar } from '@/renderer/features/workspace/public-ui'
import { showErrorToast } from '@/renderer/platform/lib/error-toast'

import { DeleteDialog } from './DeleteDialog'
import { type CanvasHandle, DesignCanvas } from './DesignCanvas'
import { DesignHeader } from './DesignHeader'
import type { CanvasPlace } from './editor/canvas-commands'
import { CanvasMenu } from './editor/CanvasMenu'
import { History } from './editor/History'
import { onHistoryKey } from './editor/history-key'
import { Layers } from './editor/Layers'
import { useComponentCommands, useMakingComponent } from './editor/use-components'
import { useEditorActions, useKeepEditor, usePageScreens, usePreview, useSelection } from './editor/use-editor'
import { addScreenOperation, blankScreen, DEVICES, type NewScreen, readHtmlScreen } from './new-screen'
import { PagePanel } from './PagePanel'
import { Pages } from './Pages'
import { RenameDialog } from './RenameDialog'
import { ScreenPanel } from './ScreenPanel'
import { useDesign, useDesignCommands, useDesignNavigation, useDrawFirst, useRetryDesign } from './use-designs'

const DEVICE_ICON = { phone: Smartphone, tablet: Tablet, desktop: Monitor } as const
const IMPORT_SIZE = DEVICES[2]

export function DesignEditor({ project, designId }: { readonly project: Project; readonly designId: DesignId }) {
  const { openDesigns } = useDesignNavigation()
  const design = useDesign(designId)
  const retry = useRetryDesign(designId)
  const back = (
    <button
      type="button"
      className="text-muted-foreground hover:text-foreground focus-visible:ring-ring flex min-w-0 items-center gap-2 rounded-sm outline-none focus-visible:ring-2"
      onClick={() => openDesigns(project.id)}
    >
      <ProjectAvatar projectId={project.id} name={project.name} />
      <span className="truncate">{project.name}</span>
    </button>
  )
  if (design._tag !== 'Ready')
    return (
      <>
        <DesignHeader>{back}</DesignHeader>
        {design._tag === 'Failed' && <ReadFailure message={design.error.message} onRetry={retry} />}
      </>
    )
  return (
    <>
      <RemoteNotice remote={design} />
      <OpenDesign project={project} data={design.data} back={back} />
    </>
  )
}

function OpenDesign({
  project,
  data,
  back,
}: {
  readonly project: Project
  readonly data: DesignData
  readonly back: React.ReactNode
}) {
  const { design, pages, screensUrl } = data
  const { navigation, openPage } = useDesignNavigation()
  const { apply, applying, remove } = useDesignCommands()
  const drawFirst = useDrawFirst(design.id)
  useKeepEditor(design.id)
  const { selection, select: setSelection } = useSelection(design.id)
  const { preview, show: showVersion } = usePreview(design.id)
  const [dialog, setDialog] = useState<'rename' | 'delete' | { readonly screenIds: readonly DesignScreenId[] } | null>(
    null,
  )
  const page = pages.find(item => item.id === navigation.pageId) ?? pages[0]
  const canvas = useRef<CanvasHandle>(null)

  const editor = useEditorActions(design.id, page.id)
  const pageScreens = usePageScreens(design.id, page.id)
  const selected =
    selection.screenIds.length === 1 ? pageScreens.find(({ id }) => id === selection.screenIds[0]) : undefined
  const select = (screenId: DesignScreenId | null) => {
    setSelection({ screenIds: screenId === null ? [] : [screenId], keys: [] })
  }
  const place = { designId: design.id, pageId: page.id }
  const applyHere = async (title: string, operations: readonly DesignOperation[]) => {
    const settled = await editor.settle(operations)
    return settled !== null && (await apply(design.id, title, settled))
  }
  const addScreen = async (screen: NewScreen) => {
    const operation = addScreenOperation(page.id, pageScreens, screen)
    if (!(await applyHere("Couldn't add the screen", [operation]))) return
    // The user may have opened another page meanwhile.
    if (canvas.current?.pageId !== page.id) return
    select(operation.screenId)
    canvas.current.frame(operation)
    canvas.current.focus()
  }
  const closeScreen = () => {
    select(null)
    canvas.current?.focus()
  }
  const askToDelete = useCallback((screenIds: readonly DesignScreenId[]) => setDialog({ screenIds }), [])
  const deleteScreens = async (screenIds: readonly DesignScreenId[]) => {
    const operations = screenIds.map(screenId => ({ _tag: 'removeScreen', screenId }) as const)
    const title = screenIds.length === 1 ? "Couldn't delete the screen" : "Couldn't delete the screens"
    if (!(await applyHere(title, operations))) return
    editor.discard(screenIds)
    closeScreen()
  }
  const openPageHere = (pageId: DesignPageId) => {
    select(null)
    openPage(design.id, pageId)
  }

  return (
    <>
      <DesignHeader>
        {back}
        <span aria-hidden className="text-muted-foreground/50">
          /
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="min-w-0"
                aria-label={`Actions for ${design.name}`}
              />
            }
          >
            <span className="truncate font-medium">{design.name}</span>
            <ChevronDown />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onClick={() => setDialog('rename')}>Rename</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={() => setDialog('delete')}>
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="flex-1" />
        <History editor={editor} />
        <AddScreenMenu pageScreens={pageScreens} disabled={applying} onAdd={addScreen} />
      </DesignHeader>
      <div
        className="@container/editor relative flex min-h-0 flex-1"
        onKeyDown={event => {
          if (!onHistoryKey(event, editor)) return
          event.preventDefault()
        }}
      >
        <Pages
          pages={pages}
          active={page}
          disabled={applying}
          onOpen={openPageHere}
          onApply={applyHere}
          layers={
            selected && !preview ? (
              <section aria-label="Layers" className="flex min-h-0 flex-1 flex-col overflow-y-auto border-t p-2">
                <h2 className="text-muted-foreground truncate px-2 py-1 text-xs">Layers of {selected.name}</h2>
                <ContextMenu>
                  <ContextMenuTrigger render={<div />}>
                    <Layers key={selected.id} place={place} screen={selected} />
                  </ContextMenuTrigger>
                  <CanvasMenu place={place} onDeleteScreens={askToDelete} />
                </ContextMenu>
              </section>
            ) : null
          }
        />
        <DesignCanvas
          ref={canvas}
          key={page.id}
          designId={design.id}
          pageId={page.id}
          screens={pageScreens}
          screensUrl={screensUrl}
          selectedIds={selection.screenIds}
          preview={preview}
          onSelect={select}
          onDeleteScreens={askToDelete}
          onMissingImages={drawFirst}
        />
        <div className="relative flex w-72 shrink-0 flex-col border-l">
          {/* Only hidden under the selected screen, so its list keeps its place. */}
          <PagePanel
            key={page.id}
            name={page.name}
            screens={pageScreens}
            hidden={selected !== undefined}
            onOpen={screen => {
              select(screen.id)
              canvas.current?.frame(screen)
              canvas.current?.focus()
            }}
          />
          {selected && (
            <ScreenPanel
              key={selected.id}
              place={place}
              selectedKey={selection.keys[0] ?? null}
              screen={selected}
              previewed={preview?.version ?? selected.version}
              onPreview={version => showVersion(selected.id, version)}
              onApply={applyHere}
              onLeave={() => canvas.current?.focus()}
              onClose={closeScreen}
            />
          )}
        </div>
      </div>
      <MakeComponentDialog place={place} onMade={() => canvas.current?.focus()} />
      {dialog === 'rename' && (
        <RenameDialog
          title="Rename design"
          name={design.name}
          onRename={name => void applyHere("Couldn't rename the design", [{ _tag: 'renameDesign', name }])}
          onClose={() => setDialog(null)}
        />
      )}
      {typeof dialog === 'object' && dialog && (
        <DeleteDialog
          title={
            dialog.screenIds.length === 1
              ? `Delete ${pageScreens.find(({ id }) => id === dialog.screenIds[0])?.name ?? 'the screen'}?`
              : `Delete ${dialog.screenIds.length} screens?`
          }
          description={`${dialog.screenIds.length === 1 ? 'All its' : 'All their'} versions are deleted too. This can't be undone.`}
          onDelete={() => void deleteScreens(dialog.screenIds)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'delete' && (
        <DeleteDialog
          title={`Delete ${design.name}?`}
          description="All its pages, screens and versions are deleted too. This can't be undone."
          onDelete={() => void remove(project.id, design.id)}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  )
}

function MakeComponentDialog({ place, onMade }: { readonly place: CanvasPlace; readonly onMade: () => void }) {
  const [name, setName] = useMakingComponent()
  const { make } = useComponentCommands(place)
  if (name === null) return null
  return (
    <RenameDialog
      title="Make component"
      name={name}
      action="Make component"
      always
      onRename={next => {
        // The button that asked for it goes away.
        void Promise.resolve(make(next)).then(onMade)
      }}
      onClose={() => setName(null)}
    />
  )
}

function AddScreenMenu({
  pageScreens,
  disabled,
  onAdd,
}: {
  readonly pageScreens: readonly DesignScreen[]
  readonly disabled: boolean
  readonly onAdd: (screen: NewScreen) => Promise<void>
}) {
  const fileInput = useRef<HTMLInputElement>(null)
  const importFile = async (file: File) => {
    try {
      await onAdd(await readHtmlScreen(file, IMPORT_SIZE))
    } catch (cause) {
      showErrorToast('design:import', "Couldn't import the file", cause instanceof Error ? cause.message : null)
    }
  }

  return (
    <>
      <input
        ref={fileInput}
        type="file"
        accept=".html,.htm"
        aria-label="HTML file"
        className="hidden"
        onChange={event => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void importFile(file)
        }}
      />
      <DropdownMenu>
        <DropdownMenuTrigger disabled={disabled} render={<Button type="button" size="sm" />}>
          <Plus data-icon="inline-start" />
          Add screen
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48">
          {DEVICES.map(device => {
            const Icon = DEVICE_ICON[device.id]
            return (
              <DropdownMenuItem key={device.id} onClick={() => void onAdd(blankScreen(device, pageScreens))}>
                <Icon />
                {device.label}
                <span className="text-muted-foreground ml-auto text-xs tabular-nums">
                  {device.width} × {device.height}
                </span>
              </DropdownMenuItem>
            )
          })}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => fileInput.current?.click()}>
            <FileCode2 />
            Import HTML file
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
