import {
  HARNESS_SETTINGS_LIMITS,
  type HarnessCustomModel,
  type HarnessInstanceView,
} from '@watchtower/shared/schemas/harness-settings'

import type { HarnessModelPreferences } from '@/renderer/features/harnesses/public'

// ── Models ───────────────────────────────────────────────────────────────────

export interface DiscoveredModel {
  readonly id: string
  readonly label: string
  readonly description?: string | undefined
}

export type HarnessModelGroup = 'favorite' | 'visible' | 'hidden'

export interface HarnessModelRow {
  readonly slug: string
  readonly name: string
  readonly description: string | null
  readonly isCustom: boolean
  /** A favourite the Harness no longer reports; listed so its star can be cleared. */
  readonly unreported: boolean
  readonly hidden: boolean
  readonly favorite: boolean
  readonly group: HarnessModelGroup
  readonly canMoveUp: boolean
  readonly canMoveDown: boolean
}

export interface HarnessModelList {
  readonly rows: readonly HarnessModelRow[]
  /** Every slug in preferred order before grouping; the base for move up/down. */
  readonly baseOrder: readonly string[]
}

export function preferencesFromSettings(settings: HarnessInstanceView | undefined): HarnessModelPreferences {
  return {
    hidden: settings?.config?.hiddenModels ?? [],
    favorites: settings?.config?.favoriteModels ?? [],
    order: settings?.config?.modelOrder ?? [],
    customModels: settings?.config?.customModels ?? [],
  }
}

/** Slugs listed in `order` come first in that order; the rest follow in their original order. */
export function applyModelOrder<T extends { readonly slug: string }>(
  items: readonly T[],
  order: readonly string[],
): T[] {
  const rank = new Map(order.map((slug, index) => [slug, index]))
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const left = rank.get(a.item.slug)
      const right = rank.get(b.item.slug)
      if (left !== undefined && right !== undefined) return left - right
      if (left !== undefined) return -1
      if (right !== undefined) return 1
      return a.index - b.index
    })
    .map(entry => entry.item)
}

/** Discovered models plus custom ones, ordered, then grouped favourites, shown, hidden. Custom models are never hidden. */
export function buildModelList(input: {
  readonly discovered: readonly DiscoveredModel[]
  readonly preferences: HarnessModelPreferences
}): HarnessModelList {
  const { discovered, preferences } = input
  const hidden = new Set(preferences.hidden)
  const favorites = new Set(preferences.favorites)
  const known = new Set<string>()
  const base: Array<Omit<HarnessModelRow, 'group' | 'canMoveUp' | 'canMoveDown' | 'hidden' | 'favorite'>> = []
  const push = (slug: string, name: string, description: string | null, isCustom: boolean, unreported: boolean) => {
    if (known.has(slug)) return
    known.add(slug)
    base.push({ slug, name, description, isCustom, unreported })
  }
  for (const model of discovered) push(model.id, model.label || model.id, model.description ?? null, false, false)
  for (const model of preferences.customModels) push(model.slug, model.name ?? model.slug, null, true, false)
  for (const slug of preferences.favorites) push(slug, slug, null, false, true)
  const ordered = applyModelOrder(base, preferences.order)
  const withState = ordered.map(model => {
    const isHidden = !model.isCustom && hidden.has(model.slug)
    const favorite = favorites.has(model.slug)
    const group: HarnessModelGroup = favorite ? 'favorite' : isHidden ? 'hidden' : 'visible'
    return { ...model, hidden: isHidden, favorite, group }
  })
  const groups: HarnessModelGroup[] = ['favorite', 'visible', 'hidden']
  const rows = groups.flatMap(group => {
    const members = withState.filter(model => model.group === group)
    return members.map((model, index) => ({
      ...model,
      canMoveUp: group !== 'hidden' && index > 0,
      canMoveDown: group !== 'hidden' && index < members.length - 1,
    }))
  })
  return { rows, baseOrder: ordered.map(model => model.slug) }
}

export function filterModelRows(rows: readonly HarnessModelRow[], query: string): readonly HarnessModelRow[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') return rows
  return rows.filter(row => row.name.toLowerCase().includes(needle) || row.slug.toLowerCase().includes(needle))
}

