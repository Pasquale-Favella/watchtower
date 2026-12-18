import { ExternalLink } from 'lucide-react'

import { Markdown } from '@/renderer/components/markdown/Markdown'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/renderer/components/ui/dialog'
import type { ReleaseNotesView } from '@/renderer/features/updates/release-notes'
import { useNativeStore } from '@/renderer/platform/hooks/use-native-store'

/** The release notes as markdown text (HTML is skipped by the renderer) with a link to the release page. */
export function ReleaseNotesBody({ notes }: { readonly notes: ReleaseNotesView }): React.JSX.Element {
  const { openExternal } = useNativeStore()
  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div className="max-h-72 min-h-0 overflow-y-auto pr-1 text-xs leading-5">
        <Markdown>{notes.body}</Markdown>
      </div>
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1 text-xs underline-offset-2 hover:underline"
        onClick={() => openExternal(notes.url)}
      >
        View on GitHub
        <ExternalLink aria-hidden className="size-3" />
      </button>
    </div>
  )
}

export function ReleaseNotesHeading({ notes }: { readonly notes: ReleaseNotesView }): React.JSX.Element {
  const meta = [notes.version, notes.dateLabel].filter(Boolean).join(' · ')
  return (
    <span className="flex flex-col gap-0.5">
      <span className="text-sm leading-5 font-medium">{notes.title}</span>
      {meta && <span className="text-muted-foreground text-xs leading-4">{meta}</span>}
    </span>
  )
}

/** Popover body shown from the Update button when a release has notes. */
export function ReleaseNotesPopoverContent({
  notes,
  headline,
}: {
  readonly notes: ReleaseNotesView
  readonly headline: string
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <span className="text-xs font-semibold">What's new</span>
        <span className="text-muted-foreground text-xs">{headline}</span>
      </div>
      <ReleaseNotesHeading notes={notes} />
      <ReleaseNotesBody notes={notes} />
    </div>
  )
}

/** Settings > About: the same notes in a dialog. */
export function ReleaseNotesDialog({
  notes,
  open,
  onOpenChange,
}: {
  readonly notes: ReleaseNotesView
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>What's new</DialogTitle>
          <DialogDescription>
            <ReleaseNotesHeading notes={notes} />
          </DialogDescription>
        </DialogHeader>
        <ReleaseNotesBody notes={notes} />
      </DialogContent>
    </Dialog>
  )
}
