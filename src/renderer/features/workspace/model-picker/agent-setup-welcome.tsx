import { WatchtowerGreeting } from '@/renderer/components/mascot/WatchtowerGreeting.js'
import { Button } from '@/renderer/components/ui/button'
import { useOpenProvidersSettings } from '@/renderer/features/updates/use-providers-navigation.js'

import { agentSetupCopy, type AgentSetupState } from './agent-setup-state.js'

export function AgentSetupWelcome({
  state,
  onClose,
}: {
  readonly state: AgentSetupState
  /** Closes the picker when Settings opens. */
  readonly onClose?: () => void
}): React.JSX.Element {
  const copy = agentSetupCopy(state)
  const openProvidersSettings = useOpenProvidersSettings()
  function openProviders(): void {
    // When every agent is off, open on the first one that was turned off: that is the one to turn back on.
    openProvidersSettings(state.kind === 'all-disabled' ? state.disabled[0] : undefined)
    onClose?.()
  }
  return (
    <div className="bg-muted/40 flex min-w-0 flex-1 flex-col items-center justify-center gap-3 px-8 py-5 text-center">
      <WatchtowerGreeting aria-hidden className="text-primary size-24 shrink-0" />
      <div className="space-y-1.5">
        <h3 className="text-sm font-medium">{copy.title}</h3>
        <p className="text-muted-foreground text-xs leading-relaxed">{copy.body}</p>
      </div>
      {copy.settingsAction && (
        <Button type="button" variant="outline" size="sm" onClick={openProviders}>
          {copy.settingsAction}
        </Button>
      )}
    </div>
  )
}
