import { TooltipProvider } from '@/renderer/components/ui/tooltip'
import { OrbPanel } from '@/renderer/orb/OrbPanel'
import { useOrbPanelAppStore, useOrbPanelBootstrap } from '@/renderer/orb/panel-hooks'
import { useOrbPanelReveal } from '@/renderer/orb/use-orb-panel-reveal'

/** Stays rendered while main hides its window, so opening is instant. */
export function OrbPanelApp() {
  useOrbPanelBootstrap()
  const { expanded, request, panelPainted } = useOrbPanelAppStore()
  const rootRef = useOrbPanelReveal(expanded, panelPainted)

  return (
    <TooltipProvider delay={300}>
      <div
        ref={rootRef}
        tabIndex={-1}
        className="text-foreground h-full w-full p-1 font-sans outline-none"
        onKeyDown={event => {
          if (event.key === 'Escape' && expanded) void request('fold')
        }}
      >
        <OrbPanel className="h-full w-full" />
      </div>
    </TooltipProvider>
  )
}
