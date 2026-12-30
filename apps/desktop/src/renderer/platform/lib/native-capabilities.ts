import * as Effect from 'effect/Effect'

import { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'
import { isBrowser } from '@/renderer/platform/lib/browser-api.js'

/** The shell guards the URL, and a browser opens it in a tab of its own. */
export const openExternalAtom = ApplicationClient.runtime.fn((url: string) =>
  isBrowser()
    ? Effect.sync(() => {
        if (/^https?:/i.test(url)) window.open(url, '_blank', 'noopener')
      })
    : Effect.flatMap(ApplicationClient, rpc => rpc('shell:open-external', { url })),
)
