import { createApplicationAtomRpc } from '@/renderer/platform/lib/atom-rpc.js'
import { RendererProtocolLayer } from '@/renderer/platform/lib/rpc-connection.js'
import { runtime } from '@/renderer/platform/renderer-runtime.js'

export const ApplicationProtocolLayer = RendererProtocolLayer

export const ApplicationClient = createApplicationAtomRpc(runtime, ApplicationProtocolLayer)
