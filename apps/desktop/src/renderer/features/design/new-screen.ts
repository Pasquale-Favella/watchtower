import {
  DESIGN_NAME_MAX_CHARS,
  designHtmlFits,
  type DesignOperation,
  type DesignPageId,
  type DesignScreen,
  designScreenIdSchema,
} from '@watchtower/shared/schemas/design'

import { boundsOf, type Size } from './camera.js'

export const DEVICES = [
  { id: 'phone', label: 'Phone', width: 390, height: 844 },
  { id: 'tablet', label: 'Tablet', width: 820, height: 1180 },
  { id: 'desktop', label: 'Desktop', width: 1440, height: 900 },
] as const satisfies readonly (Size & { readonly id: string; readonly label: string })[]

const SCREEN_GAP = 80

const BLANK_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <style>
      body {
        margin: 0;
        background: #fff;
        font-family: system-ui, sans-serif;
      }
    </style>
  </head>
  <body></body>
</html>
`

export interface NewScreen extends Size {
  readonly name: string
  readonly html: string
  readonly summary: string
}

/** The first free of "Screen 1", "Screen 2" and so on. */
export function nextName(kind: string, used: readonly { readonly name: string }[]): string {
  const names = new Set(used.map(({ name }) => name))
  let number = 1
  while (names.has(`${kind} ${number}`)) number += 1
  return `${kind} ${number}`
}

export const copyName = (name: string): string => `${name.slice(0, DESIGN_NAME_MAX_CHARS - 5)} copy`

export function blankScreen(device: Size, pageScreens: readonly DesignScreen[]): NewScreen {
  return {
    name: nextName('Screen', pageScreens),
    width: device.width,
    height: device.height,
    html: BLANK_HTML,
    summary: 'Created blank',
  }
}

/** To the right of everything on the page, level with its top. */
export function addScreenOperation(
  pageId: DesignPageId,
  pageScreens: readonly DesignScreen[],
  screen: NewScreen,
): Extract<DesignOperation, { readonly _tag: 'addScreen' }> {
  const bounds = boundsOf(pageScreens)
  return {
    _tag: 'addScreen',
    screenId: designScreenIdSchema.make(crypto.randomUUID()),
    pageId,
    x: bounds ? bounds.x + bounds.width + SCREEN_GAP : 0,
    y: bounds ? bounds.y : 0,
    ...screen,
  }
}

const cleanName = (value: string): string => value.replace(/\s+/g, ' ').trim().slice(0, DESIGN_NAME_MAX_CHARS).trim()

/** Rejects with a message for the user. */
export async function readHtmlScreen(file: File, size: Size): Promise<NewScreen> {
  const html = await file.text()
  if (!designHtmlFits(html))
    throw new Error(`${file.name} is too large for one screen. Shrink or remove its embedded images and try again.`)
  const title = new DOMParser().parseFromString(html, 'text/html').title
  return {
    name: cleanName(title) || cleanName(file.name.replace(/\.html?$/i, '')) || 'Imported screen',
    width: size.width,
    height: size.height,
    html,
    summary: cleanName(`Imported from ${file.name}`),
  }
}
