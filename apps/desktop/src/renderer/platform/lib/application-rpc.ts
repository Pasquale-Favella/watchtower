import { createApplicationAtomRpc } from '@/renderer/platform/lib/atom-rpc.js'
import { RendererProtocolLayer } from '@/renderer/platform/lib/rpc-connection.js'
import { runtime } from '@/renderer/platform/renderer-runtime.js'

/** Shared protocol layer for the application client and renderer connection-state consumer. */
export const ApplicationProtocolLayer = RendererProtocolLayer

/** Stable application client; its AtomRpc runtime is owned by the renderer root. */
export const ApplicationClient = createApplicationAtomRpc(runtime, ApplicationProtocolLayer)
