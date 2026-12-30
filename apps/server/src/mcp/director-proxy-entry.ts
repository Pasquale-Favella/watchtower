import * as NodeRuntime from '@effect/platform-node/NodeRuntime'

import { runHttpMcpStdioProxy } from './http-stdio-proxy.js'

NodeRuntime.runMain(
  runHttpMcpStdioProxy({
    serverName: 'watchtower-director',
    urlVariable: 'WATCHTOWER_DIRECTOR_MCP_URL',
    tokenVariable: 'WATCHTOWER_DIRECTOR_MCP_TOKEN',
  }),
)
