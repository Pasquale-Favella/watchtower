import { Check, Copy } from 'lucide-react'

import { useCopyResultNotice } from '@/renderer/components/blocks/use-copy-result-notice'
import { Button } from '@/renderer/components/ui/button'

const COPIED_MS = 1500

export function CopyCommandButton({
  command,
  label = 'Copy',
  ariaLabel,
  variant = 'outline',
}: {
  readonly command: string
  readonly label?: string
  readonly ariaLabel?: string
  readonly variant?: 'outline' | 'ghost'
}): React.JSX.Element {
  // The label returns after a moment, whether the copy worked or not.
  const { state, show } = useCopyResultNotice(COPIED_MS)
  const text = state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : label
  return (
    <Button
      type="button"
      variant={variant}
      size="xs"
      // The accessible name must contain the visible text, so the result replaces the longer description.
      aria-label={state === 'idle' ? (ariaLabel ?? `Copy command ${command}`) : text}
      onClick={() => {
        navigator.clipboard.writeText(command).then(
          () => show('copied'),
          () => show('failed'),
        )
      }}
    >
      {state === 'copied' ? <Check /> : <Copy />}
      {text}
    </Button>
  )
}
