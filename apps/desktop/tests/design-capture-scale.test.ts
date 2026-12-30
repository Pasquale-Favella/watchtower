import { describe, expect, it } from 'vitest'

import { designCaptureScale } from '../src/platform/electron/main/design-capture-scale.js'

describe('design capture scale', () => {
  it('shrinks the longer side to the image size and never enlarges', () => {
    expect(designCaptureScale({ width: 1440, height: 960, longSide: 480 })).toBeCloseTo(1 / 3)
    expect(designCaptureScale({ width: 200, height: 100, longSide: 480 })).toBe(1)
  })

  it('keeps a pixel of the shorter side, because a capture without any never ends', () => {
    for (const [width, height] of [
      [10_000, 1],
      [2, 4000],
    ] as const)
      expect(Math.min(width, height) * designCaptureScale({ width, height, longSide: 480 })).toBeGreaterThanOrEqual(1)
  })
})
