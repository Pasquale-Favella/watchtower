import { ExternalLink } from 'lucide-react'
import { useState } from 'react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/renderer/components/ui/alert-dialog'
import { Button } from '@/renderer/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/renderer/components/ui/popover'
import { ReleaseNotesPopoverContent } from '@/renderer/features/updates/ReleaseNotes'
import { UpdateEverythingDialog } from '@/renderer/features/updates/UpdateEverythingDialog'
import { UpdateStatusIcon } from '@/renderer/features/updates/UpdateStatusIcon'
import { useSidebarUpdatesStore } from '@/renderer/features/updates/use-updates-store'
import { useNativeStore } from '@/renderer/platform/hooks/use-native-store'
import { cn } from '@/renderer/platform/lib/utils'

/**
 * The sidebar Update button: checks the app and the coding agents, then downloads,
 * restarts or opens "Update everything" depending on what is waiting. Its accessible name is always "Updates".
 */
export function SidebarUpdateButton(): React.JSX.Element {
  const store = useSidebarUpdatesStore()
  const { openExternal } = useNativeStore()
  const { view, notes } = store
  const [confirmInstall, setConfirmInstall] = useState(false)
  const [everythingOpen, setEverythingOpen] = useState(false)
  const [popoverOpen, setPopoverOpen] = useState(false)

  const handleClick = () => {
    if (view.disabled) return
    switch (view.action) {
      case 'check':
        void store.checkAll()
        return
      case 'download':
        store.downloadApp()
        return
      case 'install':
        setConfirmInstall(true)
        return
      case 'everything':
        setEverythingOpen(true)
        return
      case 'none':
        return
    }
  }

  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label="Updates"
      aria-disabled={view.disabled || undefined}
      data-update-state={view.icon}
      data-update-action={view.action}
      className={cn(
        'text-sidebar-foreground/80 hover:text-sidebar-foreground',
        view.disabled && 'cursor-default opacity-70',
        view.icon === 'error' && 'text-destructive',
      )}
      onClick={handleClick}
      onFocus={event => {
        if (event.currentTarget.matches(':focus-visible')) setPopoverOpen(true)
      }}
    >
      <UpdateStatusIcon icon={view.icon} progress={view.progress} />
    </Button>
  )

  return (
    <>
      {/* One trigger for every state: swapping a tooltip for a popover would remount the button and drop its focus. */}
      <Popover
        open={popoverOpen}
        onOpenChange={(open, details) => {
          // The click is the action (download, restart, check); only hover and focus open the popover.
          if (details.reason === 'trigger-press') {
            details.cancel()
            return
          }
          setPopoverOpen(open)
        }}
      >
        <PopoverTrigger openOnHover delay={200} closeDelay={150} render={button} />
        <PopoverContent side="top" align="start" initialFocus={false} className="w-80" aria-label="Update details">
          <div className="flex flex-col gap-2">
            <div className="flex flex-col gap-0.5 text-xs">
              <span className="font-medium">{view.title}</span>
              {view.detail && <span className="text-muted-foreground">{view.detail}</span>}
            </div>
            {notes !== null && view.appUpdate && (
              <ReleaseNotesPopoverContent notes={notes} headline="Included in this update" />
            )}
            {view.offerReleasePage && (
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex w-fit items-center gap-1 rounded-sm text-xs underline-offset-2 outline-none hover:underline focus-visible:ring-2"
                onClick={() => openExternal(store.releaseUrl)}
              >
                Open release page
                <ExternalLink aria-hidden className="size-3" />
              </button>
            )}
          </div>
        </PopoverContent>
      </Popover>
      {/* The button's name is always "Updates"; what it currently means is announced here as it changes. */}
      <span role="status" className="sr-only">
        {view.title}
        {view.detail ? `. ${view.detail}` : ''}
      </span>

      <AlertDialog open={confirmInstall} onOpenChange={setConfirmInstall}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Restart to update</AlertDialogTitle>
            <AlertDialogDescription>
              Watchtower closes and reopens to install
              {store.status?.latestVersion ? ` version ${store.status.latestVersion}` : ' the update'}, then opens
              again. Running agents and terminals stop.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Not now</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmInstall(false)
                store.installApp()
              }}
            >
              Restart to update
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <UpdateEverythingDialog
        open={everythingOpen}
        onOpenChange={setEverythingOpen}
        plan={store.plan}
        onConfirm={selection => void store.runEverything(selection)}
      />
    </>
  )
}
