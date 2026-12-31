import type { ProjectRemoteSource, WorkspaceProjectRegistration } from '@watchtower/shared/schemas/workspace-projects'
import { type RefObject, useRef, useState } from 'react'

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/renderer/components/ui/dialog'
import { remoteData } from '@/renderer/platform/lib/remote.js'

import { COMPOSER_INPUT } from '../conversation/use-conversation-turn-actions.js'
import { useCloneProject, useCreateProject, useRegisterProject } from '../hooks.js'
import { useWorkspaceNavigation } from '../navigation/use-workspace-navigation.js'
import { fileManagerName } from '../platform-labels.js'
import { useSourceControlPreferences } from '../source-control-preferences.js'
import {
  browseDirectoryOf,
  cloneFolderName,
  INITIAL_BROWSE_QUERY,
  isBrowsePath,
  projectNameOf,
} from './project-browse-state.js'
import {
  useChooseWorkspaceProjectDirectory,
  useLookupGitHubRepository,
  useRemoteSourceReadiness,
} from './project-directory-hooks.js'
import { FooterAction } from './project-palette.js'
import { useWorkspaceProjectDialog } from './use-project-dialog.js'
import {
  BrowseView,
  NewProjectView,
  RemoteRepositorySummary,
  RemoteRepositoryView,
  type RemoteSourceKind,
  SourcesView,
} from './WorkspaceAddProjectViews.js'

interface CloneTarget {
  readonly source: ProjectRemoteSource
  readonly title: string
  readonly description: string
  readonly folder: string
}

type View =
  | { readonly kind: 'sources' }
  | { readonly kind: 'browse' }
  | { readonly kind: 'new' }
  | { readonly kind: 'remote'; readonly source: RemoteSourceKind }
  | { readonly kind: 'destination'; readonly clone: CloneTarget }

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'The operation failed. Try again.'
}

