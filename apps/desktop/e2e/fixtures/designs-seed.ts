import { join } from 'node:path'

import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { WorkspaceStoreLive } from '@watchtower/infrastructure/sqlite/workspace/workspace-store'
import {
  applyDesignCommandSchema,
  createDesignCommandSchema,
  DESIGN_OPERATIONS_MAX,
} from '@watchtower/shared/schemas/design'
import { registerProjectCommandSchema } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as Schema from 'effect/Schema'

export const DESIGN_NAME = 'Mobile checkout'
const AT = '2026-12-01T10:00:00.000Z'
const COLUMNS = 25

const item = (index: number) =>
  `<li><i style="background:hsl(${(index * 47) % 360} 75% 55%)"></i><div><b>Product ${index + 1}</b><span>Size M, in stock, ships Friday</span></div><em>€${20 + index}</em></li>`

const html = (index: number) =>
  `<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;font:15px system-ui;color:#14161a;background:#fff}h1{font-size:30px;letter-spacing:-.03em;margin:56px 24px 12px}ul{list-style:none;margin:0;padding:0 24px}li{display:flex;gap:14px;align-items:center;padding:12px 0;border-bottom:1px solid #e7e8ea}i{width:60px;height:60px;border-radius:14px}div{flex:1}span{display:block;color:#6d727c;font-size:13px}em{font-style:normal;font-weight:600}a{display:block;margin:20px 24px;padding:17px;border-radius:14px;background:#f4511e;color:#fff;text-align:center;font-weight:600}</style><h1>Your cart ${index + 1}</h1><ul>${Array.from({ length: 7 }, (_, row) => item(row + index)).join('')}</ul><a>Go to checkout</a>`

export async function seedDesign(profile: string, checkoutPath: string, screens: number) {
  const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename: join(profile, 'workspace.db') }))
  try {
    const store = await runtime.runPromise(WorkspaceStore)
    await runtime.runPromise(
      Effect.gen(function* () {
        yield* store.registerProject(
          Schema.decodeUnknownSync(registerProjectCommandSchema)({
            project: { id: 'shop', name: 'acme-storefront', createdAt: AT, updatedAt: AT },
            mainCheckout: { id: 'shop-checkout', kind: 'directory', path: checkoutPath, createdAt: AT },
          }),
        )
        yield* store.createDesign(
          Schema.decodeUnknownSync(createDesignCommandSchema)({
            id: 'checkout',
            projectId: 'shop',
            name: DESIGN_NAME,
            firstPageId: 'page-1',
            createdAt: AT,
          }),
        )
        for (let first = 0; first < screens; first += DESIGN_OPERATIONS_MAX)
          yield* store.applyDesign(
            Schema.decodeUnknownSync(applyDesignCommandSchema)({
              designId: 'checkout',
              author: { _tag: 'user' },
              appliedAt: AT,
              operations: Array.from({ length: Math.min(DESIGN_OPERATIONS_MAX, screens - first) }, (_, offset) => {
                const index = first + offset
                return {
                  _tag: 'addScreen',
                  screenId: `screen-${index + 1}`,
                  pageId: 'page-1',
                  name: `Cart ${index + 1}`,
                  x: (index % COLUMNS) * 470,
                  y: Math.floor(index / COLUMNS) * 960,
                  width: 390,
                  height: 844,
                  html: html(index),
                  summary: 'First version',
                }
              }),
            }),
          )
        yield* store.applyDesign(
          Schema.decodeUnknownSync(applyDesignCommandSchema)({
            designId: 'checkout',
            author: { _tag: 'user' },
            appliedAt: AT,
            operations: [
              { _tag: 'writeScreen', screenId: 'screen-1', baseVersion: 1, html: html(0), summary: 'Second version' },
            ],
          }),
        )
      }),
    )
  } finally {
    await runtime.dispose()
  }
}
