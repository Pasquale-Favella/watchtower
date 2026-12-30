import type { DesignPageId, DesignScreen } from '@watchtower/shared/schemas/design'
import type { LucideIcon } from 'lucide-react'

import type { Box } from '../../camera.js'
import type { DesignEditor } from '../design-editor.js'
import type { Feedback, Selection, TextEditing } from '../editor-atoms.js'
import type { Handle, Point } from '../geometry.js'
import type { ToolId } from './registry.js'

export interface Keys {
  readonly shift: boolean
  readonly alt: boolean
  /** Ctrl, or Command on a Mac. */
  readonly command: boolean
}

export interface At extends Keys {
  /** In page units. */
  readonly point: Point
}

export interface Press extends At {
  /** The screen under the pointer. */
  readonly screen: DesignScreen | null
  readonly on: 'canvas' | 'name' | { readonly handle: Handle }
}

export interface Gesture {
  readonly move: (at: At) => void
  /** `moved` is false for a click. */
  readonly end: (at: At, moved: boolean) => void
  readonly cancel: () => void
}

/** What a tool may touch. A gesture previews on the canvas and hands the editor one change when it ends. */
export interface Workbench {
  readonly editor: DesignEditor
  readonly pageId: DesignPageId
  /** Of the page, bottom to top. */
  readonly screens: () => readonly DesignScreen[]
  /** The user's guides, as boxes to snap to. */
  readonly guides: () => readonly Box[]
  readonly selection: () => Selection
  readonly select: (selection: Selection) => void
  /** Page units for a number of pixels on the display. */
  readonly pixels: (count: number) => number
  readonly show: (feedback: Feedback | null) => void
  /** Shows a screen elsewhere while it is dragged; null puts it back. */
  readonly showScreen: (screen: DesignScreen, box: Box | null) => void
  readonly editText: (editing: TextEditing) => void
  readonly use: (tool: ToolId) => void
  readonly addScreen: (box: Box) => void
  readonly pickImage: () => Promise<{ readonly source: string; readonly width: number; readonly height: number } | null>
}

export interface ActiveTool {
  /** Null leaves the press to the canvas, which pans. */
  readonly press: (at: Press) => Gesture | null
  readonly hover?: (at: Press) => void
  /** True when the tool used the key. */
  readonly key?: (key: string) => boolean
  readonly leave?: () => void
}

/** To add a tool, write one of these and list it in the registry: the toolbar, its key and undo follow. */
export interface Tool<Id extends string = string> {
  readonly id: Id
  readonly label: string
  readonly icon: LucideIcon
  readonly shortcut: string
  readonly cursor: string
  readonly start: (bench: Workbench) => ActiveTool
}

export const toLocal = (screen: Box, { x, y }: Point): Point => ({ x: x - screen.x, y: y - screen.y })
