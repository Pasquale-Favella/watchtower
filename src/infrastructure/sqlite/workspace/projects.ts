import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import type { Outbox } from '@/infrastructure/sqlite/workspace/outbox.js'
import type { ProjectReads } from '@/infrastructure/sqlite/workspace/project-reads.js'
import { matchesReceipt, receiptFingerprint, type Receipts } from '@/infrastructure/sqlite/workspace/receipts.js'
import {
  decodeInput,
  decodeJson,
  encode,
  payloadColumn,
  safeError,
  storedData,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import {
  type Project,
  projectSchema,
  type WorkspaceCheckout,
  workspaceCheckoutSchema,
} from '@/shared/schemas/workspace.js'
import { MANAGED_PROJECT_FOLDER, type RegisterProjectWithPreparation } from '@/shared/schemas/workspace-projects.js'
import {
  AGENT_RUN_BLOCKS_GIT_INITIALIZATION,
  checkoutRegistrationReceiptSchema,
  type ConvertDirectoryProjectCommand,
  convertDirectoryProjectCommandSchema,
  GIT_INITIALIZATION_BLOCKS_AGENT_RUN,
  GIT_INITIALIZATION_IN_PROGRESS,
  projectRegistrationReceiptSchema,
  registerCheckoutCommandSchema,
  registerProjectCommandSchema,
} from '@/shared/schemas/workspace-store.js'

const decodeConvertDirectoryProject = decodeInput(
  convertDirectoryProjectCommandSchema,
  'Git conversion data is invalid',
)
const decodeRegisterProject = decodeInput(registerProjectCommandSchema, 'Project registration data is invalid')
const decodeRegisterCheckout = decodeInput(registerCheckoutCommandSchema, 'Checkout registration data is invalid')
// Normalize a validated command's project and checkout; a failure stays unmapped (database-unavailable), as before.
const decodeProject = Schema.decodeEffect(projectSchema)
const decodeCheckout = Schema.decodeEffect(workspaceCheckoutSchema)

// Row schemas of this module's queries. Columns are aliased to camelCase in SQL so a row decodes straight into them.
// Main checkout candidates keep their payload as text: the count is checked before the one survivor is decoded.
const checkoutPayloadTextRow = Schema.Struct({ payload: Schema.String })
const conversationProjectRow = Schema.Struct({ projectId: Schema.String })

export function makeProjects(
  ctx: WorkspaceStoreContext,
  deps: Pick<Receipts, 'lookupReceipt'> & Pick<ProjectReads, 'getProject'> & Pick<Outbox, 'enqueueFollowUpPump'>,
) {
  const { sql, guard, fs, path } = ctx
  const { lookupReceipt, getProject, enqueueFollowUpPump } = deps

  const findProject = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: payloadColumn(projectSchema),
    execute: projectId => sql`SELECT payload FROM workspace_project WHERE id = ${projectId}`,
  })

  const findReusableProject = SqlSchema.findOneOption({
    Request: Schema.Struct({ repositoryIdentity: Schema.NullOr(Schema.String), path: Schema.String }),
    Result: payloadColumn(projectSchema),
    execute: ({ repositoryIdentity, path }) => sql`
      SELECT p.id, p.payload FROM workspace_project p
      WHERE json_extract(p.payload, '$.archivedAt') IS NULL AND (
        json_extract(p.payload, '$.repositoryIdentity') = ${repositoryIdentity}
        OR EXISTS (
          SELECT 1 FROM workspace_checkout c
          WHERE c.project_id = p.id
            AND json_extract(c.payload, '$.kind') IN ('main', 'directory')
            AND json_extract(c.payload, '$.scratchConversationId') IS NULL
            AND (${repositoryIdentity} IS NULL OR json_extract(c.payload, '$.kind') = 'directory')
            AND json_extract(c.payload, '$.archivedAt') IS NULL
            AND json_extract(c.payload, '$.path') = ${path}
        )
      )
      ORDER BY (json_extract(p.payload, '$.repositoryIdentity') = ${repositoryIdentity}) DESC, p.id
      LIMIT 1`,
  })

  const findActiveMainCheckouts = SqlSchema.findAll({
    Request: Schema.String,
    Result: checkoutPayloadTextRow,
    execute: projectId =>
      sql`SELECT payload FROM workspace_checkout WHERE project_id = ${projectId} AND json_extract(payload, '$.kind') IN ('main', 'directory') AND json_extract(payload, '$.scratchConversationId') IS NULL AND json_extract(payload, '$.archivedAt') IS NULL ORDER BY id LIMIT 2`,
  })

  const findConversationProject = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: conversationProjectRow,
    execute: conversationId => sql`
      SELECT t.project_id AS "projectId" FROM workspace_conversation c JOIN workspace_task t ON t.id = c.task_id
      WHERE c.id = ${conversationId}
    `,
  })

  const findChatFolderCheckout = SqlSchema.findOneOption({
    Request: Schema.Struct({ projectId: Schema.String, conversationId: Schema.String }),
    Result: payloadColumn(workspaceCheckoutSchema),
    execute: ({ projectId, conversationId }) => sql`
      SELECT payload FROM workspace_checkout
      WHERE project_id = ${projectId} AND json_extract(payload, '$.scratchConversationId') = ${conversationId}
      LIMIT 1
    `,
  })

  const reserveGitInitialization: WorkspaceStore['Service']['reserveGitInitialization'] = (path, reservationId) =>
    guard(
      sql.withTransaction(
        Effect.gen(function* () {
          const active = yield* sql`
            SELECT 1 FROM workspace_dispatch_intent i
            JOIN workspace_checkout c ON c.id = i.checkout_id
            WHERE json_extract(c.payload, '$.path') = ${path}
              AND i.state NOT IN ('settled', 'failed')
            LIMIT 1`
          if (active.length > 0) return yield* safeError('admission-conflict', AGENT_RUN_BLOCKS_GIT_INITIALIZATION)
          const existing = yield* sql`SELECT 1 FROM workspace_git_initialization WHERE path = ${path}`
          if (existing.length > 0) return yield* safeError('admission-conflict', GIT_INITIALIZATION_IN_PROGRESS)
          yield* sql`INSERT INTO workspace_git_initialization (path, reservation_id) VALUES (${path}, ${reservationId})`
        }),
      ),
    )

  // A follow-up queued while the folder was being claimed waited for this release, so the release owes a pump.
  const releaseGitInitialization: WorkspaceStore['Service']['releaseGitInitialization'] = (path, reservationId) =>
    guard(
      sql.withTransaction(
        Effect.gen(function* () {
          const released =
            yield* sql`DELETE FROM workspace_git_initialization WHERE path = ${path} AND reservation_id = ${reservationId} RETURNING path`
          if (released.length > 0) yield* enqueueFollowUpPump('git-initialized')
        }),
      ),
    )

  const checkCheckoutAdmission = Effect.fnUntraced(function* (checkoutId: string) {
    const initializing = yield* sql`
      SELECT 1 FROM workspace_checkout c
      JOIN workspace_git_initialization g ON g.path = json_extract(c.payload, '$.path')
      WHERE c.id = ${checkoutId}`
    if (initializing.length > 0) return yield* safeError('admission-conflict', GIT_INITIALIZATION_BLOCKS_AGENT_RUN)
  })

  const checkProjectPathMembership = Effect.fnUntraced(function* (
    path: string,
    membership?: { readonly scratch: boolean; readonly coach: boolean; readonly projectId: string },
  ) {
    const conflictingPath = yield* sql`
      SELECT 1 FROM workspace_checkout c JOIN workspace_project p ON p.id = c.project_id
      WHERE json_extract(c.payload, '$.path') = ${path}
        AND (
          COALESCE(json_extract(p.payload, '$.isScratch'), 0) <> ${Number(membership?.scratch ?? false)}
          OR COALESCE(json_extract(p.payload, '$.isCoach'), 0) <> ${Number(membership?.coach ?? false)}
          OR (${membership?.projectId ?? null} IS NOT NULL AND p.id <> ${membership?.projectId ?? null})
        )
      LIMIT 1`
    if (conflictingPath.length > 0)
      return yield* safeError(
        'membership-conflict',
        membership ? 'Chat checkout identity is invalid.' : MANAGED_PROJECT_FOLDER,
      )
  })

  const persistGitConversion = Effect.fnUntraced(function* (
    project: Project,
    mainCheckout: WorkspaceCheckout,
    repository: Omit<NonNullable<ConvertDirectoryProjectCommand['repository']>, 'checkoutId'>,
  ) {
    if (project.isScratch || project.isCoach) return yield* safeError('membership-conflict', MANAGED_PROJECT_FOLDER)
    if (project.archivedAt || mainCheckout.archivedAt)
      return yield* safeError('membership-conflict', 'Archived projects cannot be converted')
    if (mainCheckout.path !== repository.path)
      return yield* safeError('membership-conflict', 'Repository main checkout path differs from its registration')
    if (mainCheckout.kind === 'main' && project.repositoryIdentity === repository.identity)
      return { project, mainCheckout }
    if (
      project.repositoryIdentity !== undefined ||
      mainCheckout.kind !== 'directory' ||
      mainCheckout.branch !== undefined
    )
      return yield* safeError('membership-conflict', 'The project must have a directory main checkout')
    const existing = yield* sql`
      SELECT id FROM workspace_project
      WHERE json_extract(payload, '$.archivedAt') IS NULL
        AND json_extract(payload, '$.repositoryIdentity') = ${repository.identity}
      LIMIT 1`
    if (existing.length > 0) return yield* safeError('membership-conflict', 'Repository is already registered')
    const gitProject = { ...project, repositoryIdentity: repository.identity, updatedAt: repository.updatedAt }
    const gitCheckout = { ...mainCheckout, kind: 'main' as const, branch: repository.branch }
    yield* sql`UPDATE workspace_project SET payload = ${encode(gitProject)} WHERE id = ${project.id}`
    yield* sql`UPDATE workspace_checkout SET payload = ${encode(gitCheckout)} WHERE id = ${mainCheckout.id}`
    return { project: gitProject, mainCheckout: gitCheckout }
  })

  const convertDirectoryProject = (input: ConvertDirectoryProjectCommand) =>
    guard(
      Effect.gen(function* () {
        const command = yield* decodeConvertDirectoryProject(input)
        const { commandId, projectId, repository } = command
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { key: commandKey, prior } = yield* lookupReceipt(commandId)
            if (prior[0]) {
              if (!matchesReceipt(String(prior[0].fingerprint), 'convertDirectoryProject', command))
                return yield* safeError('command-conflict', 'Command ID was already used with different input')
              const receipt = yield* decodeJson(projectRegistrationReceiptSchema)(String(prior[0].payload))
              return { ...receipt, replayed: true }
            }
            if (!repository) return yield* safeError('not-found', 'Git initialization receipt was not found')
            const { project, mainCheckout } = yield* getProject(projectId, { limit: 1 })
            if (mainCheckout.id !== repository.checkoutId)
              return yield* safeError('membership-conflict', 'The project main checkout has changed')
            const converted = yield* persistGitConversion(project, mainCheckout, repository)
            const result = { ...converted, commandId, replayed: false, reused: true }
            yield* sql`INSERT INTO workspace_command_receipt (command_id, fingerprint, payload) VALUES (${commandKey}, ${receiptFingerprint('convertDirectoryProject', command)}, ${encode(result)})`
            return result
          }),
        )
      }),
    )

  const registerNewOrExistingProject = ({ prepareDirectory, ...registration }: RegisterProjectWithPreparation) =>
    guard(
      Effect.gen(function* () {
        yield* decodeRegisterProject(registration)
        const { project: requestedProject } = registration
        const scratch = requestedProject.isScratch || requestedProject.id === 'workspace-scratch-project'
        const coach = requestedProject.isCoach || requestedProject.id === 'workspace-coach-project'
        const managed = scratch || coach
        const membershipConflict = safeError(
          'membership-conflict',
          managed ? 'Chat checkout identity is invalid.' : MANAGED_PROJECT_FOLDER,
        )
        const matchesMembership = (project: typeof requestedProject) =>
          Boolean(project.isScratch) === scratch &&
          Boolean(project.isCoach) === coach &&
          (!managed || project.id === requestedProject.id)

        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const commandId = registration.commandId ?? `internal:registerProject:${requestedProject.id}`
            const { key: commandKey, prior } = yield* lookupReceipt(commandId)
            const repositoryIdentity = requestedProject.repositoryIdentity ?? null
            if (prior[0]) {
              const savedFingerprint = String(prior[0].fingerprint)
              const matches = matchesReceipt(savedFingerprint, 'registerProject', registration)
              // A directory registration remains replayable if a retry now resolves the same path as Git.
              const matchesDirectoryIntent =
                !matches &&
                repositoryIdentity !== null &&
                matchesReceipt(savedFingerprint, 'registerProject', {
                  ...registration,
                  project: { ...requestedProject, repositoryIdentity: undefined },
                })
              if (!matches && !matchesDirectoryIntent)
                return yield* safeError('command-conflict', 'Command ID was already used with different input')
              const receipt = yield* decodeJson(projectRegistrationReceiptSchema)(String(prior[0].payload))
              if (!matches && receipt.mainCheckout.kind !== 'directory')
                return yield* safeError('command-conflict', 'Command ID was already used with different input')
              if (!matchesMembership(receipt.project)) return yield* membershipConflict
              return { ...receipt, replayed: true }
            }
            const command = prepareDirectory
              ? {
                  ...registration,
                  mainCheckout: { ...registration.mainCheckout, path: yield* prepareDirectory },
                }
              : registration
            yield* checkProjectPathMembership(
              command.mainCheckout.path,
              managed ? { scratch, coach, projectId: requestedProject.id } : undefined,
            )

            // Both decode failures and query failures end as database-unavailable, so decoding the command's own
            // values before the lookup keeps every outcome of the lookup's eager row decode unchanged.
            let project = yield* decodeProject(command.project)
            let mainCheckout = yield* decodeCheckout({
              ...command.mainCheckout,
              projectId: project.id,
            })
            const existing = yield* findReusableProject({ repositoryIdentity, path: command.mainCheckout.path }).pipe(
              storedData,
            )
            if (Option.isSome(existing)) {
              project = existing.value.payload
              if (!matchesMembership(project)) return yield* membershipConflict
              const checkouts = yield* findActiveMainCheckouts(project.id)
              if (checkouts.length !== 1)
                return yield* safeError('membership-conflict', 'Repository has no unambiguous active main checkout')
              mainCheckout = yield* decodeJson(workspaceCheckoutSchema)(checkouts[0].payload)
              // Never relocate an existing project implicitly; active sessions may still own its old path.
              if (mainCheckout.path !== command.mainCheckout.path)
                return yield* safeError(
                  'membership-conflict',
                  'Repository main checkout path differs from its registration',
                )
              if (repositoryIdentity !== null && mainCheckout.kind === 'directory') {
                const converted = yield* persistGitConversion(project, mainCheckout, {
                  path: command.mainCheckout.path,
                  identity: repositoryIdentity,
                  branch: command.mainCheckout.branch,
                  updatedAt: requestedProject.updatedAt,
                })
                project = converted.project
                mainCheckout = converted.mainCheckout
              }
            } else {
              yield* sql`INSERT INTO workspace_project (id, payload) VALUES (${project.id}, ${encode(project)})`
              yield* sql`INSERT INTO workspace_checkout (id, project_id, payload) VALUES (${mainCheckout.id}, ${project.id}, ${encode(mainCheckout)})`
            }
            const result = { commandId, project, mainCheckout, replayed: false, reused: Option.isSome(existing) }
            yield* sql`INSERT INTO workspace_command_receipt (command_id, fingerprint, payload) VALUES (${commandKey}, ${receiptFingerprint('registerProject', command)}, ${encode(result)})`
            return result
          }),
        )
      }),
    )

  const registerCheckout = (command: Parameters<WorkspaceStore['Service']['registerCheckout']>[0]) =>
    guard(
      Effect.gen(function* () {
        yield* decodeRegisterCheckout(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { key: commandKey, prior } = yield* lookupReceipt(command.commandId)
            if (prior[0]) {
              if (!matchesReceipt(String(prior[0].fingerprint), 'registerCheckout', command))
                return yield* safeError('command-conflict', 'Command ID was already used with different input')
              return {
                ...(yield* decodeJson(checkoutRegistrationReceiptSchema)(String(prior[0].payload))),
                replayed: true,
              }
            }
            const projectRow = yield* findProject(command.checkout.projectId).pipe(storedData)
            if (Option.isNone(projectRow)) return yield* safeError('not-found', 'Project was not found')
            const project = projectRow.value.payload
            if (project.archivedAt)
              return yield* safeError('membership-conflict', 'Archived projects take no checkouts')
            if (command.checkout.kind === 'directory' && !project.isScratch)
              return yield* safeError('membership-conflict', 'Chat folders require the No project context')
            let checkout = yield* decodeCheckout(command.checkout)
            const owner = checkout.scratchConversationId
            let reused = false
            if (owner) {
              const membership = yield* findConversationProject(owner)
              if (Option.getOrUndefined(membership)?.projectId !== project.id)
                return yield* safeError(
                  'membership-conflict',
                  'Chat folder must belong to a Conversation in this Project',
                )
              const { mainCheckout } = yield* getProject(project.id, { limit: 1 })
              const invalidPath = safeError(
                'membership-conflict',
                'Chat folder must be a canonical child of the No project root',
              )
              if (path.resolve(checkout.path) !== checkout.path || path.dirname(checkout.path) !== mainCheckout.path)
                return yield* invalidPath
              const root = yield* fs.realPath(mainCheckout.path).pipe(Effect.mapError(() => invalidPath))
              const folder = yield* fs.realPath(checkout.path).pipe(Effect.mapError(() => invalidPath))
              const info = yield* fs.stat(folder).pipe(Effect.mapError(() => invalidPath))
              if (root !== mainCheckout.path || folder !== checkout.path || info.type !== 'Directory')
                return yield* invalidPath
              const existing = yield* findChatFolderCheckout({ projectId: project.id, conversationId: owner }).pipe(
                storedData,
              )
              if (Option.isSome(existing)) {
                checkout = existing.value.payload
                reused = true
              }
            }
            if (!reused) {
              const samePath =
                yield* sql`SELECT id FROM workspace_checkout WHERE project_id = ${project.id} AND json_extract(payload, '$.path') = ${checkout.path} AND json_extract(payload, '$.archivedAt') IS NULL LIMIT 1`
              if (samePath[0]) return yield* safeError('membership-conflict', 'Checkout path is already registered')
              yield* sql`INSERT INTO workspace_checkout (id, project_id, payload) VALUES (${checkout.id}, ${project.id}, ${encode(checkout)})`
            }
            const result = { commandId: command.commandId, checkout, replayed: reused }
            yield* sql`INSERT INTO workspace_command_receipt (command_id, fingerprint, payload) VALUES (${commandKey}, ${receiptFingerprint('registerCheckout', command)}, ${encode(result)})`
            return result
          }),
        )
      }),
    )

  return {
    reserveGitInitialization,
    releaseGitInitialization,
    checkCheckoutAdmission,
    checkProjectPathMembership,
    convertDirectoryProject,
    registerNewOrExistingProject,
    registerCheckout,
  }
}

export type Projects = ReturnType<typeof makeProjects>
