import type { ReactNode } from 'react'

export function Kbd({ children }: { readonly children: ReactNode }) {
  return (
    <kbd
      data-slot="kbd"
      className="bg-muted text-muted-foreground inline-flex h-5 min-w-5 items-center justify-center rounded px-1 font-sans text-[0.6875rem] font-medium [&_svg]:size-3"
    >
      {children}
    </kbd>
  )
}

/** A footer entry: the keys, then what they do. */
export function KeyHint({ keys, children }: { readonly keys: readonly string[]; readonly children: ReactNode }) {
  return (
    <span data-slot="key-hint" className="flex items-center gap-1">
      {keys.map(key => (
        <Kbd key={key}>{key}</Kbd>
      ))}
      {children}
    </span>
  )
}
