interface EffortLevel {
  readonly id: string
}

/** Null when the agent did not say; empty when the model has no effort. */
export const effortLevelsOf = <Level extends EffortLevel>(
  model: { readonly modes?: ReadonlyArray<Level> | undefined } | undefined,
): ReadonlyArray<Level> | null => model?.modes ?? null

/** A level of a model whose levels are unknown is not refused: the agent decides. */
export const refusesEffort = (
  model: { readonly modes?: ReadonlyArray<EffortLevel> | undefined } | undefined,
  effort: string,
): boolean => effortLevelsOf(model)?.every(level => level.id !== effort) ?? false
