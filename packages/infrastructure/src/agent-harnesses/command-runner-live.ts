import * as Layer from 'effect/Layer'

import { NodePlatformLive } from '../platform/platform-live.js'
import { CommandRunnerLive } from '../process/command-runner.js'

/** For tests and the standalone auth probe; production roots provide their shared ChildProcessSpawner. */
export const CommandRunnerLiveLayer = CommandRunnerLive.pipe(Layer.provide(NodePlatformLive))
