import type { DesignFontFace } from '@watchtower/shared/schemas/design-file'
import type { DesignFont, DesignTokenSet } from '@watchtower/shared/schemas/design-library'
import { Plus, X } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/renderer/components/ui/button'

import { DeleteDialog } from '../DeleteDialog'
import { IconButton, Section } from '../editor/fields'
import type { useFonts } from './use-fonts'

const facesLabel = (faces: readonly DesignFontFace[]): string => {
  const range = faces.find(({ weight }) => weight.includes(' '))
  if (range) return `Weights ${range.weight.replace(' ', ' to ')}`
  return faces.length === 1 ? '1 style' : `${faces.length} styles`
}

/** The font files the designs of a Project bring along. */
export function FontsSection({
  tokens,
  fonts: { css, sampleOf, adding, addPicked, remove },
  onDeleted,
}: {
  readonly tokens: DesignTokenSet
  readonly fonts: ReturnType<typeof useFonts>
  readonly onDeleted: () => void
}) {
  const [removing, setRemoving] = useState<string | null>(null)
  const { fonts } = tokens
  return (
    <>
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
          onDelete={() => void remove(removing).then(onDeleted)}
          onClose={() => setRemoving(null)}
        />
      )}
    </>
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
