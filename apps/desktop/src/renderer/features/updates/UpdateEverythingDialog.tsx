import { useState } from 'react'

import { CopyCommandButton } from '@/renderer/components/blocks/CopyCommandButton'
import { Button } from '@/renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/renderer/components/ui/dialog'
import {
  confirmLabel,
  defaultSelection,
  type HarnessUpdateItem,
  reconcileSelection,
  selectionCount,
  toggleKind,
  type UpdateEverythingPlan,
  type UpdateSelection,
  versionArrow,
} from '@/renderer/features/updates/update-everything'

function ItemRow({
  checkboxLabel,
  checked,
  onToggle,
  title,
  subtitle,
  command,
}: {
  readonly checkboxLabel: string
  readonly checked: boolean
  readonly onToggle: () => void
  readonly title: string
  readonly subtitle: string | null
  readonly command: string | null
}): React.JSX.Element {
  return (
    <li>
      <label className="hover:bg-muted/50 flex cursor-pointer items-start gap-2.5 rounded-md p-2">
        <input
          type="checkbox"
          className="mt-0.5 size-3.5 shrink-0"
          aria-label={checkboxLabel}
          checked={checked}
          onChange={onToggle}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm leading-5 font-medium">{title}</span>
          {subtitle && <span className="text-muted-foreground text-xs">{subtitle}</span>}
          {command && (
            <code className="bg-muted text-muted-foreground mt-0.5 w-fit max-w-full truncate rounded px-1.5 py-0.5 font-mono text-[11px]">
              {command}
            </code>
          )}
        </span>
      </label>
    </li>
  )
}

function ManualRow({ item }: { readonly item: HarnessUpdateItem }): React.JSX.Element {
  const versions = versionArrow(item)
  return (
    <li className="flex flex-col gap-1 rounded-md p-2">
      <span className="text-sm leading-5 font-medium">
        {item.name}
        {versions && <span className="text-muted-foreground ml-2 text-xs font-normal">{versions}</span>}
      </span>
      {item.manualReason && <span className="text-muted-foreground text-xs">{item.manualReason}</span>}
      {item.command && (
        <span className="flex items-center gap-2">
          <code className="bg-muted text-muted-foreground min-w-0 truncate rounded px-1.5 py-0.5 font-mono text-[11px]">
            {item.command}
          </code>
          <CopyCommandButton command={item.command} label="Copy command" variant="ghost" />
        </span>
      )}
    </li>
  )
}

/** Confirmation for "Update everything": the app update plus each one-click Harness update, each opt-out. */
export function UpdateEverythingDialog({
  open,
  onOpenChange,
  plan,
  onConfirm,
}: {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly plan: UpdateEverythingPlan
  readonly onConfirm: (selection: UpdateSelection) => void
}): React.JSX.Element {
  const [selection, setSelection] = useState<UpdateSelection>(() => defaultSelection(plan))
  // Start from the full plan each time the dialog opens.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) setSelection(defaultSelection(plan))
  }
  const effective = reconcileSelection(selection, plan)
  const count = selectionCount(effective)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Update everything</DialogTitle>
          <DialogDescription>
            Coding agents update first, one package manager command each. Then Watchtower downloads its own update and
            asks to restart.
          </DialogDescription>
        </DialogHeader>
        <ul className="flex max-h-72 flex-col gap-0.5 overflow-y-auto" aria-label="Updates to run">
          {plan.app && (
            <ItemRow
              checkboxLabel="Update Watchtower"
              checked={effective.app}
              onToggle={() => setSelection({ ...effective, app: !effective.app })}
              title={plan.app.version ? `Watchtower ${plan.app.version}` : 'Watchtower'}
              subtitle={
                plan.app.phase === 'ready'
                  ? 'Already downloaded. Watchtower restarts to install it. Running agents and terminals stop.'
                  : plan.app.phase === 'downloading'
                    ? 'Downloading now. Watchtower restarts to install it. Running agents and terminals stop.'
                    : 'Downloads, then restarts Watchtower to install. Running agents and terminals stop.'
              }
              command={null}
            />
          )}
          {plan.harnesses.map(item => (
            <ItemRow
              key={item.kind}
              checkboxLabel={`Update ${item.name}`}
              checked={effective.kinds.includes(item.kind)}
              onToggle={() => setSelection(toggleKind(effective, item.kind))}
              title={item.name}
              subtitle={versionArrow(item)}
              command={item.command}
            />
          ))}
        </ul>
        {plan.manual.length > 0 && (
          <section className="flex flex-col gap-1">
            <h3 className="text-muted-foreground text-xs font-medium">Update manually</h3>
            <ul className="flex max-h-40 flex-col overflow-y-auto">
              {plan.manual.map(item => (
                <ManualRow key={item.kind} item={item} />
              ))}
            </ul>
          </section>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={count === 0}
            onClick={() => {
              onOpenChange(false)
              onConfirm(effective)
            }}
          >
            {confirmLabel(effective)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
