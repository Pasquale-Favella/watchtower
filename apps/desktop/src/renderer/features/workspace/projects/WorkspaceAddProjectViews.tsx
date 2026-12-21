import {
  githubRepositorySchema,
  gitRemoteUrlSchema,
  type RemoteSourceReadiness,
} from '@watchtower/shared/schemas/workspace-projects'
import * as Schema from 'effect/Schema'
import {
  CornerLeftUp,
  Folder,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  Github,
  Link,
  Search,
  Square,
  SquareCheck,
} from 'lucide-react'
import { type ReactNode, useMemo, useState } from 'react'

import { remoteData, remoteErrorMessage } from '@/renderer/platform/lib/remote.js'

import {
  ADD_ACTION_HINTS,
  ADD_ACTION_LABELS,
  appendBrowseSegment,
  type BrowseAddAction,
  browseAddAction,
  browseDirectoryOf,
  browseLeafOf,
  browseParentOf,
  browseTabAction,
  filterBrowseEntries,
  githubDescription,
  hasTrailingSeparator,
  INITIAL_BROWSE_QUERY,
  isBrowsePath,
  isValidFolderName,
  joinBrowsePath,
  projectNameOf,
  type ProjectSourceId,
  projectSources,
  resolveBrowseTarget,
} from './project-browse-state.js'
import { useWorkspaceDirectoryListing } from './project-directory-hooks.js'
import {
  type PaletteRow,
  ProjectPalette,
  ProjectPaletteFooter,
  ProjectPaletteHeader,
  ProjectPaletteInput,
  ProjectPaletteList,
} from './project-palette.js'

export type RemoteSourceKind = 'github' | 'git'

const isGitHubRepository = Schema.is(githubRepositorySchema)
const isGitRemoteUrl = Schema.is(gitRemoteUrlSchema)
const NO_ROWS: readonly PaletteRow[] = []

const SOURCE_ICONS: Record<ProjectSourceId, ReactNode> = {
  new: <FolderPlus />,
  local: <FolderOpen />,
  git: <Link />,
  github: <Github />,
}

export function SourcesView({
  readiness,
  githubOffered,
  error,
  footerTrailing,
  onLocal,
  onNew,
  onRemote,
}: {
  readonly readiness: RemoteSourceReadiness['github'] | null
  readonly githubOffered: boolean
  readonly error: string | null
  readonly footerTrailing: ReactNode
  readonly onLocal: () => void
  readonly onNew: () => void
  readonly onRemote: (kind: RemoteSourceKind) => void
}) {
  const [query, setQuery] = useState('')
  const activations: Record<ProjectSourceId, () => void> = {
    new: onNew,
    local: onLocal,
    git: () => onRemote('git'),
    github: () => onRemote('github'),
  }
  const rows: PaletteRow[] = projectSources(readiness, githubOffered).map(source => ({
    id: source.id,
    icon: SOURCE_ICONS[source.id],
    title: source.title,
    description: source.description,
    disabled: source.id === 'github' && readiness !== 'ready',
    onActivate: activations[source.id],
  }))
  const needle = query.trim().toLowerCase()
  const visible = rows.filter(row => row.title.toLowerCase().includes(needle))
  return (
    <ProjectPalette label="Add project" rows={visible} resetKey={needle} autoHighlight>
      <ProjectPaletteHeader icon={<Search />}>
        <ProjectPaletteInput placeholder="Add a project…" value={query} onValueChange={setQuery} />
      </ProjectPaletteHeader>
      <ProjectPaletteList error={error} emptyMessage={visible.length === 0 ? 'No matching options.' : null} />
      <ProjectPaletteFooter>{footerTrailing}</ProjectPaletteFooter>
    </ProjectPalette>
  )
}

