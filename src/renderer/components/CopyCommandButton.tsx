import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'

const COPIED_MS = 1500

/** Copies a shell command to the clipboard and says so for a moment ("Copied"), or says it could not. */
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
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  // The result is a passing notice: the label returns to `label` after a moment, whether the copy worked or not.
  const show = (result: 'copied' | 'failed') => {
    setState(result)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setState('idle'), COPIED_MS)
  }
  const text = state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : label
  return (
    <Button
      type="button"
      variant={variant}
      size="xs"
      // The accessible name always contains the visible text: the longer description gives way to the result.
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
