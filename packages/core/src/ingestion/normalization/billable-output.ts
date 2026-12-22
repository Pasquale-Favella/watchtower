/**
 * Whether a provider's `outputTokens` already includes its reasoning tokens. Billing and display
 * must both use `billableOutputTokens`: the wrong answer bills reasoning twice or not at all.
 */

/**
 * `Object.freeze` does not stop `Set.add`, so the mutators are overridden: widening the set at
 * runtime would silently reprice past spend.
 */
class FrozenProviderSet extends Set<string> {
  private constructor() {
    super()
  }

  /** Through the base prototype: the `Set` constructor calls the overridden `add`. */
  static of(values: Iterable<string>): FrozenProviderSet {
    const set = new FrozenProviderSet()
    for (const value of values) Set.prototype.add.call(set, value)
    return set
  }

  override add(_value: string): this {
    throw new TypeError('OUTPUT_INCLUSIVE_REASONING_PROVIDERS is frozen')
  }
  override delete(_value: string): boolean {
    throw new TypeError('OUTPUT_INCLUSIVE_REASONING_PROVIDERS is frozen')
  }
  override clear(): void {
    throw new TypeError('OUTPUT_INCLUSIVE_REASONING_PROVIDERS is frozen')
  }
}

/**
 * Membership needs a documented contract, never a guess from the numbers. claude: thinking is
 * billed inside `output_tokens` (platform.claude.com/docs/en/build-with-claude/thinking). codex and
 * copilot: OpenAI's `reasoning_tokens` is a breakdown of `output_tokens`. Copilot's
 * `session.shutdown` rollup reports reasoning with its output priced at 0, because the per-turn
 * events already carry it.
 */
export const OUTPUT_INCLUSIVE_REASONING_PROVIDERS: ReadonlySet<string> = Object.freeze(
  FrozenProviderSet.of(['claude', 'codex', 'copilot']),
)

/** No clamping here: `calculateCost` already clamps negative and non-finite counts (ADR 0010). */
export function billableOutputTokens(provider: string, outputTokens: number, reasoningTokens: number): number {
  return OUTPUT_INCLUSIVE_REASONING_PROVIDERS.has(provider) ? outputTokens : outputTokens + reasoningTokens
}
