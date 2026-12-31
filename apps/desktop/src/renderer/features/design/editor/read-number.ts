const NUMBER = String.raw`\d*\.?\d+`
const TYPED = new RegExp(String.raw`^\s*(-?${NUMBER})\s*(?:px|%|°)?\s*(?:([-+*/])\s*(${NUMBER}))?`)
const RELATIVE = new RegExp(String.raw`^\s*([*/])\s*(${NUMBER})`)

const work = (left: number, operator: string | undefined, right: number): number =>
  operator === '+'
    ? left + right
    : operator === '-'
      ? left - right
      : operator === '*'
        ? left * right
        : operator === '/' && right !== 0
          ? left / right
          : left

/** Understands `24`, `24px`, `100/3`, and `*2` for twice the current value. Null when there is no number. */
export function readNumber(text: string, current: number): number | null {
  const typed = text.replace(',', '.')
  const relative = RELATIVE.exec(typed)
  if (relative) return work(current, relative[1], Number(relative[2]))
  const [, left, operator, right] = TYPED.exec(typed) ?? []
  return left === undefined ? null : work(Number(left), operator, Number(right ?? 0))
}
