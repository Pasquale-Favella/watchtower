import { moveScreenStatus, resizedScreenStatus } from '@watchtower/core/domain/design/screen-status'
import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import {
  type ApplyDesignCommand,
  applyDesignCommandSchema,
  createDesignCommandSchema,
  DESIGN_COVER_SCREENS,
  DESIGN_PAGES_MAX,
  DESIGN_SCREENS_MAX,
  type DesignDetail,
  designIdSchema,
  type DesignOperation,
  designPageSchema,
  designSchema,
  designScreenChanged,
  designScreenIdSchema,
  designScreenSchema,
  designScreenVersionRefSchema,
  designScreenVersionSchema,
  saveDesignThumbnailSchema,
} from '@watchtower/shared/schemas/design'
import { projectIdSchema } from '@watchtower/shared/schemas/workspace'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { writeLibraryUses } from './design-library.js'
import { decodeInput, encode, orNotFound, safeError, storedData, type WorkspaceStoreContext } from './store-support.js'

const decodeCreate = decodeInput(createDesignCommandSchema, 'Design is invalid')
const decodeApply = decodeInput(applyDesignCommandSchema, 'Design change is invalid')
const decodeDesignId = decodeInput(designIdSchema, 'Design identity is invalid')
const decodeScreenId = decodeInput(designScreenIdSchema, 'Design screen identity is invalid')
const decodeProjectId = decodeInput(projectIdSchema, 'Project identity is invalid')
const decodeThumbnail = decodeInput(saveDesignThumbnailSchema, 'Design image is invalid')
const decodeVersionRef = decodeInput(designScreenVersionRefSchema, 'Design screen version is invalid')

const screenOfDesignRow = Schema.Struct({ ...designScreenSchema.fields, designId: designIdSchema })
const versionRow = Schema.Struct({
  ...designScreenVersionSchema.fields,
  author: Schema.fromJsonString(designScreenVersionSchema.fields.author),
})
const htmlRow = Schema.Struct({ html: Schema.String })
const thumbnailRow = Schema.Struct({ jpeg: Schema.String })
const projectRow = Schema.Struct({ projectId: projectIdSchema })

type OperationOf<Tag extends DesignOperation['_tag']> = Extract<DesignOperation, { readonly _tag: Tag }>

