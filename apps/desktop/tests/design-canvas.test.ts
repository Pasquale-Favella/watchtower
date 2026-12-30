import { describe, expect, it } from 'vitest'

import {
  boundsOf,
  fitCamera,
  gapAbove,
  isNear,
  LIVE_MAX,
  liveScreens,
  MAX_ZOOM,
  MIN_ZOOM,
  revealCamera,
  screenToward,
  zoomAt,
} from '../src/renderer/features/design/camera.js'
import { designStatus, matchesFilter } from '../src/renderer/features/design/design-text.js'
import { addScreenOperation, blankScreen, DEVICES, nextName } from '../src/renderer/features/design/new-screen.js'

const viewport = { width: 1000, height: 600 }

describe('canvas camera', () => {
  it('measures the free space above a screen, where its name goes', () => {
    const box = { x: 0, y: 500, width: 100, height: 100 }
    const above = (x: number, y: number) => ({ x, y, width: 100, height: 100 })
    expect(gapAbove(box, [box, above(50, 380), above(0, 0), above(100, 390), above(0, 700)])).toBe(20)
    expect(gapAbove(box, [box, above(100, 390), above(0, 450)])).toBe(Infinity)
  })

  it('keeps the point under the pointer still while zooming', () => {
    const camera = { x: 40, y: -20, zoom: 0.5 }
    const at = { x: 300, y: 200 }
    const next = zoomAt(camera, at, 1.7)
    const pagePoint = (c: typeof camera) => ({ x: (at.x - c.x) / c.zoom, y: (at.y - c.y) / c.zoom })
    expect(pagePoint(next).x).toBeCloseTo(pagePoint(camera).x)
    expect(pagePoint(next).y).toBeCloseTo(pagePoint(camera).y)
  })

  it('stops at the zoom limits without drifting', () => {
    const near = zoomAt({ x: 5, y: 5, zoom: MAX_ZOOM }, { x: 100, y: 100 }, 2)
    expect(near).toEqual({ x: 5, y: 5, zoom: MAX_ZOOM })
    expect(zoomAt({ x: 0, y: 0, zoom: 0.1 }, { x: 0, y: 0 }, 0.01).zoom).toBe(MIN_ZOOM)
  })

  it('opens only visible screens that need it, nearest first and never too many', () => {
    const row = Array.from({ length: 200 }, (_, index) => ({
      id: `s-${index}`,
      x: index * 10,
      y: 0,
      width: 8,
      height: 8,
      hasImage: index !== 60,
    }))
    const camera = { x: 0, y: 0, zoom: 1 }
    expect(liveScreens(row, camera, viewport)).toEqual(['s-60'])
    const withoutImages = row.map(screen => ({ ...screen, hasImage: false }))
    const live = liveScreens(withoutImages, camera, viewport)
    expect(live).toHaveLength(LIVE_MAX)
    expect(live[0]).toBe('s-50')
    expect(liveScreens(row, { x: 0, y: 0, zoom: 30 }, viewport)).toEqual(['s-1', 's-2', 's-0', 's-3'])
  })

  it('leaves room for a screen on a narrow canvas', () => {
    const phone = { x: 0, y: 0, width: 390, height: 844 }
    expect(fitCamera(phone, { width: 120, height: 600 }).zoom).toBeCloseTo(96 / 390)
  })

  it('reveals a screen with the smallest move, and zooms out only when it does not fit', () => {
    const camera = { x: 0, y: 0, zoom: 1 }
    const box = { x: 100, y: 100, width: 200, height: 200 }
    expect(revealCamera(box, camera, viewport)).toEqual(camera)
    expect(revealCamera({ ...box, x: 1500 }, camera, viewport)).toEqual({ x: -772, y: 0, zoom: 1 })
    const large = { ...box, width: 4000 }
    expect(revealCamera(large, camera, viewport)).toEqual(fitCamera(large, viewport))
  })

  it('finds the next screen in a direction, in the same row first', () => {
    const at = (id: string, x: number, y: number) => ({ id, x, y, width: 390, height: 844 })
    const screens = [at('a', 0, 0), at('b', 470, 0), at('c', 0, 960), at('d', 470, 960)]
    const from = at('a', 0, 0)
    expect(screenToward(screens, from, { x: 1, y: 0 })?.id).toBe('b')
    expect(screenToward(screens, from, { x: 0, y: 1 })?.id).toBe('c')
    expect(screenToward(screens, from, { x: -1, y: 0 })).toBeUndefined()
  })

  it('fits and centres every screen, never above actual size', () => {
    const bounds = boundsOf([
      { x: -100, y: 0, width: 400, height: 800 },
      { x: 1900, y: 200, width: 400, height: 800 },
    ])
    expect(bounds).toEqual({ x: -100, y: 0, width: 2400, height: 1000 })
    const camera = fitCamera(bounds, viewport)
    expect((-100 + 1200) * camera.zoom + camera.x).toBeCloseTo(500)
    expect(2400 * camera.zoom).toBeLessThan(viewport.width)
    expect(fitCamera({ x: 0, y: 0, width: 10, height: 10 }, viewport).zoom).toBe(1)
  })

  it('counts a screen as near within the margin only', () => {
    const camera = { x: 0, y: 0, zoom: 1 }
    const screenAt = (x: number) => ({ x, y: 0, width: 100, height: 100 })
    expect(isNear(screenAt(1400), camera, viewport, 0.5)).toBe(true)
    expect(isNear(screenAt(1500), camera, viewport, 0.5)).toBe(false)
    expect(isNear(screenAt(-700), camera, viewport, 0.5)).toBe(false)
  })
})

describe('design status', () => {
  const counts = { screenCount: 3, reviewCount: 0, changedCount: 0, approvedCount: 0, implementedCount: 0 }

  it('puts what waits for the user first and settles only when every screen did', () => {
    expect(designStatus({ ...counts, reviewCount: 1, changedCount: 1 })).toBe('review')
    expect(designStatus({ ...counts, approvedCount: 2 })).toBe('draft')
    expect(designStatus({ ...counts, approvedCount: 2, implementedCount: 1 })).toBe('approved')
    expect(designStatus({ ...counts, implementedCount: 3 })).toBe('implemented')
    expect(designStatus({ ...counts, screenCount: 0 })).toBe('draft')
  })

  it('lists changed designs with those to review', () => {
    expect(matchesFilter({ ...counts, approvedCount: 2, changedCount: 1 }, 'review')).toBe(true)
    expect(matchesFilter(counts, 'approved')).toBe(false)
  })
})

describe('adding screens', () => {
  it('takes the first free name', () => {
    expect(nextName('Screen', [{ name: 'Screen 1' }, { name: 'Screen 3' }])).toBe('Screen 2')
  })

  it('places a new screen to the right, level with the top', () => {
    const first = addScreenOperation('page-1' as never, [], blankScreen(DEVICES[0], []))
    expect(first).toMatchObject({ x: 0, y: 0, name: 'Screen 1', width: 390, height: 844 })
    const page = [{ ...first, y: 60 }] as never
    expect(addScreenOperation('page-1' as never, page, blankScreen(DEVICES[2], page))).toMatchObject({
      x: 470,
      y: 60,
      name: 'Screen 2',
    })
  })
})