export const MODEL_FILTER_THRESHOLD = 8

/** Swaps `slug` with its neighbour inside its own group and returns the new full order. */
export function moveModel(list: HarnessModelList, slug: string, direction: -1 | 1): readonly string[] {
  const row = list.rows.find(candidate => candidate.slug === slug)
  if (!row) return list.baseOrder
  const group = list.rows.filter(candidate => candidate.group === row.group).map(candidate => candidate.slug)
  const neighbour = group[group.indexOf(slug) + direction]
  if (neighbour === undefined) return list.baseOrder
  const order = [...list.baseOrder]
  const from = order.indexOf(slug)
  const to = order.indexOf(neighbour)
  order[from] = neighbour
  order[to] = slug
  return order
}

export function toggleSlug(slugs: readonly string[], slug: string, present: boolean): string[] {
  const without = slugs.filter(candidate => candidate !== slug)
  return present ? [...without, slug] : without
}

/** Hides every discovered model, or shows them all when they are already all hidden. */
export function nextHiddenForBulk(list: HarnessModelList, hidden: readonly string[], hideAll: boolean): string[] {
  const builtIn = new Set(list.rows.filter(row => !row.isCustom && !row.unreported).map(row => row.slug))
  const kept = hidden.filter(slug => !builtIn.has(slug))
  return hideAll ? [...kept, ...builtIn] : kept
}

export interface ModelCounts {
  readonly total: number
  readonly shown: number
  readonly hidden: number
  readonly favorites: number
  readonly custom: number
}

export function modelCounts(list: HarnessModelList): ModelCounts {
  const rows = list.rows.filter(row => !row.unreported)
  const hidden = rows.filter(row => row.hidden).length
  return {
    total: rows.length,
    shown: rows.length - hidden,
    hidden,
    favorites: list.rows.filter(row => row.favorite).length,
    custom: rows.filter(row => row.isCustom).length,
  }
}

export function modelCountsLabel(counts: ModelCounts): string {
  const parts = [`${counts.shown} of ${counts.total} shown`]
  if (counts.favorites > 0) parts.push(`${counts.favorites} favorite${counts.favorites === 1 ? '' : 's'}`)
  if (counts.custom > 0) parts.push(`${counts.custom} custom`)
  return parts.join(', ')
}

export type CustomModelCheck =
  { readonly ok: true; readonly model: HarnessCustomModel } | { readonly ok: false; readonly message: string }

/** Validates a custom model. `taken` holds every slug already listed (discovered and custom); `editing` is exempt. */
export function checkCustomModel(
  input: { readonly slug: string; readonly name: string },
  taken: ReadonlySet<string>,
  editing: string | null,
): CustomModelCheck {
  const slug = input.slug.trim()
  const name = input.name.trim()
  if (slug === '') return { ok: false, message: 'Enter a model slug.' }
  if (slug.length > HARNESS_SETTINGS_LIMITS.modelSlug)
    return { ok: false, message: `Model slugs are limited to ${HARNESS_SETTINGS_LIMITS.modelSlug} characters.` }
  if (slug.includes('\0')) return { ok: false, message: 'Model slugs cannot contain NUL characters.' }
  if (name.length > HARNESS_SETTINGS_LIMITS.modelName)
    return { ok: false, message: `Names are limited to ${HARNESS_SETTINGS_LIMITS.modelName} characters.` }
  if (slug !== editing && taken.has(slug)) return { ok: false, message: `"${slug}" is already in the list.` }
  return { ok: true, model: name === '' || name === slug ? { slug } : { slug, name } }
}

/** Adds a custom model, or replaces the one named `editing`. */
export function upsertCustomModel(
  models: readonly HarnessCustomModel[],
  model: HarnessCustomModel,
  editing: string | null,
): HarnessCustomModel[] {
  if (editing === null) return [...models, model]
  return models.map(candidate => (candidate.slug === editing ? model : candidate))
}

export function removeCustomModel(models: readonly HarnessCustomModel[], slug: string): HarnessCustomModel[] {
  return models.filter(candidate => candidate.slug !== slug)
}