export function makeDesigns(ctx: WorkspaceStoreContext) {
  const { sql, guard } = ctx

  const designColumns = sql`
    id, project_id AS "projectId", name, created_at AS "createdAt", updated_at AS "updatedAt"
  `
  const screenColumns = sql`
    s.id, s.design_id AS "designId", s.page_id AS "pageId", s.name, s.x, s.y, s.width, s.height, s.status, s.version,
    s.approved_version AS "approvedVersion", s.updated_at AS "updatedAt",
    (SELECT t.version FROM workspace_design_screen_thumbnail t WHERE t.screen_id = s.id) AS "thumbnailVersion"
  `

  const findDesign = SqlSchema.findOne({
    Request: Schema.String,
    Result: designSchema,
    execute: id => sql`SELECT ${designColumns} FROM workspace_design WHERE id = ${id}`,
  })

  const findDesigns = SqlSchema.findAll({
    Request: Schema.String,
    Result: designSchema,
    execute: projectId => sql`
      SELECT ${designColumns} FROM workspace_design WHERE project_id = ${projectId} ORDER BY updated_at DESC, id
    `,
  })

  const findPages = SqlSchema.findAll({
    Request: Schema.String,
    Result: designPageSchema,
    execute: designId =>
      sql`SELECT id, name FROM workspace_design_page WHERE design_id = ${designId} ORDER BY position`,
  })

  const findScreens = SqlSchema.findAll({
    Request: Schema.String,
    Result: designScreenSchema,
    execute: designId => sql`
      SELECT ${screenColumns} FROM workspace_design_screen s WHERE s.design_id = ${designId} ORDER BY s.position
    `,
  })

  const findProjectScreens = SqlSchema.findAll({
    Request: Schema.String,
    Result: screenOfDesignRow,
    execute: projectId => sql`
      SELECT ${screenColumns} FROM workspace_design_screen s
      JOIN workspace_design d ON d.id = s.design_id
      JOIN workspace_design_page p ON p.id = s.page_id
      WHERE d.project_id = ${projectId}
      ORDER BY p.position, s.position
    `,
  })

  const findScreen = SqlSchema.findOne({
    Request: Schema.Struct({ designId: Schema.String, screenId: Schema.String }),
    Result: designScreenSchema,
    execute: ({ designId, screenId }) => sql`
      SELECT ${screenColumns} FROM workspace_design_screen s WHERE s.id = ${screenId} AND s.design_id = ${designId}
    `,
  })

  const findVersions = SqlSchema.findAll({
    Request: Schema.String,
    Result: versionRow,
    execute: screenId => sql`
      SELECT number, author, summary, created_at AS "createdAt" FROM workspace_design_screen_version
      WHERE screen_id = ${screenId} ORDER BY number DESC
    `,
  })

  const findHtml = SqlSchema.findOne({
    Request: Schema.Struct({ screenId: Schema.String, version: Schema.Number }),
    Result: htmlRow,
    execute: ({ screenId, version }) => sql`
      SELECT html FROM workspace_design_screen_version WHERE screen_id = ${screenId} AND number = ${version}
    `,
  })

  const findWithoutThumbnail = SqlSchema.findAll({
    Request: Schema.String,
    Result: designScreenSchema,
    execute: designId => sql`
      SELECT ${screenColumns} FROM workspace_design_screen s
      LEFT JOIN workspace_design_screen_thumbnail drawn ON drawn.screen_id = s.id AND drawn.version = s.version
      WHERE s.design_id = ${designId} AND drawn.screen_id IS NULL ORDER BY s.position
    `,
  })

  const findThumbnail = SqlSchema.findOne({
    Request: Schema.Struct({ screenId: Schema.String, version: Schema.Number }),
    Result: thumbnailRow,
    execute: ({ screenId, version }) => sql`
      SELECT jpeg FROM workspace_design_screen_thumbnail WHERE screen_id = ${screenId} AND version = ${version}
    `,
  })

  const deleteReturningProject = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: projectRow,
    execute: id => sql`DELETE FROM workspace_design WHERE id = ${id} RETURNING project_id AS "projectId"`,
  })

  const orMissing = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    storedData(effect.pipe(orNotFound('Design does not exist')))

  const detail = Effect.fnUntraced(function* (designId: string) {
    const design = yield* orMissing(findDesign(designId))
    const pages = yield* storedData(findPages(designId))
    const screens = yield* storedData(findScreens(designId))
    return { design, pages, screens } satisfies DesignDetail
  })

  const requirePage = Effect.fnUntraced(function* (designId: string, pageId: string) {
    const page = yield* sql`SELECT 1 FROM workspace_design_page WHERE id = ${pageId} AND design_id = ${designId}`
    if (page.length === 0) return yield* safeError('not-found', 'Design page does not exist')
  })

  const refuseUsed = Effect.fnUntraced(function* (existing: Effect.Effect<ReadonlyArray<unknown>, unknown>) {
    if ((yield* existing).length > 0) return yield* safeError('command-conflict', 'Design identity is already used')
  })

  const nextScreenPosition = (designId: string) =>
    sql`(SELECT COALESCE(MAX(position), 0) + 1 FROM workspace_design_screen WHERE design_id = ${designId})`

  const writeUses = writeLibraryUses(ctx)

  const insertVersion = Effect.fnUntraced(function* (
    command: ApplyDesignCommand,
    screenId: string,
    number: number,
    html: string,
    summary: string,
  ) {
    yield* sql`
      INSERT INTO workspace_design_screen_version (screen_id, number, author, summary, created_at, html)
      VALUES (${screenId}, ${number}, ${encode(command.author)}, ${summary}, ${command.appliedAt}, ${html})
    `
    yield* writeUses(screenId, html)
  })

  const writeNewest = Effect.fnUntraced(function* (
    command: ApplyDesignCommand,
    screen: { readonly id: string; readonly version: number },
    html: string,
    summary: string,
  ) {
    const number = screen.version + 1
    yield* insertVersion(command, screen.id, number, html, summary)
    yield* sql`
      UPDATE workspace_design_screen SET version = ${number}, updated_at = ${command.appliedAt} WHERE id = ${screen.id}
    `
  })

  const refuseStale = (screen: { readonly version: number }, operation: { readonly baseVersion: number }) =>
    operation.baseVersion === screen.version
      ? Effect.void
      : safeError('stale-request', 'The screen has a newer version')

  const addPage = Effect.fnUntraced(function* (designId: string, operation: OperationOf<'addPage'>) {
    yield* refuseUsed(sql`SELECT 1 FROM workspace_design_page WHERE id = ${operation.pageId}`)
    const pages = yield* storedData(findPages(designId))
    if (pages.length >= DESIGN_PAGES_MAX)
      return yield* safeError('admission-conflict', 'The design has the most pages allowed')
    yield* sql`
      INSERT INTO workspace_design_page (id, design_id, name, position)
      SELECT ${operation.pageId}, ${designId}, ${operation.name}, COALESCE(MAX(position), 0) + 1
      FROM workspace_design_page WHERE design_id = ${designId}
    `
  })

  const removePage = Effect.fnUntraced(function* (designId: string, operation: OperationOf<'removePage'>) {
    yield* requirePage(designId, operation.pageId)
    const pages = yield* storedData(findPages(designId))
    if (pages.length === 1) return yield* safeError('invalid-transition', 'A design keeps at least one page')
    yield* sql`DELETE FROM workspace_design_page WHERE id = ${operation.pageId}`
  })

  const addScreen = Effect.fnUntraced(function* (command: ApplyDesignCommand, operation: OperationOf<'addScreen'>) {
    const { designId, appliedAt } = command
    yield* requirePage(designId, operation.pageId)
    yield* refuseUsed(sql`SELECT 1 FROM workspace_design_screen WHERE id = ${operation.screenId}`)
    const screens = yield* sql`SELECT 1 FROM workspace_design_screen WHERE design_id = ${designId}`
    if (screens.length >= DESIGN_SCREENS_MAX)
      return yield* safeError('admission-conflict', 'The design has the most screens allowed')
    yield* sql`
      INSERT INTO workspace_design_screen
        (id, design_id, page_id, name, x, y, width, height, position, status, version, updated_at)
      VALUES (${operation.screenId}, ${designId}, ${operation.pageId}, ${operation.name}, ${operation.x}, ${operation.y},
        ${operation.width}, ${operation.height}, ${nextScreenPosition(designId)}, 'draft', 1, ${appliedAt})
    `
    yield* insertVersion(command, operation.screenId, 1, operation.html, operation.summary)
  })

  const apply = Effect.fnUntraced(function* (command: ApplyDesignCommand, operation: DesignOperation) {
    const { designId, appliedAt } = command
    switch (operation._tag) {
      case 'renameDesign':
        return yield* sql`UPDATE workspace_design SET name = ${operation.name} WHERE id = ${designId}`
      case 'addPage':
        return yield* addPage(designId, operation)
      case 'renamePage':
        yield* requirePage(designId, operation.pageId)
        return yield* sql`UPDATE workspace_design_page SET name = ${operation.name} WHERE id = ${operation.pageId}`
      case 'removePage':
        return yield* removePage(designId, operation)
      case 'addScreen':
        return yield* addScreen(command, operation)
      default: {
        const screen = yield* orMissing(findScreen({ designId, screenId: operation.screenId }))
        switch (operation._tag) {
          case 'updateScreen': {
            const next = { ...screen, ...operation }
            if (next.pageId !== screen.pageId) yield* requirePage(designId, next.pageId)
            const resized = next.width !== screen.width || next.height !== screen.height
            if (resized) yield* sql`DELETE FROM workspace_design_screen_thumbnail WHERE screen_id = ${screen.id}`
            const status = resized ? resizedScreenStatus(screen, command.author) : screen.status
            return yield* sql`
              UPDATE workspace_design_screen SET page_id = ${next.pageId}, name = ${next.name}, x = ${next.x},
                y = ${next.y}, width = ${next.width}, height = ${next.height}, status = ${status}, updated_at = ${appliedAt}
              WHERE id = ${screen.id}
            `
          }
          case 'removeScreen':
            return yield* sql`DELETE FROM workspace_design_screen WHERE id = ${screen.id}`
          case 'writeScreen':
            yield* refuseStale(screen, operation)
            yield* writeNewest(command, screen, operation.html, operation.summary)
            if (!operation.replacesBase || screen.approvedVersion === screen.version) return
            return yield* sql`
              DELETE FROM workspace_design_screen_version
              WHERE screen_id = ${screen.id} AND number = ${screen.version} AND author = ${encode(command.author)}
            `
          case 'restoreVersion': {
            yield* refuseStale(screen, operation)
            const { html } = yield* orMissing(findHtml({ screenId: screen.id, version: operation.version }))
            return yield* writeNewest(command, screen, html, `Restored version ${operation.version}`)
          }
          case 'setStatus': {
            yield* refuseStale(screen, operation)
            if (operation.width !== screen.width || operation.height !== screen.height)
              return yield* safeError('stale-request', 'The screen has another size now')
            const moved = moveScreenStatus(screen, operation.status, command.author)
            if (moved === null) return yield* safeError('invalid-transition', 'An agent may not set this status')
            return yield* sql`
              UPDATE workspace_design_screen
              SET status = ${moved.status}, approved_version = ${moved.approvedVersion}, updated_at = ${appliedAt}
              WHERE id = ${screen.id}
            `
          }
        }
      }
    }
  })

  const listDesigns: WorkspaceStore['Service']['listDesigns'] = input =>
    guard(
      Effect.gen(function* () {
        const projectId = yield* decodeProjectId(input)
        const designs = yield* storedData(findDesigns(projectId))
        const screens = yield* storedData(findProjectScreens(projectId))
        return designs.map(design => {
          const own = screens.filter(screen => screen.designId === design.id)
          const settled = own.filter(screen => !designScreenChanged(screen))
          return {
            ...design,
            screenCount: own.length,
            reviewCount: own.filter(screen => screen.status === 'review').length,
            changedCount: own.length - settled.length,
            approvedCount: settled.filter(screen => screen.status === 'approved').length,
            implementedCount: settled.filter(screen => screen.status === 'implemented').length,
            cover: own.slice(0, DESIGN_COVER_SCREENS),
          }
        })
      }),
    )

  const readDesign: WorkspaceStore['Service']['readDesign'] = input =>
    guard(Effect.flatMap(decodeDesignId(input), detail))

  /** Idempotent on the design id. */
  const createDesign: WorkspaceStore['Service']['createDesign'] = input =>
    guard(
      Effect.gen(function* () {
        const { id, projectId, name, firstPageId, createdAt } = yield* decodeCreate(input)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const project = yield* sql`SELECT 1 FROM workspace_project WHERE id = ${projectId}`
            if (project.length === 0) return yield* safeError('not-found', 'Project does not exist')
            const existing = yield* sql`SELECT 1 FROM workspace_design WHERE id = ${id}`
            if (existing.length > 0) return yield* detail(id)
            yield* sql`
              INSERT INTO workspace_design (id, project_id, name, created_at, updated_at)
              VALUES (${id}, ${projectId}, ${name}, ${createdAt}, ${createdAt})
            `
            yield* sql`
              INSERT INTO workspace_design_page (id, design_id, name, position) VALUES (${firstPageId}, ${id}, 'Page 1', 1)
            `
            return yield* detail(id)
          }),
        )
      }),
    )

  const applyDesign: WorkspaceStore['Service']['applyDesign'] = input =>
    guard(
      Effect.gen(function* () {
        const command = yield* decodeApply(input)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* orMissing(findDesign(command.designId))
            yield* Effect.forEach(command.operations, operation => apply(command, operation), { discard: true })
            yield* sql`
              UPDATE workspace_design SET updated_at = ${command.appliedAt}
              WHERE id = ${command.designId}
            `
            return yield* detail(command.designId)
          }),
        )
      }),
    )

  const deleteDesign: WorkspaceStore['Service']['deleteDesign'] = input =>
    guard(
      Effect.gen(function* () {
        const row = yield* storedData(deleteReturningProject(yield* decodeDesignId(input)))
        return Option.match(row, { onNone: () => null, onSome: ({ projectId }) => projectId })
      }),
    )

  const listDesignScreenVersions: WorkspaceStore['Service']['listDesignScreenVersions'] = input =>
    guard(Effect.flatMap(decodeScreenId(input), screenId => storedData(findVersions(screenId))))

  const readDesignScreenHtml: WorkspaceStore['Service']['readDesignScreenHtml'] = input =>
    guard(Effect.flatMap(decodeVersionRef(input), ref => orMissing(findHtml(ref)).pipe(Effect.map(({ html }) => html))))

  const listMissingDesignThumbnails: WorkspaceStore['Service']['listMissingDesignThumbnails'] = input =>
    guard(Effect.flatMap(decodeDesignId(input), designId => storedData(findWithoutThumbnail(designId))))

  const saveDesignThumbnail: WorkspaceStore['Service']['saveDesignThumbnail'] = input =>
    guard(
      Effect.gen(function* () {
        const { screenId, version, width, height, jpeg } = yield* decodeThumbnail(input)
        yield* sql`
          INSERT INTO workspace_design_screen_thumbnail (screen_id, version, jpeg)
          SELECT id, ${version}, ${jpeg} FROM workspace_design_screen
          WHERE id = ${screenId} AND width = ${width} AND height = ${height}
          ON CONFLICT (screen_id) DO UPDATE SET version = excluded.version, jpeg = excluded.jpeg
        `
      }),
    )

  const readDesignThumbnail: WorkspaceStore['Service']['readDesignThumbnail'] = input =>
    guard(
      Effect.flatMap(decodeVersionRef(input), ref =>
        orMissing(findThumbnail(ref)).pipe(Effect.map(({ jpeg }) => jpeg)),
      ),
    )

  return {
    listDesigns,
    readDesign,
    createDesign,
    applyDesign,
    deleteDesign,
    listDesignScreenVersions,
    readDesignScreenHtml,
    listMissingDesignThumbnails,
    saveDesignThumbnail,
    readDesignThumbnail,
  }
}
