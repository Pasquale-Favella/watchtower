import { FileTree, useFileTreeSelector } from '@pierre/trees/react'
import type { CheckoutScope, DiffFile } from '@watchtower/shared/schemas/checkout-inspection'
import { ChevronsDownUp, ChevronsUpDown } from 'lucide-react'
import { memo } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { isMachineAtHand } from '@/renderer/platform/lib/browser-api.js'

import { useCheckoutNavigation } from '../checkout-navigation/use-checkout-navigation.js'
import { useCodeTheme } from '../review/use-code-theme.js'
import { useDiffFileTree } from './use-diff-file-tree.js'

interface Props {
  readonly scope: CheckoutScope
  readonly files: readonly DiffFile[]
  readonly selectedPath: string | null
  readonly onSelectFile: (path: string) => void
  readonly onOpenFile?: ((path: string) => void) | undefined
  readonly onReferencePath?: ((path: string) => void) | undefined
}

export const DiffFileTree = memo(function DiffFileTree(props: Props): React.JSX.Element {
  const theme = useCodeTheme()
  const { model, presentation } = useDiffFileTree(props.files, props.selectedPath, props.onSelectFile)
  const allExpanded = useFileTreeSelector(model, current =>
    presentation.directories.every(path => {
      const item = current.getItem(path)
      return item !== null && 'isExpanded' in item && item.isExpanded()
    }),
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-border flex h-9 shrink-0 items-center justify-end border-b px-1">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={allExpanded ? 'Collapse all folders' : 'Expand all folders'}
          onClick={() => {
            for (const path of presentation.directories) {
              const item = model.getItem(path)
              if (item !== null && 'expand' in item) {
                if (allExpanded) item.collapse()
                else item.expand()
              }
            }
          }}
        >
          {allExpanded ? <ChevronsDownUp /> : <ChevronsUpDown />}
        </Button>
      </div>
      <FileTree
        model={model}
        aria-label="Changed files"
        className="min-h-0 flex-1 overflow-hidden"
        style={{ colorScheme: theme }}
        onClickCapture={event => {
          if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
          const selected = model.getSelectedPaths()
          const path = selected.length === 1 ? selected[0] : undefined
          if (!path || path.endsWith('/')) return
          if (
            event.nativeEvent.composedPath().some(node => node instanceof HTMLElement && node.dataset.itemPath === path)
          )
            props.onSelectFile(presentation.selectionPath(path))
        }}
        renderContextMenu={(item, context) => (
          <DiffFileMenu
            key={item.path}
            scope={props.scope}
            path={presentation.selectionPath(item.path).replace(/\/$/, '')}
            directory={item.kind === 'directory'}
            onClose={context.close}
            onOpenFile={props.onOpenFile}
            onReferencePath={props.onReferencePath}
            onSelectFile={props.onSelectFile}
          />
        )}
      />
    </div>
  )
})

interface MenuProps extends Omit<Props, 'files' | 'selectedPath'> {
  readonly path: string
  readonly directory: boolean
  readonly onClose: () => void
}

function DiffFileMenu(props: MenuProps): React.JSX.Element {
  const navigation = useCheckoutNavigation(props.scope, props.path)
  function action(run: () => void): void {
    props.onClose()
    run()
  }
  const menuClass = 'hover:bg-accent focus:bg-accent w-full rounded px-2 py-1.5 text-left text-xs outline-none'
  return (
    <div
      role="menu"
      aria-label={`Actions for ${props.path}`}
      className="bg-popover text-popover-foreground border-border min-w-44 rounded-lg border p-1 shadow-lg"
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          props.onClose()
          return
        }
        const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')]
        const index = rows.indexOf(document.activeElement as HTMLButtonElement)
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          rows[(index + 1) % rows.length]?.focus()
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          rows[(index + rows.length - 1) % rows.length]?.focus()
        }
      }}
    >
      {!props.directory && (
        <>
          <button
            type="button"
            role="menuitem"
            className={menuClass}
            onClick={() => action(() => props.onOpenFile?.(props.path))}
          >
            Open file
          </button>
          <button
            type="button"
            role="menuitem"
            className={menuClass}
            onClick={() => action(() => props.onSelectFile(props.path))}
          >
            Reveal changes
          </button>
        </>
      )}
      <button
        type="button"
        role="menuitem"
        className={menuClass}
        onClick={() =>
          action(() => {
            void navigator.clipboard.writeText(props.path).catch(() => undefined)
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
            void navigator.clipboard.writeText(`@${props.path}`).catch(() => undefined)
          })
        }
      >
        Copy mention
      </button>
      <button
        type="button"
        role="menuitem"
        className={menuClass}
        onClick={() => action(() => props.onReferencePath?.(props.path))}
      >
        Add to chat
      </button>
      {isMachineAtHand() && (
        <>
          <button
            type="button"
            role="menuitem"
            className={menuClass}
            onClick={() =>
              action(() => {
                void navigation.open()
              })
            }
          >
            Open in editor
          </button>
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
    </div>
  )
}
