import { createMathPlugin, type MathPlugin } from '@streamdown/math'

type State = (code: number | null) => State | undefined

interface TokenizeContext {
  now(): unknown
  sliceSerialize(token: { readonly start: unknown; readonly end: unknown }): string
}

interface Construct {
  readonly tokenize: (this: TokenizeContext, effects: unknown, ok: State, nok: State) => State
}

interface SyntaxExtension {
  readonly text: Readonly<Record<number, Construct>>
}

interface Processor {
  data(): { micromarkExtensions?: SyntaxExtension[] }
}

type RemarkMath = readonly [(this: Processor, options: unknown) => void, unknown]

const DOLLAR = 36

/** Pandoc's rule: no space just inside the dollars and no digit right after them. An odd backtick is a cut code span. */
function isFormula(source: string, next: number | null): boolean {
  if (source.startsWith('$$')) return true
  const digitFollows = next !== null && next >= 48 && next <= 57
  const cutsCodeSpan = source.split('`').length % 2 === 0
  return !digitFollows && !cutsCodeSpan && !/^\$\s|\s\$$/.test(source)
}

function skipAmounts(math: Construct): Construct {
  return {
    ...math,
    tokenize(effects, ok, nok) {
      const start = this.now()
      const close: State = next =>
        isFormula(this.sliceSerialize({ start, end: this.now() }), next) ? ok(next) : nok(next)
      return math.tokenize.call(this, effects, close, nok)
    },
  }
}

const mathPlugin = createMathPlugin({ singleDollarTextMath: true })
const [remarkMath, remarkMathOptions] = mathPlugin.remarkPlugin as unknown as RemarkMath

function remarkMathExceptAmounts(this: Processor): void {
  remarkMath.call(this, remarkMathOptions)
  const extensions = this.data().micromarkExtensions
  const syntax = extensions?.pop()
  const inlineMath = syntax?.text[DOLLAR]
  if (!extensions || !syntax || !inlineMath) throw new Error('remark-math registered no inline math syntax')
  extensions.push({ ...syntax, text: { ...syntax.text, [DOLLAR]: skipAmounts(inlineMath) } })
}

/** Formulas in single dollars, with amounts such as `$5 and $10` left as text. */
export const inlineMathPlugin: MathPlugin = {
  ...mathPlugin,
  remarkPlugin: remarkMathExceptAmounts as unknown as MathPlugin['remarkPlugin'],
}
