import { ForgePullRequestAdapters } from '@watchtower/core/ports/forge-pull-requests'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { makeAzureDevOpsAdapter } from './azure-devops.js'
import { makeBitbucketAdapter } from './bitbucket.js'
import { makeForgejoAdapter } from './forgejo.js'
import { makeGitHubAdapter } from './github.js'
import { makeGitLabAdapter } from './gitlab.js'

/** Every forge's pull request adapter. Requires CommandRunner, FileSystem and an HttpClient. */
export const ForgePullRequestAdaptersLive = Layer.effect(
  ForgePullRequestAdapters,
  Effect.all({
    github: makeGitHubAdapter,
    gitlab: makeGitLabAdapter,
    bitbucket: makeBitbucketAdapter,
    'azure-devops': makeAzureDevOpsAdapter,
    forgejo: makeForgejoAdapter,
  }),
)
