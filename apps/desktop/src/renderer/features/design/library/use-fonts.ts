import { RegistryContext, useAtomValue } from '@effect/atom-react'
import { designFileUrl, type DesignLibraryView } from '@watchtower/shared/rpc/design'
import type { DesignFont } from '@watchtower/shared/schemas/design-library'
import type { AtomRegistry } from 'effect/reactivity/AtomRegistry'
import { useContext } from 'react'

import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'

import { addFile, addingFilesAtom, fileProblem, pickFontFiles } from '../design-files.js'
import { type AddedFont, addFonts, removeFont } from './token-changes.js'
import { changeTokens, useTokenChange } from './use-library.js'

/** Its own name, because the app itself may use a font of the same family. */
const sampleOf = ({ faces: [face] }: DesignFont): string => `design-${face?.file.slice(0, 16)}`

const sampleCss =
  (screensUrl: string) =>
  (font: DesignFont): string =>
    `@font-face { font-family: "${sampleOf(font)}"; src: url("${designFileUrl(screensUrl, font.faces[0]?.file ?? '')}"); }`

type Added = { readonly font: AddedFont } | { readonly file: File; readonly problem: string }

async function readFonts(registry: AtomRegistry, files: readonly File[]): Promise<readonly Added[]> {
  const added: Added[] = []
  for (const file of files)
    try {
      const { font } = await addFile(registry, file)
      added.push(font ? { font } : { file, problem: 'It is an image, not a font.' })
    } catch (cause) {
      added.push({ file, problem: fileProblem(cause) })
    }
  return added
}

export function useFonts({ projectId, screensUrl, tokens }: DesignLibraryView) {
  const registry = useContext(RegistryContext)
  const { remove } = useTokenChange(projectId)
  const adding = useAtomValue(addingFilesAtom) > 0

  const add = async (files: readonly File[]) => {
    if (files.length === 0) return
    const added = await readFonts(registry, files)
    const fonts = added.flatMap(item => ('font' in item ? [item.font] : []))
    if (fonts.length > 0) await changeTokens(registry, projectId, "Couldn't add the fonts", addFonts(fonts))
    const [failed, ...others] = added.flatMap(item => ('problem' in item ? [item] : []))
    if (failed)
      showErrorToast(
        'design:fonts',
        others.length === 0 ? `Couldn't add ${failed.file.name}` : `Couldn't add ${others.length + 1} files`,
        others.length === 0 ? failed.problem : `${failed.file.name}: ${failed.problem}`,
      )
  }
  return {
    css: tokens.fonts.map(sampleCss(screensUrl)).join('\n'),
    sampleOf,
    adding,
    add,
    addPicked: async () => add(await pickFontFiles()),
    remove: (family: string) =>
      void remove(family, removeFont(family), 'Screens that use it keep it until you update them.'),
  }
}
