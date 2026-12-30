import type { Hotkey } from '@tanstack/react-hotkeys'
import { Check, CloudAlert, Loader2, Redo2, Undo2 } from 'lucide-react'

import { Button } from '@/renderer/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/renderer/components/ui/tooltip'
import { displayShortcut } from '@/renderer/platform/shortcuts'

import type { useEditorActions } from './use-editor'

type Editor = Pick<
  ReturnType<typeof useEditorActions>,
  'undo' | 'redo' | 'undoLabel' | 'redoLabel' | 'saving' | 'settle'
>

export function History({ editor }: { readonly editor: Editor }) {
  const { undo, redo, undoLabel, redoLabel, saving, settle } = editor
  return (
    <div className="flex items-center gap-0.5">
      <SaveState saving={saving} onRetry={() => void settle([])} />
      <HistoryButton label="Undo" shortcut="Mod+Z" step={undoLabel} onClick={undo}>
        <Undo2 />
      </HistoryButton>
      <HistoryButton label="Redo" shortcut="Mod+Shift+Z" step={redoLabel} onClick={redo}>
        <Redo2 />
      </HistoryButton>
    </div>
  )
}

function HistoryButton({
  label,
  shortcut,
  step,
  onClick,
  children,
}: {
  readonly label: string
  readonly shortcut: Hotkey
  readonly step: string | null
  readonly onClick: () => void
  readonly children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            disabled={step === null}
            onClick={onClick}
          >
            {children}
          </Button>
        }
      />
      <TooltipContent>
        {label}
        {step && `: ${step.charAt(0).toLowerCase()}${step.slice(1)}`}{' '}
        <span className="opacity-60">{displayShortcut(shortcut)}</span>
      </TooltipContent>
    </Tooltip>
  )
}

function SaveState({ saving, onRetry }: { readonly saving: Editor['saving']; readonly onRetry: () => void }) {
  if (typeof saving === 'object')
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="text-destructive"
        title={saving.failed}
        onClick={onRetry}
      >
        <CloudAlert data-icon="inline-start" />
        Not saved, try again
      </Button>
    )
  return (
    <span role="status" className="text-muted-foreground flex items-center gap-1 px-2 text-xs">
      {saving === 'saving' ? <Loader2 className="size-3 motion-safe:animate-spin" /> : <Check className="size-3" />}
      {saving === 'saving' ? 'Saving' : 'Saved'}
    </span>
  )
}