export function WorkspaceProjectDialog(): React.JSX.Element {
  const dialog = useWorkspaceProjectDialog()
  const popupRef = useRef<HTMLDivElement>(null)
  const addedRef = useRef(false)
  /** An added Project continues in its composer; a cancel returns to where the dialog was opened. */
  const finalFocus = () => {
    const added = addedRef.current
    addedRef.current = false
    return added ? document.querySelector<HTMLElement>(COMPOSER_INPUT) : true
  }
  return (
    <Dialog
      open={dialog.isOpen}
      onOpenChange={open => {
        if (open) dialog.open()
        else dialog.close()
      }}
    >
      <DialogContent
        ref={popupRef}
        showCloseButton={false}
        finalFocus={finalFocus}
        className="top-1/3 translate-y-0 gap-0 overflow-hidden rounded-xl! p-0 sm:max-w-lg"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>Add project</DialogTitle>
          <DialogDescription>Add a project from a folder, a new repository or a remote.</DialogDescription>
        </DialogHeader>
        <AddProjectPalette
          popupRef={popupRef}
          onAdded={() => {
            addedRef.current = true
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

/** Mounted per open, so each open starts from the source list with fresh readiness and listings. */
function AddProjectPalette({
  popupRef,
  onAdded,
}: {
  readonly popupRef: RefObject<HTMLDivElement | null>
  readonly onAdded: () => void
}) {
  const dialog = useWorkspaceProjectDialog()
  const { selectProject } = useWorkspaceNavigation()
  const register = useRegisterProject()
  const create = useCreateProject()
  const clone = useCloneProject()
  const lookup = useLookupGitHubRepository()
  const picker = useChooseWorkspaceProjectDirectory()
  const readiness = remoteData(useRemoteSourceReadiness())?.github ?? null
  const { githubOffered } = useSourceControlPreferences()
  const [view, setView] = useState<View>({ kind: 'sources' })
  const [browseQuery, setBrowseQuery] = useState(INITIAL_BROWSE_QUERY)
  const [error, setError] = useState<string | null>(null)
  const busy = register.pending || create.pending || clone.pending || picker.pending

  const go = (next: View) => {
    setError(null)
    setView(next)
  }
  const back = () => go({ kind: 'sources' })
  const browseDirectory = isBrowsePath(browseQuery) ? browseDirectoryOf(browseQuery) : INITIAL_BROWSE_QUERY

  const run = async (operation: () => Promise<WorkspaceProjectRegistration>, popup = popupRef.current) => {
    setError(null)
    try {
      const receipt = await operation()
      selectProject(receipt.project.id)
      dialog.confirmAdded(
        receipt.reused ? `Using the existing Project "${receipt.project.name}".` : `Added "${receipt.project.name}".`,
      )
      // Dismissed meanwhile: the focus, and a dialog opened since, belong to the user.
      if (popupRef.current !== popup) return
      onAdded()
      dialog.close()
    } catch (cause) {
      setError(errorText(cause))
    }
  }

  const openFromFileManager = async () => {
    setError(null)
    const popup = popupRef.current
    try {
      const selected = await picker.execute()
      if (selected) await run(() => register.execute({ path: selected, name: projectNameOf(selected) }), popup)
    } catch (cause) {
      setError(errorText(cause))
    }
  }
  const fileManager = (
    <FooterAction disabled={busy} onClick={() => void openFromFileManager()}>
      {`Open in ${fileManagerName}`}
    </FooterAction>
  )

  const continueRemote = async (kind: RemoteSourceKind, value: string) => {
    setError(null)
    if (kind === 'git') {
      go({
        kind: 'destination',
        clone: {
          source: { _tag: 'git', remoteUrl: value },
          title: value,
          description: 'Git URL',
          folder: cloneFolderName(value),
        },
      })
      return
    }
    try {
      const repository = await lookup.execute(value)
      go({
        kind: 'destination',
        clone: {
          source: { _tag: 'github', repository: repository.nameWithOwner },
          title: repository.nameWithOwner,
          description: repository.url,
          folder: cloneFolderName(repository.nameWithOwner),
        },
      })
    } catch (cause) {
      setError(errorText(cause))
    }
  }

  switch (view.kind) {
    case 'sources':
      return (
        <SourcesView
          readiness={readiness}
          githubOffered={githubOffered}
          error={error}
          footerTrailing={fileManager}
          onLocal={() => go({ kind: 'browse' })}
          onNew={() => go({ kind: 'new' })}
          onRemote={source => go({ kind: 'remote', source })}
        />
      )
    case 'browse':
      return (
        <BrowseView
          query={browseQuery}
          onQueryChange={value => {
            setError(null)
            setBrowseQuery(value)
          }}
          busy={busy}
          busyLabel="Adding"
          error={error}
          footerTrailing={fileManager}
          onBack={back}
          onSubmit={(path, action) => {
            const name = projectNameOf(path)
            void run(() =>
              register.execute(action === 'create' ? { path, name, createIfMissing: true } : { path, name }),
            )
          }}
        />
      )
    case 'new':
      return (
        <NewProjectView
          baseQuery={browseQuery}
          readiness={readiness}
          githubOffered={githubOffered}
          busy={busy}
          error={error}
          onBack={back}
          onSubmit={(path, name, publish) =>
            void run(() => create.execute({ path, name, publish: publish ? 'github-private' : 'none' }))
          }
        />
      )
    case 'remote':
      return (
        <RemoteRepositoryView
          kind={view.source}
          busy={lookup.pending}
          error={error}
          onBack={back}
          onContinue={value => void continueRemote(view.source, value)}
        />
      )
    case 'destination':
      return (
        <DestinationView
          key={view.clone.title}
          clone={view.clone}
          initialQuery={`${browseDirectory}${view.clone.folder}`}
          busy={busy}
          error={error}
          onBack={() => go({ kind: 'remote', source: view.clone.source._tag })}
          onClone={path =>
            void run(() => clone.execute({ path, name: projectNameOf(path), source: view.clone.source }))
          }
          onQueryChange={() => setError(null)}
        />
      )
  }
}

function DestinationView({
  clone,
  initialQuery,
  busy,
  error,
  onBack,
  onClone,
  onQueryChange,
}: {
  readonly clone: CloneTarget
  readonly initialQuery: string
  readonly busy: boolean
  readonly error: string | null
  readonly onBack: () => void
  readonly onClone: (path: string) => void
  readonly onQueryChange: () => void
}) {
  const [query, setQuery] = useState(initialQuery)
  return (
    <BrowseView
      query={query}
      onQueryChange={value => {
        onQueryChange()
        setQuery(value)
      }}
      cloneFolder={clone.folder}
      header={<RemoteRepositorySummary title={clone.title} description={clone.description} />}
      busy={busy}
      busyLabel="Cloning"
      error={error}
      onBack={onBack}
      onSubmit={path => onClone(path)}
    />
  )
}
