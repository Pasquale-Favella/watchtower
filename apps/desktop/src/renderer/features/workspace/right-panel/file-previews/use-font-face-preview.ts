import { useEffect, useState } from 'react'

import { settleWhileLive } from '../../settle-while-live.js'

/**
 * Registers the font at `source` under a family name unique to this preview while it is shown,
 * and reports when the font cannot be decoded.
 */
export function useFontFacePreview(source: string): { readonly family: string; readonly error: string | null } {
  const [family] = useState(() => `workspace-preview-${crypto.randomUUID()}`)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    const face = new FontFace(family, `url("${source}")`)
    settleWhileLive(
      face.load(),
      () => active,
      loaded => document.fonts.add(loaded),
      () => setError('The font could not be decoded.'),
    )
    return () => {
      active = false
      document.fonts.delete(face)
    }
  }, [family, source])
  return { family, error }
}
