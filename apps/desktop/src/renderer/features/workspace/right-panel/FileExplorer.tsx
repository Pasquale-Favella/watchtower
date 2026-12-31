import { FileTree, useFileTreeSearch, useFileTreeSelector } from '@pierre/trees/react'
import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import { ChevronsDownUp, ChevronsUpDown, RefreshCw } from 'lucide-react'
import { useCallback, useMemo, useRef, useState } from 'react'

import { LoadingRegion } from '@/renderer/components/blocks/skeletons'
import { Button } from '@/renderer/components/ui/button'
import { Skeleton } from '@/renderer/components/ui/skeleton'
import { isMachineAtHand } from '@/renderer/platform/lib/browser-api.js'
import { remoteData, remoteErrorMessage } from '@/renderer/platform/lib/remote.js'
import { cn } from '@/renderer/platform/lib/utils'

import { useCheckoutNavigation } from '../checkout-navigation/use-checkout-navigation.js'
import { usePromptContextSearch } from '../prompt/prompt-context-hooks.js'
import { filePromptToken } from '../prompt/prompt-editor.js'
import { useCodeTheme } from '../review/use-code-theme.js'
import { editorChoices } from './editor-choices.js'
import { buildFileTreePaths } from './file-tree-paths.js'
import { InspectionNotice } from './inspection-ui.js'
import { useDirectoryTree } from './use-directory-tree.js'
import { useFileExplorerTree } from './use-file-explorer-tree.js'

const IGNORED = new Set(['node_modules', '.git', 'vendor', 'dist', 'out', 'build'])

/** Indent and name width vary so the placeholder reads as nested folders. */
const LOADING_TREE_ROWS = [
  { id: 'row-1', indent: 'pl-0', name: 'w-24' },
  { id: 'row-2', indent: 'pl-0', name: 'w-32' },
  { id: 'row-3', indent: 'pl-3', name: 'w-20' },
  { id: 'row-4', indent: 'pl-3', name: 'w-28' },
  { id: 'row-5', indent: 'pl-6', name: 'w-36' },
  { id: 'row-6', indent: 'pl-6', name: 'w-24' },
  { id: 'row-7', indent: 'pl-3', name: 'w-32' },
  { id: 'row-8', indent: 'pl-0', name: 'w-20' },
]

export interface FileExplorerProps {
  readonly scope: CheckoutScope
  readonly root?: string | undefined
  readonly selectedPath?: string | null | undefined
  readonly onOpenFile: (path: string) => void
  readonly onReferencePath: (path: string) => void
}

