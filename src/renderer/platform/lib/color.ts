export interface HsvColor {
  /** Hue in degrees, 0 to 360. */
  readonly h: number
  /** Saturation and value as fractions, 0 to 1. */
  readonly s: number
  readonly v: number
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i

export const isHexColor = (value: string): boolean => HEX_COLOR.test(value)

/** Parses `#rrggbb`; anything else reads as black so a bad value never breaks a picker. */
export function hexToHsv(hex: string): HsvColor {
  if (!isHexColor(hex)) return { h: 0, s: 0, v: 0 }
  const red = Number.parseInt(hex.slice(1, 3), 16) / 255
  const green = Number.parseInt(hex.slice(3, 5), 16) / 255
  const blue = Number.parseInt(hex.slice(5, 7), 16) / 255
  const max = Math.max(red, green, blue)
  const delta = max - Math.min(red, green, blue)
  let hue = 0
  if (delta !== 0) {
    if (max === red) hue = ((green - blue) / delta) % 6
    else if (max === green) hue = (blue - red) / delta + 2
    else hue = (red - green) / delta + 4
  }
  return { h: (hue * 60 + 360) % 360, s: max === 0 ? 0 : delta / max, v: max }
}

/** The lowercase `#rrggbb` of a hue (degrees), saturation and value (fractions). */
export function hsvToHex(h: number, s: number, v: number): string {
  const hue = ((h % 360) + 360) % 360
  const channel = (offset: number): number => {
    const k = (offset + hue / 60) % 6
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1))
  }
  const toHex = (value: number): string =>
    Math.round(value * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${toHex(channel(5))}${toHex(channel(3))}${toHex(channel(1))}`
}
