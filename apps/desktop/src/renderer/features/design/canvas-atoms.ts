import type { DesignPageId } from '@watchtower/shared/schemas/design'
import * as Atom from 'effect/reactivity/Atom'

import type { Camera, Size } from './camera.js'

/** Zero until the canvas is measured. */
export const canvasSizeAtom = Atom.make<Size>({ width: 0, height: 0 })

/** Null fits the page's screens. */
export const pageCameraAtom = Atom.family((pageId: DesignPageId) =>
  Atom.make<Camera | null>(null).pipe(Atom.keepAlive, Atom.withLabel(`design-camera:${pageId}`)),
)

/** Where the camera last came to rest. */
export const settledCameraAtom = Atom.family((pageId: DesignPageId) =>
  Atom.make<Camera | null>(null).pipe(Atom.keepAlive, Atom.withLabel(`design-settled-camera:${pageId}`)),
)
