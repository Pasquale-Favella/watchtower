import { Input as InputPrimitive } from '@base-ui/react/input'
import { cva, type VariantProps } from 'class-variance-authority'
import * as React from 'react'

import { cn } from '@/renderer/platform/lib/utils'

const inputVariants = cva(
  'border-input file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 disabled:bg-input/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 w-full min-w-0 rounded-lg border bg-transparent px-2.5 py-1 transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium focus-visible:ring-3 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-3',
  {
    variants: {
      size: {
        default: 'h-8 text-base md:text-sm',
        sm: 'h-7 text-[12.5px] md:text-[12.5px]',
      },
    },
    defaultVariants: { size: 'default' },
  },
)

/** `size` is the control's height and type scale; it replaces the HTML `size` attribute (a character width). */
function Input({
  className,
  type,
  size,
  ...props
}: Omit<React.ComponentProps<'input'>, 'size'> & VariantProps<typeof inputVariants>) {
  return <InputPrimitive type={type} data-slot="input" className={cn(inputVariants({ size }), className)} {...props} />
}

export { Input }
