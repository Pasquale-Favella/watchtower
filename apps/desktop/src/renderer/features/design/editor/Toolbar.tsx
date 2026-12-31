import { Button } from '@/renderer/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/renderer/components/ui/tooltip'

import type { CanvasPlace } from './canvas-commands'
import { InsertComponent } from './InsertComponent'
import { TOOLS } from './tools/registry'
import { useSelection, useTool } from './use-editor'

export function Toolbar({ place, onChosen }: { readonly place: CanvasPlace; readonly onChosen: () => void }) {
  const { selection } = useSelection(place.designId)
  const { tool, setTool } = useTool()
  return (
    <div
      role="toolbar"
      aria-label="Tools"
      className="bg-popover pointer-events-auto flex items-center gap-0.5 rounded-xl border p-1 shadow-md"
    >
      {TOOLS.map(({ id, label, shortcut, icon: Icon }) => (
        <Tooltip key={id}>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant={tool === id ? 'default' : 'ghost'}
                size="icon-sm"
                aria-label={label}
                aria-pressed={tool === id}
                aria-keyshortcuts={shortcut}
                onClick={() => {
                  setTool(id)
                  onChosen()
                }}
              >
                <Icon />
              </Button>
            }
          />
          <TooltipContent>
            {label} <span className="opacity-60">{shortcut}</span>
          </TooltipContent>
        </Tooltip>
      ))}
      <InsertComponent place={place} disabled={selection.screenIds.length !== 1} onInserted={onChosen} />
    </div>
  )
}
