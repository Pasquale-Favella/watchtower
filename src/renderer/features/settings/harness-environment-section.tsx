import { Plus, X } from 'lucide-react'
import { useId, useRef, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { Switch } from '@/renderer/components/ui/switch'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import type {
  HarnessEnvironmentVariableInput,
  HarnessEnvironmentVariableView,
} from '@/shared/schemas/harness-settings.js'

import { type ActionOutcome, useAction } from './harness-pane-hooks'
import { InlineError, Section } from './harness-pane-parts'
import {
  editEnvironmentDraftValue,
  emptyEnvironmentDraft,
  type EnvironmentDraft,
  environmentDraftsToInput,
  environmentToDrafts,
  isEnvironmentUnchanged,
  reconcileEnvironmentDrafts,
  renameEnvironmentDraft,
  setDraftSensitive,
} from './harness-state'

const ENCRYPTION_UNAVAILABLE =
  'Secure storage is unavailable on this system, so variables cannot be marked sensitive. Values are saved as plain text.'

/** Environment variables passed to the Harness process. Sensitive values are stored encrypted and never shown again. */
export function HarnessEnvironmentSection({
  harnessName,
  saved,
  encryptionAvailable,
  onSave,
}: {
  readonly harnessName: string
  readonly saved: readonly HarnessEnvironmentVariableView[] | undefined
  readonly encryptionAvailable: boolean
  readonly onSave: (environment: HarnessEnvironmentVariableInput[]) => Promise<ActionOutcome>
}) {
  const [drafts, setDrafts] = useState<EnvironmentDraft[]>(() => environmentToDrafts(saved))
  const [issue, setIssue] = useState<string | null>(null)
  const nextId = useRef(0)
  const idBase = useId()
  const action = useAction()

  // Follow the stored view when it changes (another window, or the result of our own save).
  const [seenSaved, setSeenSaved] = useState(saved)
  // The drafts the last save carried, so reconciling can tell "saved, untouched since" from "edited since".
  const [sent, setSent] = useState<readonly EnvironmentDraft[]>([])
  if (seenSaved !== saved) {
    setSeenSaved(saved)
    setDrafts(current => reconcileEnvironmentDrafts(current, saved, sent, seenSaved))
  }

  const commit = (next: readonly EnvironmentDraft[]) => {
    const result = environmentDraftsToInput(next)
    if (!result.ok) {
      setIssue(result.message)
      return
    }
    setIssue(null)
    if (isEnvironmentUnchanged(result.environment, saved)) return
    setSent(next)
    void action.run(() => onSave(result.environment))
  }
  const update = (id: string, change: (draft: EnvironmentDraft) => EnvironmentDraft) =>
    setDrafts(current => current.map(draft => (draft.id === id ? change(draft) : draft)))
  const remove = (id: string) => {
    const next = drafts.filter(draft => draft.id !== id)
    setDrafts(next)
    commit(next)
  }
  const add = () => setDrafts(current => [...current, emptyEnvironmentDraft(`${idBase}-new-${nextId.current++}`)])

  return (
    <Section
      title="Environment"
      action={
        <Button type="button" variant="ghost" size="xs" onClick={add}>
          <Plus /> Add variable
        </Button>
      }
    >
      <div className="text-muted-foreground px-3 py-2.5 text-[11px]">
        Variables passed to {harnessName} when it starts. Names use letters, digits and underscores.
        {!encryptionAvailable && <span className="mt-1 block">{ENCRYPTION_UNAVAILABLE}</span>}
      </div>
      {drafts.map(draft => {
        const label = draft.name || 'new variable'
        return (
          <div
            key={draft.id}
            role="group"
            aria-label={`Environment variable ${label}`}
            className="flex items-center gap-2 px-3 py-2"
            onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) commit(drafts)
            }}
            onKeyDown={event => {
              if (event.key === 'Enter' && event.target instanceof HTMLInputElement) commit(drafts)
            }}
          >
            <input
              aria-label={`Name of ${label}`}
              value={draft.name}
              placeholder="NAME"
              spellCheck={false}
              className="border-input focus-visible:border-ring focus-visible:ring-ring/50 h-7 w-[9rem] shrink-0 rounded-lg border bg-transparent px-2 font-mono text-[12px] outline-none focus-visible:ring-3"
              onChange={event => update(draft.id, current => renameEnvironmentDraft(current, event.target.value))}
            />
            <input
              aria-label={`Value of ${label}`}
              type={draft.sensitive ? 'password' : 'text'}
              autoComplete="off"
              value={draft.stored ? '' : draft.value}
              placeholder={draft.stored ? 'Stored securely. Type to replace.' : 'value'}
              spellCheck={false}
              className="border-input focus-visible:border-ring focus-visible:ring-ring/50 h-7 min-w-0 flex-1 rounded-lg border bg-transparent px-2 font-mono text-[12px] outline-none focus-visible:ring-3"
              onChange={event => update(draft.id, current => editEnvironmentDraftValue(current, event.target.value))}
            />
            <TextTooltip
              label={encryptionAvailable ? 'Store this value encrypted and hide it' : ENCRYPTION_UNAVAILABLE}
              trigger={
                <span className="flex shrink-0 items-center gap-1.5">
                  <Switch
                    size="sm"
                    aria-label={`Sensitive ${label}`}
                    checked={draft.sensitive}
                    disabled={!encryptionAvailable && !draft.sensitive}
                    onCheckedChange={sensitive => {
                      const next = drafts.map(item =>
                        item.id === draft.id ? setDraftSensitive(item, sensitive) : item,
                      )
                      setDrafts(next)
                      // A stored secret cannot be revealed, so un-marking it waits for the value to be typed again.
                      if (!draft.stored) commit(next)
                    }}
                  />
                  <span className="text-muted-foreground text-[11px]">Sensitive</span>
                </span>
              }
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`Remove ${label}`}
              onClick={() => remove(draft.id)}
            >
              <X />
            </Button>
          </div>
        )
      })}
      {drafts.length === 0 && <p className="text-muted-foreground px-3 py-2.5 text-[11px]">No variables.</p>}
      <InlineError message={issue ?? action.error} />
    </Section>
  )
}
