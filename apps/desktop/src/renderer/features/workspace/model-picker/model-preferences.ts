import type { HarnessCustomModel } from '@watchtower/shared/schemas/harness-settings'

import type { CatalogView, ModelChoice } from './catalog.js'
import type { HarnessModelPreferences } from './harness-preferences-hooks.js'

/** What the picker applies on top of the live catalog (Settings > Providers, ADR 0048). */
export type ModelListPreferences = Pick<HarnessModelPreferences, 'hidden' | 'favorites' | 'order' | 'customModels'>

export interface PreferredModels {
  /** Visible models: hidden ones dropped, then ordered by the user's order and discovery order. */
  readonly models: readonly ModelChoice[]
  /** The favourite subset of `models`, in the same order. */
  readonly favorites: readonly ModelChoice[]
}

/**
 * Live models plus the user's custom slugs. Live discovery stays authoritative: a custom slug the agent already
 * lists is not repeated. A custom model is labelled by its name (or slug) and claims no capabilities.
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
 * Drops hidden models (a custom model is never hidden), orders the rest (the user's order first, then discovery
 * order) and marks favourites. A hidden model stays when it is `keepVisibleId`, the current selection, so an
 * existing choice never silently disappears. It is flagged `isHidden`.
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

/** Stable partition: favourites first, everything else after, each group keeping its order. */
export function groupFavoritesFirst<Row extends { readonly isFavorite?: boolean | undefined }>(
  rows: readonly Row[],
): Row[] {
  return [...rows.filter(row => row.isFavorite === true), ...rows.filter(row => row.isFavorite !== true)]
}

/**
 * The catalog a selection is validated against: live models plus custom ones, with hidden models still valid so a
 * Conversation that chose one is not reset. A session catalog that listed nothing stays unknown, since custom
 * slugs alone must not make it look exhaustive.
 */
export function withCustomModels(view: CatalogView, customModels: readonly HarnessCustomModel[]): CatalogView {
  if (customModels.length === 0) return view
  if (view.kind === 'listed') return { kind: 'listed', models: selectableModels(view.models, customModels) }
  if (view.kind === 'session' && view.models.length > 0) {
    return { kind: 'session', models: selectableModels(view.models, customModels) }
  }
  return view
}

/** The catalog the model list shows: custom models merged, hidden ones removed, ordered, favourites marked. */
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

/** The preference lists `set-model-preferences` carries after starring or un-starring one model. */
export function toggleFavoriteModel(
  preferences: Pick<ModelListPreferences, 'hidden' | 'favorites' | 'order'>,
  slug: string,
): { readonly hidden: string[]; readonly favorites: string[]; readonly order: string[] } {
  const favorites = preferences.favorites.includes(slug)
    ? preferences.favorites.filter(entry => entry !== slug)
    : [...preferences.favorites, slug]
  return { hidden: [...preferences.hidden], favorites, order: [...preferences.order] }
}
