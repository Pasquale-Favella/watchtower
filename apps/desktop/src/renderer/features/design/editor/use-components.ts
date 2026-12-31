import { RegistryContext, useAtom, useAtomValue } from '@effect/atom-react'
import {
  type DesignComponent,
  type DesignComponentId,
  type DesignComponentProperty,
  type DesignLibrary,
  propertyLabel,
} from '@watchtower/shared/schemas/design-library'
import { useContext } from 'react'
import { toast } from 'sonner'

import { libraryOfDesignAtom } from '../design-atoms.js'
import { applyLibrary } from '../library/use-library.js'
import { type CanvasPlace, revealBox, targetOf } from './canvas-commands.js'
import { canMakeComponentAtom, makingAtom, selectedInstanceAtom } from './component-atoms.js'
import {
  addOption,
  addProperty,
  addVariant,
  type ComponentPlace,
  detachInstance,
  insertComponent,
  makeComponent,
  type PropertyKind,
  pushInstance,
  removeFrom,
  restoreInstance,
  setProperty,
  updateInstances,
} from './component-commands.js'
import { layerName, layerOf } from './document.js'
import { overlayAtom, selectionAtom } from './editor-atoms.js'
import type { Target } from './layer-commands.js'

export const useDesignLibrary = (place: CanvasPlace): DesignLibrary | null =>
  useAtomValue(libraryOfDesignAtom(place.designId))

export function useComponentCommands(place: CanvasPlace) {
  const registry = useContext(RegistryContext)
  const run = (command: (components: ComponentPlace, target: Target) => unknown) => {
    const library = registry.get(libraryOfDesignAtom(place.designId))
    const target = targetOf(registry, place)
    if (library && target) return command({ registry, library }, target)
  }
  return {
    make: (name: string) => run((components, target) => makeComponent(components, target, name)),
    /** Does nothing when the user selected another screen meanwhile. */
    insert: (componentId: DesignComponentId) =>
      run(async (components, target) => {
        const keys = await insertComponent(components, target, componentId)
        if (!keys || targetOf(registry, place)?.screen.id !== target.screen.id) return
        registry.set(selectionAtom(place.designId), { screenIds: [target.screen.id], keys })
        const [box] = registry.get(overlayAtom(place)).boxes
        if (box) revealBox(registry, place, box)
      }),
  }
}

/** Asks for a name first. */
export function useMakeComponent(place: CanvasPlace) {
  const registry = useContext(RegistryContext)
  return {
    possible: useAtomValue(canMakeComponentAtom(place)),
    start: () => {
      const target = targetOf(registry, place)
      const document = target?.editor.documentOf(target.screen.id)
      const layer = document && layerOf(document, target?.keys[0] ?? '')
      if (layer) registry.set(makingAtom, layerName(layer))
    },
  }
}

export const useMakingComponent = () => useAtom(makingAtom)

/** Null when the selected layer has nothing to do with a component. */
export function useInstance(place: CanvasPlace) {
  const registry = useContext(RegistryContext)
  const selected = useAtomValue(selectedInstanceAtom(place))
  if (!selected) return null
  const run = (
    command: (components: ComponentPlace, target: Target, instance: Element, document: Document) => unknown,
  ) => {
    const library = registry.get(libraryOfDesignAtom(place.designId))
    const target = targetOf(registry, place)
    const document = target?.editor.liveOf(target.screen.id)
    const instance = document && layerOf(document, selected.key)
    if (library && target && instance) void command({ registry, library }, target, instance, document)
  }
  const names = [...(selected.properties?.map(({ name }) => name) ?? []), ...selected.slots]
  const rename = (component: DesignComponent, property: string, option: string | null, label: string) => {
    const library = registry.get(libraryOfDesignAtom(place.designId))
    const operation = { _tag: 'renameProperty', componentId: component.id, property, option, label } as const
    return library && applyLibrary(registry, library.projectId, "Couldn't rename the property", [operation])
  }
  return {
    ...selected,
    names,
    select: () => registry.update(selectionAtom(place.designId), selection => ({ ...selection, keys: [selected.key] })),
    push: () => run((components, target, instance) => pushInstance(components, target, instance)),
    update: () => run((components, target) => updateInstances(components, target, selected.ref.componentId)),
    reset: () => run(restoreInstance),
    detach: () => run((_, target, instance) => detachInstance(target, instance)),
    set: (property: DesignComponentProperty) => run((_, target, instance) => setProperty(target, instance, property)),
    addProperty: (kind: PropertyKind, typed: string) =>
      run((components, target, instance, document) => {
        const layer = selected.inner && layerOf(document, selected.inner.key)
        if (layer) return addProperty(components, target, { instance, layer, kind, taken: names, typed })
      }),
    /** Null for the property itself. */
    removeProperty: (name: string, option: string | null) =>
      run((components, target, instance) => {
        const { component } = selected
        if (component) return removeFrom(components, target, { instance, component, removal: { name, option } })
      }),
    renameProperty: async (property: string, option: string | null, label: string) => {
      const { component } = selected
      if (!component || !(await rename(component, property, option, label))) return
      const former = propertyLabel(component.labels, property, option)
      toast(`Renamed ${former} to ${label}`, {
        id: 'design:component',
        description: undefined,
        action: { label: 'Undo', onClick: () => void rename(component, property, option, former) },
      })
    },
    /** Keeps how the instance looks now as one more choice of a variant. */
    addOption: (variant: Extract<DesignComponentProperty, { _tag: 'variant' }>, typed: string) =>
      run((components, target, instance) => addOption(components, target, { instance, variant, typed })),
    addVariant: (typed: string, typedOption: string) =>
      run((components, target, instance) =>
        addVariant(components, target, { instance, taken: names, typed, typedOption }),
      ),
  }
}
export type InstanceActions = NonNullable<ReturnType<typeof useInstance>>
