import { useFileTree } from '@pierre/trees/react'
import { type RefObject, useEffect, useRef } from 'react'

import { reconcileExpandedDirectories } from './directory-tree-loading.js'
import { applicableFileTreeUpdates, buildFileTreePathUpdates } from './file-tree-paths.js'

const TREE_CSS = `
  :host { --trees-bg-override: transparent; --trees-fg-override: var(--foreground);
    --trees-selected-bg-override: var(--muted); --trees-hover-bg-override: var(--muted);
    --trees-border-color-override: var(--border); --trees-font-family-override: var(--font-sans);
    --trees-font-size-override: 12px; }
  button[data-type='item'] { border-radius: var(--radius-sm); }
`

type ExplorerTreeModel = ReturnType<typeof useFileTree>['model']
type LoadDirectory = (path: string) => Promise<void>

/** Applies the listed paths to the tree model without echoing selection events. */
function syncExplorerPaths(
  model: ExplorerTreeModel,
  previous: readonly string[] | null,
  entries: readonly string[],
  syncing: RefObject<boolean>,
): void {
  syncing.current = true
  try {
    if (!previous) {
      model.resetPaths(entries)
      return
    }
    const updates = applicableFileTreeUpdates(
      buildFileTreePathUpdates(previous, entries),
      path => model.getItem(path) !== null,
    )
    if (updates.length > 0) model.batch(updates)
  } finally {
    syncing.current = false
  }
}

/** While `active`, expands every listed folder that may open automatically. */
function expandAutoExpandableFolders(
  model: ExplorerTreeModel,
  entries: readonly string[],
  autoExpandable: (path: string) => boolean,
  active: boolean,
): void {
  if (!active) return
  for (const path of entries) {
    if (!autoExpandable(path)) continue
    const item = model.getItem(path)
    if (item && 'expand' in item && !item.isExpanded()) item.expand()
  }
}

/** Loads every ancestor folder of the selected file so the tree can reveal it. */
function loadSelectionAncestors(
  selectedPath: string | null | undefined,
  loadDirectory: LoadDirectory,
  revealedSelection: RefObject<string | null>,
): void {
  if (!selectedPath) {
    revealedSelection.current = null
    return
  }
  const parts = selectedPath.split('/')
  for (let index = 1; index < parts.length; index++) void loadDirectory(parts.slice(0, index).join('/'))
}

/** Selects the file once it is listed, expands its folders and scrolls it into view without echoing selection events. */
function revealExplorerSelection(
  model: ExplorerTreeModel,
  entries: readonly string[],
  selected: string | null | undefined,
  revealedSelection: RefObject<string | null>,
  syncing: RefObject<boolean>,
): void {
  if (!selected) {
    revealedSelection.current = null
    return
  }
  if (revealedSelection.current === selected || !entries.includes(selected)) return
  revealedSelection.current = selected
  if (model.getSelectedPaths().includes(selected)) return
  syncing.current = true
  const parts = selected.split('/')
  for (let index = 1; index < parts.length; index++) {
    const item = model.getItem(`${parts.slice(0, index).join('/')}/`)
    if (item && 'expand' in item) item.expand()
  }
  for (const path of model.getSelectedPaths()) if (path !== selected) model.getItem(path)?.deselect()
  model.getItem(selected)?.select()
  model.scrollToPath(selected, { focus: false })
  queueMicrotask(() => {
    syncing.current = false
  })
}

export interface FileExplorerTreeOptions {
  readonly entries: readonly string[]
  readonly query: string
  readonly expandAll: boolean
  readonly autoExpandable: (path: string) => boolean
  readonly loadDirectory: LoadDirectory
  readonly selectedPath: string | null | undefined
  readonly dragging: RefObject<boolean>
  readonly onOpenFile: (path: string) => void
  readonly onContextMenuOpen: (path: string) => void
}

/**
 * Owns the `@pierre/trees` model of the file explorer and keeps it in sync with the loaded listings,
 * the search query, expand-all, lazy folder loading and the selected file.
 */
export function useFileExplorerTree(options: FileExplorerTreeOptions) {
  const { entries, query, expandAll, autoExpandable, loadDirectory, selectedPath, dragging, onOpenFile } = options
  const onContextMenuOpen = options.onContextMenuOpen
  const syncing = useRef(false)
  const traversing = useRef(false)
  const onOpenFileRef = useRef(onOpenFile)
  const knownPaths = useRef<readonly string[] | null>(null)
  const expandedPaths = useRef(new Set<string>())
  const revealedSelection = useRef<string | null>(null)
  useEffect(() => {
    onOpenFileRef.current = onOpenFile
  }, [onOpenFile])
  const { model } = useFileTree({
    paths: [],
    initialExpansion: 'closed',
    flattenEmptyDirectories: true,
    density: 'compact',
    icons: { set: 'complete', colored: true },
    search: false,
    fileTreeSearchMode: 'hide-non-matches',
    unsafeCSS: TREE_CSS,
    composition: {
      contextMenu: { triggerMode: 'right-click', onOpen: item => onContextMenuOpen(item.path.replace(/\/$/, '')) },
    },
    dragAndDrop: { canDrop: () => false },
    onSelectionChange: paths => {
      if (syncing.current || dragging.current) return
      const path = paths.at(-1)
      if (path && !path.endsWith('/')) onOpenFileRef.current(path)
    },
  })

  useEffect(() => {
    const previous = knownPaths.current
    knownPaths.current = entries
    syncExplorerPaths(model, previous, entries, syncing)
  }, [entries, model])
  useEffect(() => {
    if (query.trim()) model.setSearch(query)
    else model.closeSearch()
  }, [model, query])
  useEffect(() => {
    expandAutoExpandableFolders(model, entries, autoExpandable, expandAll && !query.trim())
  }, [autoExpandable, entries, expandAll, model, query])
  useEffect(() => {
    function loadExpanded(): void {
      if (query.trim() || traversing.current) return
      traversing.current = true
      try {
        const expanded = reconcileExpandedDirectories(entries, expandedPaths.current, path => {
          const item = model.getItem(path)
          return !!item && 'isExpanded' in item && item.isExpanded()
        })
        expandedPaths.current = new Set(expanded.paths)
        for (const path of expanded.newlyExpanded) void loadDirectory(path.slice(0, -1))
      } finally {
        traversing.current = false
      }
    }
    loadExpanded()
    return model.subscribe(loadExpanded)
  }, [loadDirectory, entries, model, query])
  useEffect(() => {
    loadSelectionAncestors(selectedPath, loadDirectory, revealedSelection)
  }, [loadDirectory, selectedPath])
  useEffect(() => {
    revealExplorerSelection(model, entries, selectedPath, revealedSelection, syncing)
  }, [entries, model, selectedPath])

  return model
}
