import { useSyncExternalStore } from 'react'

interface WindowControlsOverlay extends EventTarget {
  readonly visible: boolean
  getTitlebarAreaRect(): DOMRect
}

/** Missing in browsers and tests, and not in TypeScript's DOM types. */
function windowControlsOverlay(): WindowControlsOverlay | undefined {
  return typeof navigator === 'undefined'
    ? undefined
    : (navigator as Navigator & { readonly windowControlsOverlay?: WindowControlsOverlay }).windowControlsOverlay
}

function subscribeToGeometry(onChange: () => void): () => void {
  const overlay = windowControlsOverlay()
  overlay?.addEventListener('geometrychange', onChange)
  return () => overlay?.removeEventListener('geometrychange', onChange)
}

function readOverlayHeight(): number {
  const overlay = windowControlsOverlay()
  return overlay?.visible ? overlay.getTitlebarAreaRect().height : 0
}

const VIEWPORT_GAP_PX = 5

/** Keeps a popup out of the top strip that holds the native window controls. */
export function usePopupCollisionPadding() {
  const overlayHeight = useSyncExternalStore(subscribeToGeometry, readOverlayHeight, () => 0)
  return {
    top: overlayHeight + VIEWPORT_GAP_PX,
    right: VIEWPORT_GAP_PX,
    bottom: VIEWPORT_GAP_PX,
    left: VIEWPORT_GAP_PX,
  }
}
