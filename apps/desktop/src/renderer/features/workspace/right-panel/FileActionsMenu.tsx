import type { CheckoutEditor } from '@watchtower/shared/rpc/checkout-navigation'
import {
  Copy,
  Download,
  FolderOpen,
  MessageSquarePlus,
  MoreHorizontal,
  Save,
  SquareArrowOutUpRight,
} from 'lucide-react'

import { Button } from '@/renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { isMachineAtHand } from '@/renderer/platform/lib/browser-api.js'

import type { ExternalEditorPicker } from '../checkout-navigation/use-external-editors.js'
import { fileManagerName, submitModifier } from '../platform-labels.js'
import { EditorIcon } from './editor-icon.js'
import { EditorMenuItems } from './OpenInEditorButton.js'

export interface FileActionsMenuProps {
  readonly picker: ExternalEditorPicker
  readonly pending: boolean
  readonly writable: boolean
  readonly onOpen: (editor?: CheckoutEditor) => void
  readonly onReveal: () => void
  readonly onCopyPath: () => void
  readonly onReference: () => void
  readonly onDownload: () => void
  readonly onSave: () => void
}

export function FileActionsMenu(props: FileActionsMenuProps): React.JSX.Element {
  const { picker, pending } = props
  const saveShortcut = submitModifier === '⌘' ? '⌘S' : 'Ctrl+S'
  return (
    <DropdownMenu>
      <TextTooltip
        label="More file actions"
        trigger={
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label="File actions" />}>
            <MoreHorizontal />
          </DropdownMenuTrigger>
        }
      />
      <DropdownMenuContent align="end" className="w-56">
        {isMachineAtHand() && (
          <>
            <DropdownMenuGroup>
              <DropdownMenuLabel>Open</DropdownMenuLabel>
              <DropdownMenuItem disabled={pending || picker.preferred === null} onClick={() => props.onOpen()}>
                {picker.preferred ? (
                  <EditorIcon icon={picker.preferred.icon} className="size-4" />
                ) : (
                  <SquareArrowOutUpRight />
                )}
                {picker.preferred ? `Open in ${picker.preferred.label}` : 'Open in editor'}
              </DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <SquareArrowOutUpRight />
                  Open with
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-52">
                  <EditorMenuItems picker={picker} disabled={pending} onOpen={props.onOpen} />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuItem disabled={pending} onClick={props.onReveal}>
                <FolderOpen />
                Reveal in {fileManagerName}
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuGroup>
          <DropdownMenuLabel>File</DropdownMenuLabel>
          <DropdownMenuItem onClick={props.onReference}>
            <MessageSquarePlus />
            Add to chat
          </DropdownMenuItem>
          <DropdownMenuItem onClick={props.onCopyPath}>
            <Copy />
            Copy file path
          </DropdownMenuItem>
          {isMachineAtHand() && (
            <DropdownMenuItem disabled={pending} onClick={props.onDownload}>
              <Download />
              Download file
            </DropdownMenuItem>
          )}
          {props.writable && (
            <DropdownMenuItem onClick={props.onSave}>
              <Save />
              Save file
              <DropdownMenuShortcut>{saveShortcut}</DropdownMenuShortcut>
            </DropdownMenuItem>
          )}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
