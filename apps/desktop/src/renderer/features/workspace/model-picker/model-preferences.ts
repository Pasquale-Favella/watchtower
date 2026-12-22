import type { HarnessCustomModel } from '@watchtower/shared/schemas/harness-settings'

import type { CatalogView, ModelChoice } from './catalog.js'
import type { HarnessModelPreferences } from './harness-preferences-hooks.js'

/** From Settings > Providers (ADR 0048). */
export type ModelListPreferences = Pick<HarnessModelPreferences, 'hidden' | 'favorites' | 'order' | 'customModels'>

export interface PreferredModels {
  /** Hidden ones dropped; the user's order first, then discovery order. */
  readonly models: readonly ModelChoice[]
  /** A subset of `models`, in the same order. */
  readonly favorites: readonly ModelChoice[]
}

/**
 * Live discovery stays authoritative: a custom slug the agent already lists is not repeated. A custom model claims no
 * capabilities.
 */
export function selectableModels(
  live: readonly ModelChoice[],
  customModels: readonly HarnessCustomModel[],
): ModelChoice[] {
  const seen = new Set<string>()
  const merged: ModelChoice[] = []
  for (const model of live) {
    if (seen.has(model.id)) continue
    seen.add(model.id)
    merged.push(model)
  }
  for (const custom of customModels) {
    if (seen.has(custom.slug)) continue
    seen.add(custom.slug)
    merged.push({ id: custom.slug, label: custom.name ?? custom.slug, isCustom: true })
  }
  return merged
}

/**
 * A custom model is never hidden. A hidden one stays, flagged `isHidden`, while it is `keepVisibleId`, so an existing
 * choice never silently disappears.
 */
export function applyModelPreferences(input: {
  readonly models: readonly ModelChoice[]
  readonly preferences: Pick<ModelListPreferences, 'hidden' | 'favorites' | 'order'>
  readonly keepVisibleId?: string | null | undefined
}): PreferredModels {
  const hidden = new Set(input.preferences.hidden)
  const favorites = new Set(input.preferences.favorites)
  const rank = new Map(input.preferences.order.map((slug, index) => [slug, index] as const))
  const kept: Array<{ readonly model: ModelChoice; readonly index: number }> = []
  input.models.forEach((model, index) => {
    const isHidden = model.isCustom !== true && hidden.has(model.id)
    if (isHidden && model.id !== input.keepVisibleId) return
    kept.push({
      index,
      model: {
        ...model,
        ...(favorites.has(model.id) ? { isFavorite: true } : {}),
        ...(isHidden ? { isHidden: true } : {}),
      },
    })
  })
  kept.sort((left, right) => {
    const leftRank = rank.get(left.model.id)
    const rightRank = rank.get(right.model.id)
    if (leftRank !== undefined && rightRank !== undefined) return leftRank - rightRank || left.index - right.index
    if (leftRank !== undefined) return -1
    if (rightRank !== undefined) return 1
    return left.index - right.index
  })
  const models = kept.map(entry => entry.model)
  return { models, favorites: models.filter(model => model.isFavorite === true) }
}

/** Each group keeps its order. */
export function groupFavoritesFirst<Row extends { readonly isFavorite?: boolean | undefined }>(
  rows: readonly Row[],
): Row[] {
  return [...rows.filter(row => row.isFavorite === true), ...rows.filter(row => row.isFavorite !== true)]
}

/**
 * For validating a selection: hidden models stay valid, so a Conversation that chose one is not reset. A session
 * catalog that listed nothing stays unknown, because custom slugs must not make it look exhaustive.
 */
export function withCustomModels(view: CatalogView, customModels: readonly HarnessCustomModel[]): CatalogView {
  if (customModels.length === 0) return view
  if (view.kind === 'listed') return { kind: 'listed', models: selectableModels(view.models, customModels) }
  if (view.kind === 'session' && view.models.length > 0) {
    return { kind: 'session', models: selectableModels(view.models, customModels) }
  }
  return view
}

/** For the model list: hidden models removed, ordered, favourites marked. */
export function withModelPreferences(
  view: CatalogView,
  preferences: ModelListPreferences,
  keepVisibleId: string | null | undefined,
): CatalogView {
  if (view.kind !== 'listed' && view.kind !== 'session') return view
  const { models } = applyModelPreferences({
    models: selectableModels(view.models, preferences.customModels),
    preferences,
    keepVisibleId,
  })
  return view.kind === 'listed' ? { kind: 'listed', models } : { kind: 'session', models }
}

/** Returns the whole lists, as `set-model-preferences` replaces them. */
export function toggleFavoriteModel(
  preferences: Pick<ModelListPreferences, 'hidden' | 'favorites' | 'order'>,
  slug: string,
): { readonly hidden: string[]; readonly favorites: string[]; readonly order: string[] } {
  const favorites = preferences.favorites.includes(slug)
    ? preferences.favorites.filter(entry => entry !== slug)
    : [...preferences.favorites, slug]
  return { hidden: [...preferences.hidden], favorites, order: [...preferences.order] }
}
