import { ErrorPanel } from '@/renderer/components/blocks/ErrorPanel'
import { Button } from '@/renderer/components/ui/button'

export function ReadFailure({ message, onRetry }: { readonly message: string; readonly onRetry: () => void }) {
  return (
    <div className="m-auto flex w-full max-w-sm flex-col items-center gap-3 p-6">
      <ErrorPanel message={message} className="w-full" />
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  )
}