export function FileExplorer({ root = '', ...props }: FileExplorerProps): React.JSX.Element {
  const theme = useCodeTheme()
  const directory = useDirectoryTree(props.scope, root)
  const loadDirectory = directory.load
  const [query, setQuery] = useState('')
  const [expandAll, setExpandAll] = useState(false)
  const dragging = useRef(false)
  const [menuPath, setMenuPath] = useState<string | null>(null)
  const navigation = useCheckoutNavigation(props.scope, menuPath)
  const request = useMemo(
    () =>
      query.trim()
        ? {
            projectId: props.scope.projectId,
            ...(props.scope.checkoutId ? { checkoutId: props.scope.checkoutId } : {}),
            kind: 'file' as const,
            query: query.trim().slice(0, 256),
          }
        : null,
    [props.scope.projectId, props.scope.checkoutId, query],
  )
  const search = usePromptContextSearch(request)
  const searchData = remoteData(search)
  const ignoredDirectories = useMemo(() => {
    const ignored = new Set<string>()
    for (const listing of directory.listings.values()) {
      for (const entry of listing.entries) {
        if (entry.kind === 'directory' && entry.ignored) ignored.add(`${entry.path}/`)
      }
    }
    return ignored
  }, [directory.listings])
  const entries = useMemo(() => {
    const paths: string[] = []
    const pending = [root]
    const visited = new Set<string>()
    while (pending.length > 0) {
      const path = pending.pop()
      if (path === undefined || visited.has(path)) continue
      visited.add(path)
      const listing = directory.listings.get(path)
      if (!listing) continue
      for (const entry of listing.entries) paths.push(entry.path + (entry.kind === 'directory' ? '/' : ''))
      for (const entry of listing.entries) if (entry.kind === 'directory') pending.push(entry.path)
    }
    if (query.trim()) for (const entry of searchData?.items ?? []) if (entry.kind === 'file') paths.push(entry.path)
    return buildFileTreePaths(paths, root)
  }, [directory.listings, query, root, searchData])
  const autoExpandable = useCallback(
    (path: string): boolean => {
      return (
        path.endsWith('/') &&
        !path.split('/').some(segment => IGNORED.has(segment)) &&
        ![...ignoredDirectories].some(directory => path.startsWith(directory))
      )
    },
    [ignoredDirectories],
  )
  const model = useFileExplorerTree({
    entries,
    query,
    expandAll,
    autoExpandable,
    loadDirectory,
    selectedPath: props.selectedPath,
    dragging,
    onOpenFile: props.onOpenFile,
    onContextMenuOpen: setMenuPath,
  })
  const treeSearch = useFileTreeSearch(model)
  const noMatches = query.trim().length > 0 && treeSearch.matchingPaths.length === 0 && search._tag !== 'Loading'
  const allExpanded = useFileTreeSelector(model, current => {
    const folders = entries.filter(autoExpandable)
    return (
      folders.length > 0 &&
      folders.every(path => {
        const item = current.getItem(path)
        return item && 'isExpanded' in item && item.isExpanded()
      })
    )
  })

  function toggleAll(): void {
    const open = !(expandAll || allExpanded)
    setExpandAll(open)
    for (const path of entries) {
      if (!path.endsWith('/')) continue
      const item = model.getItem(path)
      if (!item || !('expand' in item)) continue
      if (open && autoExpandable(path)) item.expand()
      else item.collapse()
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-file-explorer>
      <div className="border-border flex h-9 shrink-0 items-center gap-1 border-b px-1.5">
        <Button variant="ghost" size="icon-xs" aria-label="Refresh files" onClick={directory.refresh}>
          <RefreshCw className={directory.pending ? 'animate-spin' : ''} />
        </Button>
        <input
          type="search"
          value={query}
          aria-label="Search files"
          placeholder="Search files"
          className="min-w-0 flex-1 bg-transparent text-xs outline-none"
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              setQuery('')
              event.currentTarget.blur()
            }
          }}
        />
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={expandAll || allExpanded ? 'Collapse all folders' : 'Expand all folders'}
          onClick={toggleAll}
        >
          {expandAll || allExpanded ? <ChevronsDownUp /> : <ChevronsUpDown />}
        </Button>
      </div>
      {(directory.error || remoteErrorMessage(search)) && (
        <InspectionNotice tone="error">{directory.error ?? remoteErrorMessage(search)}</InspectionNotice>
      )}
      {searchData?.truncated && query.trim() && (
        <InspectionNotice>More matches available. Refine your search.</InspectionNotice>
      )}
      {directory.listings.size === 0 && directory.pending && (
        <LoadingRegion label="Loading files…" className="flex flex-col px-2 py-1">
          {LOADING_TREE_ROWS.map(row => (
            <div key={row.id} className={cn('flex h-6 items-center gap-2', row.indent)}>
              <Skeleton className="size-3 shrink-0 rounded-sm" />
              <Skeleton className={cn('h-2.5', row.name)} />
            </div>
          ))}
        </LoadingRegion>
      )}
      {noMatches && <InspectionNotice>No matching files.</InspectionNotice>}
      <FileTree
        model={model}
        aria-label="Checkout files"
        className="min-h-0 flex-1"
        style={{ colorScheme: theme, display: noMatches ? 'none' : undefined }}
        onDragStartCapture={event => {
          const row = event.nativeEvent
            .composedPath()
            .find(node => node instanceof HTMLElement && node.hasAttribute('data-item-path'))
          if (!(row instanceof HTMLElement)) return
          const path = row.getAttribute('data-item-path')?.replace(/\/$/, '')
          if (!path) return
          dragging.current = true
          const selected = model.getSelectedPaths()
          const paths = selected.includes(path) ? selected : [path]
          event.dataTransfer.setData('application/x-watchtower-file-reference', paths.map(filePromptToken).join(' '))
        }}
        onDragEnd={() => {
          dragging.current = false
        }}
        renderContextMenu={(item, context) => {
          const path = item.path.replace(/\/$/, '')
          function action(run: () => void): void {
            context.close()
            run()
          }
          const menuClass = 'hover:bg-accent flex w-full items-center rounded px-2 py-1.5 text-left text-xs'
          return (
            <div
              role="menu"
              className="border-border bg-popover text-popover-foreground min-w-44 rounded-md border p-1 shadow-md"
            >
              {!item.path.endsWith('/') && (
                <button
                  type="button"
                  role="menuitem"
                  className={menuClass}
                  onClick={() => action(() => props.onOpenFile(path))}
                >
                  Open file
                </button>
              )}
              {isMachineAtHand() && (
                <>
                  {editorChoices(navigation.editors).map(editor => (
                    <button
                      key={editor.id}
                      type="button"
                      role="menuitem"
                      className={menuClass}
                      onClick={() =>
                        action(() => {
                          void navigation.open(editor.id)
                        })
                      }
                    >
                      Open in {editor.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    role="menuitem"
                    className={menuClass}
                    onClick={() =>
                      action(() => {
                        void navigation.reveal()
                      })
                    }
                  >
                    Reveal in file manager
                  </button>
                </>
              )}
              <button
                type="button"
                role="menuitem"
                className={menuClass}
                onClick={() =>
                  action(() => {
                    void navigator.clipboard.writeText(path)
                  })
                }
              >
                Copy file path
              </button>
              <button
                type="button"
                role="menuitem"
                className={menuClass}
                onClick={() =>
                  action(() => {
                    void navigator.clipboard.writeText(filePromptToken(path))
                  })
                }
              >
                Copy mention
              </button>
              <button
                type="button"
                role="menuitem"
                className={menuClass}
                onClick={() => action(() => props.onReferencePath(path))}
              >
                Add to chat
              </button>
            </div>
          )
        }}
      />
    </div>
  )
}
