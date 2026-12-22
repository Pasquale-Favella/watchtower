import * as Effect from 'effect/Effect'

import { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'

/** Main guards the URL. */
export const openExternalAtom = ApplicationClient.runtime.fn((url: string) =>
  Effect.flatMap(ApplicationClient, rpc => rpc('shell:open-external', { url })),
)
