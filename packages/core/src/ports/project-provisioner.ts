import type {
  ProjectRemoteSource,
  ProjectSetupError,
  RemoteRepository,
  RemoteSourceReadiness,
} from '@watchtower/shared/schemas/workspace-projects'
import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'

export { ProjectSetupError } from '@watchtower/shared/schemas/workspace-projects'

export class ProjectProvisioner extends Context.Service<
  ProjectProvisioner,
  {
    /** The first commit is best-effort. */
    readonly initialize: (path: string, name: string) => Effect.Effect<void, ProjectSetupError>
    readonly initializeInPlace: (path: string) => Effect.Effect<void, ProjectSetupError>
    /** The destination must be missing or empty. */
    readonly clone: (source: ProjectRemoteSource, destinationPath: string) => Effect.Effect<void, ProjectSetupError>
    /** Creates a private repository; a checkout that already has `origin` is left alone. */
    readonly publishToGitHub: (path: string, name: string) => Effect.Effect<void, ProjectSetupError>
    readonly lookupGitHubRepository: (repository: string) => Effect.Effect<RemoteRepository, ProjectSetupError>
    readonly readiness: Effect.Effect<RemoteSourceReadiness>
  }
>()('watchtower/core/ProjectProvisioner') {}
