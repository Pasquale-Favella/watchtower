import { useAtomValue } from '@effect/atom-react'
import * as Atom from 'effect/reactivity/Atom'

import { connectionInspectionAtom } from '../connections/connection-atoms.js'
import { catalogView, knownModels, type ModelChoice } from '../model-picker/catalog.js'
import { readInspection } from '../model-picker/inspection-family.js'

/** One derived atom per set of connection ids; the key is the JSON-encoded id list so equal lists share an atom. */
const modelsByConnectionFamily = Atom.family((idsKey: string) =>
  Atom.readable(get => {
    const connectionIds: readonly string[] = JSON.parse(idsKey)
    const models = new Map<string, readonly ModelChoice[]>()
    for (const id of connectionIds) {
      const reading = readInspection(get(connectionInspectionAtom(id)))
      const catalog = knownModels(catalogView({ inspection: reading.value, failed: reading.failed }))
      if (catalog) models.set(id, catalog)
    }
    return models
  }),
)

export function useSidebarModels(connectionIds: readonly string[]): ReadonlyMap<string, readonly ModelChoice[]> {
  return useAtomValue(modelsByConnectionFamily(JSON.stringify(connectionIds)))
}
