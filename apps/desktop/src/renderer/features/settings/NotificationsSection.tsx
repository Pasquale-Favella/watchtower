import { Card } from '@/renderer/components/ui/card'
import { Switch } from '@/renderer/components/ui/switch'
import { reportCommand } from '@/renderer/platform/lib/error-toast'
import type { PushState } from '@/renderer/platform/lib/push'

import { useNotifications } from './use-notifications'

const ID = 'browser-notifications'

const HELP: Readonly<Record<PushState, string>> = {
  on: 'This device tells you when an agent waits for you or finishes, also when Watchtower is closed.',
  off: 'Know when an agent waits for you or finishes, also when Watchtower is closed.',
  blocked: 'This browser blocks them. Allow notifications for Watchtower in its settings, then come back.',
  install: 'First choose Share, then Add to Home Screen, and open Watchtower from there.',
  insecure: 'They need an HTTPS address. Run "watchtower pair" on the computer to see how to get one.',
  unsupported: 'This browser does not support them.',
}

export function NotificationsSection(): React.JSX.Element {
  const { state, changing, set } = useNotifications()
  return (
    <Card className="flex-row items-start justify-between gap-3 px-4 py-3">
      <div className="min-w-0">
        <label htmlFor={ID} className="text-foreground text-[12.5px] font-medium">
          Notifications
        </label>
        <p id={`${ID}-help`} className="text-muted-foreground mt-0.5 text-[11px] leading-snug">
          {state === null ? 'Watchtower has not answered yet.' : HELP[state]}
        </p>
      </div>
      <Switch
        id={ID}
        aria-describedby={`${ID}-help`}
        checked={state === 'on'}
        disabled={changing || (state !== 'on' && state !== 'off')}
        onCheckedChange={on => void reportCommand('settings:notifications', "Couldn't change notifications", set(on))}
      />
    </Card>
  )
}
