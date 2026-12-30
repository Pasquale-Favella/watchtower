import { Button } from '@/renderer/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/renderer/components/ui/tooltip'

import { TOOLS } from './tools/registry'
import { useTool } from './use-editor'

export function Toolbar({ onChosen }: { readonly onChosen: () => void }) {
  const { tool, setTool } = useTool()
  return (
    <div
      role="toolbar"
      aria-label="Tools"
      className="bg-popover absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-xl border p-1 shadow-md"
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
    </div>
  )
}
