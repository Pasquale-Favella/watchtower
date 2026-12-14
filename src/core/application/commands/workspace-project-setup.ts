import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Path from 'effect/Path'
import * as Schema from 'effect/Schema'

import { WorkspaceProjects } from '@/core/application/commands/workspace-projects.js'
import { CheckoutResolver } from '@/core/ports/checkout-resolver.js'
import { ProjectProvisioner } from '@/core/ports/project-provisioner.js'
import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import { CheckoutResolverError } from '@/shared/schemas/checkout.js'
import {
  type CloneWorkspaceProject,
  cloneWorkspaceProjectSchema,
  type CreateWorkspaceProject,
  createWorkspaceProjectSchema,
  type ProjectSetupError,
  type RemoteRepository,
  type RemoteSourceReadiness,
  type WorkspaceProjectRegistration,
} from '@/shared/schemas/workspace-projects.js'
import type { WorkspaceStoreError } from '@/shared/schemas/workspace-store.js'

const decodeUnknownEffectCloneWorkspaceProject = Schema.decodeUnknownEffect(cloneWorkspaceProjectSchema)

const decodeUnknownEffectCreateWorkspaceProject = Schema.decodeUnknownEffect(createWorkspaceProjectSchema)

type SetupFailure = ProjectSetupError | CheckoutResolverError | WorkspaceStoreError

export class WorkspaceProjectSetup extends Context.Service<
  WorkspaceProjectSetup,
  {
    readonly create: (request: CreateWorkspaceProject) => Effect.Effect<WorkspaceProjectRegistration, SetupFailure>
    readonly clone: (request: CloneWorkspaceProject) => Effect.Effect<WorkspaceProjectRegistration, SetupFailure>
    readonly lookupGitHubRepository: (repository: string) => Effect.Effect<RemoteRepository, ProjectSetupError>
    readonly readiness: Effect.Effect<RemoteSourceReadiness>
  }
>()('watchtower/core/application/WorkspaceProjectSetup') {}

const invalid = () => new CheckoutResolverError({ code: 'invalid-input', message: 'Project setup is invalid.' })

/** Folder preparation runs before registration and is safe to repeat under the same command ID:
 * the provisioner skips `git init` in a repository, a clone already holding that source, and an existing `origin`.
 */
export const WorkspaceProjectSetupLive = Layer.effect(
  WorkspaceProjectSetup,
  Effect.gen(function* () {
    const projects = yield* WorkspaceProjects
    const provisioner = yield* ProjectProvisioner
    const resolver = yield* CheckoutResolver
    const store = yield* WorkspaceStore
    const path = yield* Path.Path

    const checkSetupPath = Effect.fnUntraced(function* (target: string) {
      const canonicalPath = yield* resolver.resolve(target, 'directory').pipe(
        Effect.map(checkout => checkout.canonicalPath),
        Effect.catch(error =>
          error.code === 'path-missing' || error.code === 'not-a-directory'
            ? Effect.succeed(path.resolve(target))
            : Effect.fail(error),
        ),
      )
      yield* store.checkUnmanagedProjectPath(canonicalPath)
    })

    const create = Effect.fn('WorkspaceProjectSetup.create')(function* (input: CreateWorkspaceProject) {
      const { publish, ...registration } = yield* decodeUnknownEffectCreateWorkspaceProject(input).pipe(
        Effect.mapError(invalid),
      )
      yield* checkSetupPath(registration.path)
      yield* provisioner.initialize(registration.path, registration.name)
      if (publish === 'github-private') yield* provisioner.publishToGitHub(registration.path, registration.name)
      return yield* projects.register(registration)
    })

    const clone = Effect.fn('WorkspaceProjectSetup.clone')(function* (input: CloneWorkspaceProject) {
      const { source, ...registration } = yield* decodeUnknownEffectCloneWorkspaceProject(input).pipe(
        Effect.mapError(invalid),
      )
      yield* checkSetupPath(registration.path)
      yield* provisioner.clone(source, registration.path)
      return yield* projects.register(registration)
    })

    return WorkspaceProjectSetup.of({
      create,
      clone,
      lookupGitHubRepository: provisioner.lookupGitHubRepository,
      readiness: provisioner.readiness,
    })
  }),
)
