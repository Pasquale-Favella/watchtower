import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import {
  type ApplyDesignLibraryCommand,
  applyDesignLibraryCommandSchema,
  DESIGN_COMPONENTS_MAX,
  designComponentContentSchema,
  designComponentRefSchema,
  designComponentSchema,
  type DesignLibrary,
  type DesignLibraryOperation,
  designLibraryUseSchema,
  designPropertyLabelsSchema,
  designTokenSetSchema,
  knownLabels,
  libraryUsesOf,
  NO_TOKENS,
  tokensLookSame,
  withPropertyLabel,
} from '@watchtower/shared/schemas/design-library'
import { projectIdSchema } from '@watchtower/shared/schemas/workspace'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { decodeInput, encode, orNotFound, safeError, storedData, type WorkspaceStoreContext } from './store-support.js'

const decodeApply = decodeInput(applyDesignLibraryCommandSchema, 'Design library change is invalid')
const decodeProjectId = decodeInput(projectIdSchema, 'Project identity is invalid')
const decodeRef = decodeInput(designComponentRefSchema, 'Design component revision is invalid')

const tokensRow = Schema.Struct({
  revision: Schema.Number,
  sameSince: Schema.Number,
  tokens: Schema.fromJsonString(designTokenSetSchema),
})
const componentRow = Schema.Struct({
  ...designComponentSchema.fields,
  labels: Schema.fromJsonString(designPropertyLabelsSchema),
})
const contentRow = Schema.Struct({ content: Schema.fromJsonString(designComponentContentSchema) })

/** Replaces what is known about the library parts in a screen's newest version. */
export const writeLibraryUses = ({ sql }: WorkspaceStoreContext) =>
  Effect.fnUntraced(function* (screenId: string, html: string) {
    yield* sql`DELETE FROM workspace_design_screen_use WHERE screen_id = ${screenId}`
    yield* Effect.forEach(
      libraryUsesOf(html),
      ({ componentId, revision, count }) => sql`
        INSERT INTO workspace_design_screen_use (screen_id, component_id, revision, count)
        VALUES (${screenId}, ${componentId ?? ''}, ${revision}, ${count})
      `,
      { discard: true },
    )
  })

