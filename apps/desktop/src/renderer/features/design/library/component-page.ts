import {
  COMPONENT_ATTRIBUTE,
  type DesignComponentContent,
  designComponentRefSchema,
  type DesignTokenSet,
  tokenCss,
} from '@watchtower/shared/schemas/design-library'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

import { parseOne } from '../editor/component.js'
import { guardedHtml } from '../editor/document.js'
import { componentSheet } from '../editor/sheets.js'

const decodeRef = Schema.decodeUnknownOption(designComponentRefSchema)

const FRAME = 'margin:0;min-height:100vh;display:grid;place-items:center;font:16px system-ui,sans-serif'

/** A page that shows one component, with the looks of those inside it. */
export function componentPage(
  mark: string,
  contents: ReadonlyMap<string, DesignComponentContent>,
  tokens: DesignTokenSet,
): string {
  const styles = [...contents].flatMap(([name, { css }]) => {
    const [componentId, revision] = name.split(':')
    const ref = Option.getOrNull(decodeRef({ componentId, revision: Number(revision) }))
    return ref ? [componentSheet(ref, css).css] : []
  })
  const root = parseOne(document, contents.get(mark)?.html ?? '')
  root?.setAttribute(COMPONENT_ATTRIBUTE, mark)
  const sheets = [tokenCss(tokens), ...styles].map(css => `<style>${css}</style>`).join('')
  return guardedHtml(`${sheets}<body style="${FRAME}">${root?.outerHTML ?? ''}</body>`)
}