/** Local folders and clone destinations share one browser; a clone keeps its folder name pinned as the leaf. */
export function BrowseView({
  query,
  onQueryChange,
  cloneFolder,
  header,
  busy,
  busyLabel,
  error,
  footerTrailing,
  onBack,
  onSubmit,
}: {
  readonly query: string
  readonly onQueryChange: (query: string) => void
  readonly cloneFolder?: string
  readonly header?: ReactNode
  readonly busy: boolean
  readonly busyLabel: string
  readonly error: string | null
  readonly footerTrailing?: ReactNode
  readonly onBack: () => void
  readonly onSubmit: (path: string, action: BrowseAddAction | 'clone') => void
}) {
  const browsing = isBrowsePath(query)
  const directory = browsing ? browseDirectoryOf(query) : null
  const request = useMemo(() => (directory ? { directoryPath: directory } : null), [directory])
  const listing = useWorkspaceDirectoryListing(request)
  const listingData = remoteData(listing)
  const leaf = browseLeafOf(query)
  const filterLeaf = cloneFolder !== undefined && leaf === cloneFolder ? '' : leaf
  const entries = listingData?.entries ?? []
  const { visible } = filterBrowseEntries(entries, filterLeaf)
  const exact = leaf ? (entries.find(entry => entry.name === leaf) ?? null) : null
  const pinned = cloneFolder ?? ''
  const parent =
    directory && (cloneFolder !== undefined || hasTrailingSeparator(query)) ? browseParentOf(directory) : null
  const target = resolveBrowseTarget(query, listingData?.parentPath ?? null, exact)
  const action = cloneFolder !== undefined ? 'clone' : listingData ? browseAddAction(query, listingData, exact) : 'add'
  const actionLabel = action === 'clone' ? 'Clone' : ADD_ACTION_LABELS[action]
  const canSubmit = browsing && listingData !== null && !busy && projectNameOf(target) !== ''

  const browseTo = (name: string) => onQueryChange(`${appendBrowseSegment(directory ?? query, name)}${pinned}`)
  const goUp = () => {
    if (parent) onQueryChange(`${parent}${pinned}`)
  }
  const rows: PaletteRow[] = [
    ...(parent ? [{ id: 'browse:up', icon: <CornerLeftUp />, title: '..', onActivate: goUp }] : []),
    ...visible.map(entry => ({
      id: entry.fullPath,
      icon: entry.isRepository ? <FolderGit2 /> : <Folder />,
      title: entry.name,
      onActivate: () => browseTo(entry.name),
    })),
  ]

  const emptyMessage = !browsing
    ? 'Type an absolute path, or start with ~/ for your home folder.'
    : remoteErrorMessage(listing)
      ? null
      : listingData === null
        ? 'Loading folders…'
        : rows.length === 0 && action === 'add'
          ? 'No folders here.'
          : null

  return (
    <ProjectPalette
      label="Project folder"
      rows={rows}
      resetKey={directory ?? ''}
      onBack={onBack}
      submit={{
        label: busy ? busyLabel : actionLabel,
        disabled: !canSubmit,
        onSubmit: () => onSubmit(target, action),
      }}
      onTab={active => {
        const action = browseTabAction({
          browsing,
          hasActiveRow: active !== null,
          hasDirectory: directory !== null,
          visible,
          leaf: filterLeaf,
        })
        if (action === null) return false
        if (action.kind === 'activate') active?.onActivate()
        else if (action.kind === 'descend') browseTo(action.name)
        else onQueryChange(`${directory ?? ''}${action.name}`)
        return true
      }}
    >
      <ProjectPaletteHeader icon={<FolderPlus />}>
        <ProjectPaletteInput
          placeholder={
            cloneFolder !== undefined ? 'Choose where to clone' : 'Enter project path (e.g. ~/projects/my-app)'
          }
          value={query}
          onValueChange={onQueryChange}
          disabled={busy}
        />
      </ProjectPaletteHeader>
      {header}
      <ProjectPaletteList
        groupLabel={cloneFolder !== undefined ? 'Select where to clone' : 'Directories'}
        hint={action === 'clone' || listingData === null ? null : ADD_ACTION_HINTS[action]}
        emptyMessage={emptyMessage}
        error={error ?? remoteErrorMessage(listing)}
      />
      <ProjectPaletteFooter>{footerTrailing}</ProjectPaletteFooter>
    </ProjectPalette>
  )
}

