import {
  componentMark,
  type DesignComponent,
  type DesignComponentProperty,
  type DesignComponentRef,
} from '@watchtower/shared/schemas/design-library'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'

import { componentContentAtom, libraryOfDesignAtom } from '../design-atoms.js'
import { type CanvasPlace, readTarget } from './canvas-commands.js'
import { componentRefOf, instanceOf, ownElements, parseOne, PART, SLOT } from './component.js'
import { propertiesIn, TEXT_PROPERTY, TOGGLE_PROPERTY } from './component-capture.js'
import { canMakeComponent } from './component-commands.js'
import { isChanged } from './component-revision.js'
import { isText, keyOf, layerOf } from './document.js'
import { editorStateAtom } from './editor-atoms.js'

/** The instance that the selected layer is, or is in. */
export interface SelectedInstance {
  readonly key: string
  readonly ref: DesignComponentRef
  /** Null when the library no longer has it. */
  readonly component: DesignComponent | null
  readonly outdated: boolean
  /** Null until its component was read. */
  readonly properties: readonly DesignComponentProperty[] | null
  /** The layers whose content is each instance's own. */
  readonly slots: readonly string[]
  /** Something was changed that the component does not offer as a property. */
  readonly changed: boolean
  /** The layer inside it that could become a property. */
  readonly inner: {
    readonly key: string
    readonly text: boolean
    /** The slot that holds it, whose content is the instance's own. */
    readonly slot: string | null
    /** The property that it is already. */
    readonly bound: string | null
  } | null
}

const boundTo = (layer: Element): string | null =>
  [TEXT_PROPERTY, TOGGLE_PROPERTY, SLOT].map(name => layer.getAttribute(name)).find(name => name !== null) ?? null

const slotNames = (html: string): readonly string[] => {
  const template = parseOne(document, html)
  return template ? ownElements(template).flatMap(element => element.getAttribute(SLOT) ?? []) : []
}

export const selectedInstanceAtom = Atom.family(({ designId, pageId }: CanvasPlace) =>
  Atom.make((get): SelectedInstance | null => {
    // Changes with every edit of the screen.
    get(editorStateAtom(designId))
    const target = readTarget(get, { designId, pageId })
    const document = target?.editor.documentOf(target.screen.id)
    const [key] = target?.keys ?? []
    const layer = document && key !== undefined && target?.keys.length === 1 ? layerOf(document, key) : null
    const instance = layer && instanceOf(layer)
    const ref = instance && componentRefOf(instance)
    if (!layer || !instance || !ref) return null
    const component = get(libraryOfDesignAtom(designId))?.components.find(({ id }) => id === ref.componentId) ?? null
    const content = component && Option.getOrNull(AsyncResult.value(get(componentContentAtom(componentMark(ref)))))
    return {
      key: keyOf(instance),
      ref,
      component,
      outdated: component !== null && component.revision > ref.revision,
      properties: content && propertiesIn(instance, content.properties),
      slots: content ? slotNames(content.html) : [],
      changed: content !== null && isChanged(instance, content),
      inner:
        layer === instance
          ? null
          : {
              key: keyOf(layer),
              slot: layer.parentElement?.closest(`[${SLOT}]`)?.getAttribute(SLOT) ?? null,
              // Setting its words would drop the styles of those inside.
              text: isText(layer) && layer.childElementCount === 0,
              bound: layer.hasAttribute(PART) ? boundTo(layer) : null,
            },
    }
  }),
)

export const canMakeComponentAtom = Atom.family((place: CanvasPlace) =>
  Atom.make((get): boolean => {
    get(editorStateAtom(place.designId))
    const target = readTarget(get, place)
    return target !== null && get(libraryOfDesignAtom(place.designId)) !== null && canMakeComponent(target)
  }),
)

/** The name offered for the component that is being made of the selected layer. Null while none is. */
export const makingAtom = Atom.make<string | null>(null)