export function makeDesignLibrary({ sql, guard }: WorkspaceStoreContext) {
  const findTokens = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: tokensRow,
    execute: projectId => sql`
      SELECT revision, same_since AS "sameSince", tokens FROM workspace_design_tokens WHERE project_id = ${projectId}
    `,
  })

  const findComponents = SqlSchema.findAll({
    Request: Schema.String,
    Result: componentRow,
    execute: projectId => sql`
      SELECT c.id, c.name, c.labels, c.revision, c.updated_at AS "updatedAt",
        COALESCE(SUM(u.count), 0) AS "useCount",
        COALESCE(SUM(CASE WHEN u.revision < c.revision THEN u.count END), 0) AS "outdatedCount"
      FROM workspace_design_component c
      LEFT JOIN workspace_design_screen_use u ON u.component_id = c.id AND u.screen_id IN (
        SELECT s.id FROM workspace_design_screen s JOIN workspace_design d ON d.id = s.design_id
        WHERE d.project_id = ${projectId}
      )
      WHERE c.project_id = ${projectId} AND c.removed_at IS NULL
      GROUP BY c.id ORDER BY c.name COLLATE NOCASE, c.id
    `,
  })

  const findUses = SqlSchema.findAll({
    Request: Schema.String,
    Result: designLibraryUseSchema,
    execute: projectId => sql`
      SELECT s.design_id AS "designId", u.screen_id AS "screenId", NULLIF(u.component_id, '') AS "componentId",
        u.revision, u.count
      FROM workspace_design_screen_use u
      JOIN workspace_design_screen s ON s.id = u.screen_id
      JOIN workspace_design d ON d.id = s.design_id
      LEFT JOIN workspace_design_component c ON c.id = u.component_id AND c.project_id = d.project_id
        AND c.removed_at IS NULL
      WHERE d.project_id = ${projectId} AND (u.component_id = '' OR c.id IS NOT NULL)
      ORDER BY s.design_id, s.position, u.component_id, u.revision
    `,
  })

  const findContent = SqlSchema.findOne({
    Request: designComponentRefSchema,
    Result: contentRow,
    execute: ({ componentId, revision }) => sql`
      SELECT content FROM workspace_design_component_revision
      WHERE component_id = ${componentId} AND number = ${revision}
    `,
  })

  const library = Effect.fnUntraced(function* (projectId: DesignLibrary['projectId']) {
    const project = yield* sql`SELECT 1 FROM workspace_project WHERE id = ${projectId}`
    if (project.length === 0) return yield* safeError('not-found', 'Project does not exist')
    const stored = yield* storedData(findTokens(projectId))
    const { revision, sameSince, tokens } = Option.getOrElse(stored, () => ({
      revision: 0,
      sameSince: 0,
      tokens: NO_TOKENS,
    }))
    const components = yield* storedData(findComponents(projectId))
    return { projectId, tokenRevision: revision, tokenSameSince: sameSince, tokens, components } satisfies DesignLibrary
  })

  const refuseStale = (base: number, current: number) =>
    base === current ? Effect.void : safeError('stale-request', 'The design library has a newer revision')

  const apply = Effect.fnUntraced(function* (command: ApplyDesignLibraryCommand, operation: DesignLibraryOperation) {
    const { projectId, appliedAt } = command
    const current = yield* library(projectId)
    const insertRevision = (id: string, number: number, content: unknown) => sql`
      INSERT INTO workspace_design_component_revision (component_id, number, author, created_at, content)
      VALUES (${id}, ${number}, ${encode(command.author)}, ${appliedAt}, ${encode(content)})
    `
    if (operation._tag === 'writeTokens') {
      yield* refuseStale(operation.baseRevision, current.tokenRevision)
      const revision = current.tokenRevision + 1
      const sameSince = tokensLookSame(current.tokens, operation.tokens) ? current.tokenSameSince : revision
      return yield* sql`
        INSERT INTO workspace_design_tokens (project_id, revision, same_since, tokens, updated_at)
        VALUES (${projectId}, ${revision}, ${sameSince}, ${encode(operation.tokens)}, ${appliedAt})
        ON CONFLICT (project_id) DO UPDATE
        SET revision = excluded.revision, same_since = excluded.same_since, tokens = excluded.tokens, updated_at = excluded.updated_at
      `
    }
    const { componentId } = operation
    if (operation._tag === 'addComponent') {
      const used = yield* sql`SELECT 1 FROM workspace_design_component WHERE id = ${componentId}`
      if (used.length > 0) return yield* safeError('command-conflict', 'Design component identity is already used')
      if (current.components.length >= DESIGN_COMPONENTS_MAX)
        return yield* safeError('admission-conflict', 'The Project has the most components allowed')
      yield* sql`
        INSERT INTO workspace_design_component (id, project_id, name, labels, revision, updated_at)
        VALUES (${componentId}, ${projectId}, ${operation.name}, '{}', 1, ${appliedAt})
      `
      return yield* insertRevision(componentId, 1, operation.content)
    }
    const component = current.components.find(({ id }) => id === componentId)
    if (!component) return yield* safeError('not-found', 'Design component does not exist')
    switch (operation._tag) {
      case 'renameComponent':
        return yield* sql`
          UPDATE workspace_design_component SET name = ${operation.name}, updated_at = ${appliedAt}
          WHERE id = ${componentId}
        `
      case 'renameProperty': {
        const { content } = yield* storedData(findContent({ componentId, revision: component.revision }))
        const named = withPropertyLabel(component.labels, operation.property, operation.option, operation.label)
        const labels = knownLabels(named, content)
        return yield* sql`
          UPDATE workspace_design_component SET labels = ${encode(labels)}, updated_at = ${appliedAt}
          WHERE id = ${componentId}
        `
      }
      case 'writeComponent': {
        yield* refuseStale(operation.baseRevision, component.revision)
        const next = component.revision + 1
        yield* insertRevision(componentId, next, operation.content)
        return yield* sql`
          UPDATE workspace_design_component
          SET revision = ${next}, labels = ${encode(knownLabels(component.labels, operation.content))},
            updated_at = ${appliedAt}
          WHERE id = ${componentId}
        `
      }
      case 'removeComponent':
        // Other components and older screens may still hold it, so its revisions stay.
        return yield* sql`UPDATE workspace_design_component SET removed_at = ${appliedAt} WHERE id = ${componentId}`
    }
  })

  const readDesignLibrary: WorkspaceStore['Service']['readDesignLibrary'] = input =>
    guard(Effect.flatMap(decodeProjectId(input), library))

  const listDesignLibraryUses: WorkspaceStore['Service']['listDesignLibraryUses'] = input =>
    guard(Effect.flatMap(decodeProjectId(input), projectId => storedData(findUses(projectId))))

  const readDesignComponent: WorkspaceStore['Service']['readDesignComponent'] = input =>
    guard(
      Effect.flatMap(decodeRef(input), ref =>
        storedData(findContent(ref).pipe(orNotFound('Design component does not exist'))).pipe(
          Effect.map(({ content }) => content),
        ),
      ),
    )

  const applyDesignLibrary: WorkspaceStore['Service']['applyDesignLibrary'] = input =>
    guard(
      Effect.gen(function* () {
        const command = yield* decodeApply(input)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* Effect.forEach(command.operations, operation => apply(command, operation), { discard: true })
            return yield* library(command.projectId)
          }),
        )
      }),
    )

  return { readDesignLibrary, listDesignLibraryUses, readDesignComponent, applyDesignLibrary }
}