export function NewProjectView({
  baseQuery,
  readiness,
  githubOffered,
  busy,
  error,
  onBack,
  onSubmit,
}: {
  readonly baseQuery: string
  readonly readiness: RemoteSourceReadiness['github'] | null
  readonly githubOffered: boolean
  readonly busy: boolean
  readonly error: string | null
  readonly onBack: () => void
  readonly onSubmit: (path: string, name: string, publish: boolean) => void
}) {
  const [name, setName] = useState('')
  const [publish, setPublish] = useState(false)
  const directory = isBrowsePath(baseQuery) ? browseDirectoryOf(baseQuery) : INITIAL_BROWSE_QUERY
  const request = useMemo(() => ({ directoryPath: directory }), [directory])
  const listing = useWorkspaceDirectoryListing(request)
  const listingData = remoteData(listing)
  const trimmed = name.trim()
  const parentPath = listingData?.parentPath ?? null
  const path = parentPath && isValidFolderName(trimmed) ? joinBrowsePath(parentPath, trimmed) : null
  const taken = Boolean(listingData?.entries.some(entry => entry.name.toLowerCase() === trimmed.toLowerCase()))
  const canPublish = readiness === 'ready'
  const rows: PaletteRow[] = githubOffered
    ? [
        {
          id: 'publish',
          icon: <Github />,
          title: 'Create private repository on GitHub',
          description: canPublish ? 'Adds it as origin through GitHub CLI' : githubDescription(readiness),
          disabled: !canPublish || busy,
          trailing: publish && canPublish ? <SquareCheck /> : <Square />,
          onActivate: () => setPublish(value => !value),
        },
      ]
    : []
  return (
    <ProjectPalette
      label="Project name"
      rows={rows}
      resetKey="new-project"
      onBack={onBack}
      submit={{
        label: busy ? 'Creating' : 'Create',
        disabled: busy || path === null || taken,
        onSubmit: () => path && onSubmit(path, trimmed, githubOffered && publish && canPublish),
      }}
    >
      <ProjectPaletteHeader icon={<FolderPlus />}>
        <ProjectPaletteInput placeholder="Project name" value={name} onValueChange={setName} disabled={busy} />
      </ProjectPaletteHeader>
      <p className="text-muted-foreground border-b px-3 py-2 text-xs">
        {taken
          ? `A folder named ${trimmed} already exists here.`
          : path
            ? `Creates ${path}`
            : `New folder in ${parentPath ?? directory}`}
      </p>
      <ProjectPaletteList groupLabel="Options" error={error ?? remoteErrorMessage(listing)} />
      <ProjectPaletteFooter />
    </ProjectPalette>
  )
}

export function RemoteRepositoryView({
  kind,
  busy,
  error,
  onBack,
  onContinue,
}: {
  readonly kind: RemoteSourceKind
  readonly busy: boolean
  readonly error: string | null
  readonly onBack: () => void
  readonly onContinue: (value: string) => void
}) {
  const [value, setValue] = useState('')
  const trimmed = value.trim()
  const valid = kind === 'github' ? isGitHubRepository(trimmed) : isGitRemoteUrl(trimmed)
  const label = kind === 'github' ? 'Look up' : 'Continue'
  return (
    <ProjectPalette
      label={kind === 'github' ? 'GitHub repository' : 'Git URL'}
      rows={NO_ROWS}
      resetKey={kind}
      onBack={onBack}
      submit={{ label: busy ? 'Looking up' : label, disabled: busy || !valid, onSubmit: () => onContinue(trimmed) }}
    >
      <ProjectPaletteHeader icon={kind === 'github' ? <Github /> : <Link />}>
        <ProjectPaletteInput
          placeholder={kind === 'github' ? 'owner/repository' : 'https://example.com/owner/repository.git'}
          value={value}
          onValueChange={setValue}
          disabled={busy}
        />
      </ProjectPaletteHeader>
      <ProjectPaletteList
        error={error}
        emptyMessage={
          kind === 'github'
            ? 'Enter owner/repository and press Enter to look it up.'
            : 'Enter a Git clone URL and press Enter to continue.'
        }
      />
      <ProjectPaletteFooter />
    </ProjectPalette>
  )
}

export function RemoteRepositorySummary({
  title,
  description,
}: {
  readonly title: string
  readonly description: string
}) {
  return (
    <div className="flex items-center gap-2 border-b px-3 py-2 text-sm">
      <FolderGit2 aria-hidden="true" className="text-muted-foreground size-4 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{title}</span>
        <span className="text-muted-foreground block truncate text-xs">{description}</span>
      </span>
    </div>
  )
}
