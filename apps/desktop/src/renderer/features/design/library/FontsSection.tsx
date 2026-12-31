import type { DesignLibraryView } from '@watchtower/shared/rpc/design'
import type { DesignFontFace } from '@watchtower/shared/schemas/design-file'
import type { DesignFont } from '@watchtower/shared/schemas/design-library'
import { Plus, X } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/renderer/components/ui/button'

import { DeleteDialog } from '../DeleteDialog'
import { IconButton, Section } from '../editor/fields'
import { useFonts } from './use-fonts'

const facesLabel = (faces: readonly DesignFontFace[]): string => {
  const range = faces.find(({ weight }) => weight.includes(' '))
  if (range) return `Weights ${range.weight.replace(' ', ' to ')}`
  return faces.length === 1 ? '1 style' : `${faces.length} styles`
}

/** The font files the designs of a Project bring along. */
export function FontsSection({ library }: { readonly library: DesignLibraryView }) {
  const { css, sampleOf, adding, add, addPicked, remove } = useFonts(library)
  const [removing, setRemoving] = useState<string | null>(null)
  const { fonts } = library.tokens
  return (
    // Files can be dropped anywhere on it.
    <div
      onDragOver={event => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault()
      }}
      onDrop={event => {
        event.preventDefault()
        void add([...event.dataTransfer.files])
      }}
    >
      <style>{css}</style>
      <Section
        title="Font files"
        action={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Add font files"
            title="Add font files"
            aria-disabled={adding}
            onClick={() => {
              if (!adding) void addPicked()
            }}
          >
            <Plus />
          </Button>
        }
      >
        {fonts.length === 0 && (
          <p className="text-muted-foreground text-xs">
            {adding ? 'Adding…' : 'Drop font files here to use them on every screen.'}
          </p>
        )}
        {fonts.map(font => (
          <FontRow key={font.family} font={font} sample={sampleOf(font)} onRemove={() => setRemoving(font.family)} />
        ))}
      </Section>
      {removing !== null && (
        <DeleteDialog
          title={`Delete ${removing}?`}
          description="Screens that use it keep it until you update them. Then they show the next font in their list."
          onDelete={() => remove(removing)}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  )
}

function FontRow({
  font: { family, faces },
  sample,
  onRemove,
}: {
  readonly font: DesignFont
  readonly sample: string
  readonly onRemove: () => void
}) {
  return (
    <div className="flex min-h-8 items-center gap-2 text-xs">
      <span aria-hidden className="w-8 shrink-0 text-center text-xl leading-none" style={{ fontFamily: sample }}>
        Ag
      </span>
      <span className="min-w-0 flex-1 truncate" title={family}>
        {family}
      </span>
      <span className="text-muted-foreground shrink-0">{facesLabel(faces)}</span>
      <IconButton label={`Delete ${family}`} onClick={onRemove}>
        <X />
      </IconButton>
    </div>
  )
}
