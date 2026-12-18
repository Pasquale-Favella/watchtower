import { useFileTree } from '@pierre/trees/react'
import type { DiffFile } from '@watchtower/shared/schemas/checkout-inspection'
import { type RefObject, useEffect, useMemo, useRef } from 'react'

import { diffTreePresentation } from './diff-review-tree.js'
import { applicableFileTreeUpdates, buildFileTreePathUpdates } from './file-tree-paths.js'

const TREE_CSS = `:host {
  --trees-bg-override: transparent;
  --trees-fg-override: var(--foreground);
  --trees-selected-bg-override: var(--muted);
  --trees-hover-bg-override: var(--muted);
  --trees-font-family-override: var(--font-sans);
  --trees-font-size-override: 11.5px;
} [data-truncate-content='visible'] { overflow:hidden; text-overflow:ellipsis; }
  [data-truncate-marker] { display:none; }
  button[data-type='item'],button[data-type='item']::before { border-radius:var(--radius-sm); }`

type DiffTreeModel = ReturnType<typeof useFileTree>['model']
type DiffTreePresentation = ReturnType<typeof diffTreePresentation>

/** Applies the changed paths and their git status to the tree model without echoing selection events. */
function syncTreePaths(
  model: DiffTreeModel,
  previous: readonly string[] | null,
  presentation: DiffTreePresentation,
  files: readonly DiffFile[],
  syncing: RefObject<boolean>,
): void {
  syncing.current = true
  try {
    if (previous === null) model.resetPaths(presentation.paths)
    else {
      const updates = applicableFileTreeUpdates(
        buildFileTreePathUpdates(previous, presentation.paths),
        path => model.getItem(path) !== null,
      )
      if (updates.length > 0) model.batch(updates)
    }
    model.setGitStatus(files.map(file => ({ path: presentation.modelPath(file.path), status: file.status })))
  } finally {
    syncing.current = false
  }
}

/** Selects the file at `selectedPath`, expands its folders and scrolls it into view without echoing selection events. */
function revealTreeSelection(
  model: DiffTreeModel,
  presentation: DiffTreePresentation,
  selectedPath: string | null,
  syncing: RefObject<boolean>,
): void {
  if (!selectedPath) return
  const path = presentation.modelPath(selectedPath)
  const item = model.getItem(path)
  if (!item || item.isDirectory()) return
  syncing.current = true
  for (const selected of model.getSelectedPaths()) model.getItem(selected)?.deselect()
  const segments = path.split('/')
  for (let index = 1; index < segments.length; index++) {
    const folder = model.getItem(`${segments.slice(0, index).join('/')}/`)
    if (folder !== null && 'expand' in folder) folder.expand()
  }
  item.select()
  model.scrollToPath(path, { offset: 'nearest' })
  syncing.current = false
}

/** Owns the `@pierre/trees` model for the changed-files tree and keeps it in sync with the diff and the selection. */
export function useDiffFileTree(
  files: readonly DiffFile[],
  selectedPath: string | null,
  onSelectFile: (path: string) => void,
) {
  const presentation = useMemo(() => diffTreePresentation(files.map(file => file.path)), [files])
  const onSelectFileRef = useRef(onSelectFile)
  const syncing = useRef(false)
  useEffect(() => {
    onSelectFileRef.current = onSelectFile
  }, [onSelectFile])
  const presentationRef = useRef(presentation)
  const knownPaths = useRef<readonly string[] | null>(null)
  useEffect(() => {
    presentationRef.current = presentation
  }, [presentation])
  const { model } = useFileTree({
    paths: [],
    initialExpansion: 'open',
    flattenEmptyDirectories: true,
    density: 'compact',
    icons: { set: 'complete', colored: true },
    search: false,
    unsafeCSS: TREE_CSS,
    onSelectionChange: paths => {
      if (syncing.current) return
      const path = paths.at(-1)
      if (path && !path.endsWith('/')) onSelectFileRef.current(presentationRef.current.selectionPath(path))
    },
    composition: { contextMenu: { enabled: true } },
  })
  useEffect(() => {
    const previous = knownPaths.current
    knownPaths.current = presentation.paths
    syncTreePaths(model, previous, presentation, files, syncing)
  }, [model, presentation, files])
  useEffect(() => {
    revealTreeSelection(model, presentation, selectedPath, syncing)
  }, [model, presentation, selectedPath])
  return { model, presentation }
}
