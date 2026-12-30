import { describe, expect, it } from 'vitest'

import { distances, resizeBox, snapMove, snapResize } from '../src/renderer/features/design/editor/geometry.js'
import { colorText, parseColor, parseShadow, shadowText } from '../src/renderer/features/design/editor/inspect.js'
import { readNumber } from '../src/renderer/features/design/editor/read-number.js'
import { pathOf } from '../src/renderer/features/design/editor/tools/pen.js'

const BOX = { x: 100, y: 100, width: 200, height: 100 }
const FREE = { square: false, centered: false }

describe('resizing a box', () => {
  it.each([
    ['se', 10, 20, FREE, { x: 100, y: 100, width: 210, height: 120 }],
    ['nw', 10, 20, FREE, { x: 110, y: 120, width: 190, height: 80 }],
    ['e', 10, 20, FREE, { x: 100, y: 100, width: 210, height: 100 }],
    ['e', 10, 0, { square: false, centered: true }, { x: 90, y: 100, width: 220, height: 100 }],
    ['se', 100, 0, { square: true, centered: false }, { x: 100, y: 100, width: 300, height: 150 }],
    ['e', -500, 0, FREE, { x: 100, y: 100, width: 1, height: 100 }],
  ] as const)('drags %s by %d, %d', (handle, dx, dy, options, expected) => {
    expect(resizeBox(BOX, handle, dx, dy, options)).toEqual(expected)
  })
})

describe('snapping', () => {
  const other = { x: 304, y: 400, width: 50, height: 50 }

  it('moves to the nearest edge within reach and shows why', () => {
    expect(snapMove(BOX, [other], 6)).toEqual({
      dx: 4,
      dy: 0,
      guides: [{ axis: 'x', at: 304, from: 100, to: 450 }],
    })
    expect(snapMove(BOX, [other], 3)).toEqual({ dx: 0, dy: 0, guides: [] })
  })

  it('moves only the side that is dragged', () => {
    expect(snapResize(BOX, 'e', [other], 6).dx).toBe(4)
    expect(snapResize(BOX, 'w', [other], 6).dx).toBe(0)
  })
})

it('measures the way to a box beside and to the sides of one around', () => {
  expect(distances(BOX, { x: 350, y: 100, width: 10, height: 100 })).toEqual([
    { axis: 'y', at: 150, from: 300, to: 350 },
  ])
  expect(distances(BOX, { x: 0, y: 0, width: 500, height: 500 }).map(({ from, to }) => to - from)).toEqual([
    100, 200, 100, 300,
  ])
})

it.each([
  ['24', 24],
  ['24px', 24],
  ['-1,5', -1.5],
  ['100/4', 25],
  ['10 + 5', 15],
  ['*2', 16],
  ['10/0', 10],
  ['wide', null],
  ['', null],
])('reads %j as %j when the value is 8', (text, expected) => {
  expect(readNumber(text, 8)).toBe(expected)
})

it('reads the colors and shadows that a browser reports', () => {
  expect(parseColor('rgb(255, 0, 10)')).toEqual({ hex: '#ff000a', alpha: 1 })
  expect(colorText(parseColor('rgba(0, 0, 0, 0.5)'))).toBe('#00000080')
  const shadow = parseShadow('rgba(0, 0, 0, 0.2) 0px 4px 16px -2px')
  expect(shadow).toEqual({ x: 0, y: 4, blur: 16, spread: -2, color: { hex: '#000000', alpha: 0.2 } })
  expect(shadow && shadow !== 'many' && shadowText(shadow)).toBe('0px 4px 16px -2px #00000033')
  expect(parseShadow('none')).toBeNull()
  expect(parseShadow('rgb(0, 0, 0) 0px 1px 2px 0px, rgb(0, 0, 0) 0px 4px 8px 0px')).toBe('many')
  expect(parseShadow('rgb(0, 0, 0) 0px 1px 2px 0px inset')).toBe('many')
})

it('writes corners as lines and pulled points as curves', () => {
  const [a, b, c] = [
    { point: { x: 0, y: 0 }, out: null },
    { point: { x: 10, y: 0 }, out: null },
    { point: { x: 10, y: 10 }, out: { x: 10, y: 15 } },
  ]
  expect(pathOf([a, b], false)).toBe('M0 0 L10 0')
  expect(pathOf([a, b, c], true)).toBe('M0 0 L10 0 C10 0 10 5 10 10 C10 15 0 0 0 0 Z')
})
