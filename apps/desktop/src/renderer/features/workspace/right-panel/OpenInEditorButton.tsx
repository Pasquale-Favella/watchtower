import type { CheckoutEditor } from '@watchtower/shared/rpc/checkout-navigation'
import { Check, ChevronDown, Copy, FolderOpen, RefreshCw, SquareArrowOutUpRight } from 'lucide-react'

import { Button } from '@/renderer/components/ui/button'
import { ButtonGroup } from '@/renderer/components/ui/button-group'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'
import { TextTooltip } from '@/renderer/components/ui/tooltip'

import type { ExternalEditorPicker } from '../checkout-navigation/use-external-editors.js'
import { fileManagerName } from '../platform-labels.js'
import { editorChoices, openUnavailableReason } from './editor-choices.js'
import { EditorIcon } from './editor-icon.js'

interface EditorItemsProps {
  readonly picker: ExternalEditorPicker
  readonly disabled: boolean
  readonly onOpen: (editor: CheckoutEditor) => void
}

/** "Open in" items: one per editor with its mark, the remembered one checked, and a refresh of the list. */
export function EditorMenuItems({ picker, disabled, onOpen }: EditorItemsProps): React.JSX.Element {
  const detected = picker.editors._tag === 'Ready' ? picker.editors.data.length : 0
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>Open in</DropdownMenuLabel>
      {editorChoices(picker).map(choice => (
        <DropdownMenuItem key={choice.id} disabled={disabled} data-editor={choice.id} onClick={() => onOpen(choice.id)}>
          <EditorIcon icon={choice.icon} className="size-4" />
          <span className="min-w-0 flex-1 truncate">{choice.label}</span>
          {picker.preferred?.id === choice.id && (
            <Check aria-label="Preferred" className="text-muted-foreground ml-auto size-3.5" />
          )}
        </DropdownMenuItem>
      ))}
      {picker.editors._tag !== 'Loading' && detected === 0 && (
        <DropdownMenuItem disabled className="text-muted-foreground text-xs">
          No code editors found
        </DropdownMenuItem>
      )}
      <DropdownMenuItem
        disabled={picker.refreshing}
        // Keep the menu open so the refreshed list shows in place.
        closeOnClick={false}
        onClick={picker.refresh}
      >
        <RefreshCw className={picker.refreshing ? 'motion-safe:animate-spin' : undefined} />
        {picker.refreshing ? 'Looking for editors…' : 'Refresh editors'}
      </DropdownMenuItem>
    </DropdownMenuGroup>
  )
}

export interface OpenInEditorButtonProps {
  readonly picker: ExternalEditorPicker
  readonly pending: boolean
  /** Opens the file; with an editor, that editor becomes the remembered one. */
  readonly onOpen: (editor?: CheckoutEditor) => void
  readonly onReveal: () => void
  readonly onCopyPath: () => void
}

/**
 * The split "Open in editor" pill of a file view: the main part opens the file in the remembered editor (its mark and
 * name), the chevron lists the installed editors plus the file manager and the path.
 */
export function OpenInEditorButton(props: OpenInEditorButtonProps): React.JSX.Element {
  const { picker, pending } = props
  const preferred = picker.preferred
  const unavailable = openUnavailableReason(picker)
  const openLabel = preferred ? `Open in ${preferred.label}` : 'Open in editor'
  return (
    <ButtonGroup aria-label="Open in editor" data-slot="file-open-in-editor" className="shrink-0">
      <TextTooltip
        label={unavailable ?? openLabel}
        trigger={
          <Button
            variant="outline"
            size="xs"
            aria-label={openLabel}
            // Focusable while disabled, so the tooltip can still say why.
            focusableWhenDisabled
            disabled={unavailable !== null || pending}
            className="data-disabled:pointer-events-auto data-disabled:cursor-not-allowed data-disabled:opacity-50"
            data-part="primary"
            onClick={() => props.onOpen()}
          >
            {preferred ? <EditorIcon icon={preferred.icon} /> : <SquareArrowOutUpRight />}
            <span className="max-w-28 truncate">{preferred?.label ?? 'Open'}</span>
          </Button>
        }
      />
      <DropdownMenu>
        <TextTooltip
          label="Choose editor"
          trigger={
            <DropdownMenuTrigger
              render={<Button variant="outline" size="icon-xs" aria-label="Choose editor" data-part="menu" />}
            >
              <ChevronDown />
            </DropdownMenuTrigger>
          }
        />
        <DropdownMenuContent align="end" className="w-56">
          <EditorMenuItems picker={picker} disabled={pending} onOpen={props.onOpen} />
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem disabled={pending} onClick={props.onReveal}>
              <FolderOpen />
              Reveal in {fileManagerName}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={props.onCopyPath}>
              <Copy />
              Copy path
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  )
}
