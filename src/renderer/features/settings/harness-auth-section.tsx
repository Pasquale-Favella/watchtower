import { Check, Copy } from 'lucide-react'
import { type FormEvent, useEffect, useRef, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { useNativeStore } from '@/renderer/shared/hooks/use-native-store'
import type { HarnessAuthResponse } from '@/shared/schemas/harness-auth.js'
import { type HarnessDriver, harnessDriverInfo } from '@/shared/schemas/harness-drivers.js'

import { useAction } from './harness-pane-hooks'
import { MaskedEmailText } from './harness-pane-parts'
import {
  authAccountDescription,
  authStartLabel,
  interactionUrl,
  isAuthActive,
  selectedAuthMethod,
} from './harness-setup-logic'
import { ConfirmRemove } from './pane-parts'
import { useHarnessAuthStore } from './use-settings-store'

const COPIED_MS = 1500

/** The values typed into the current interaction. They belong to one flow step and are dropped when it changes. */
interface InteractionDraft {
  readonly key: string
  readonly values: Readonly<Record<string, string>>
}

/**
 * The Account row of a Harness Instance: sign-in method, sign-in and sign-out, and the interaction the running flow
 * asks for (browser link and pasted callback, credentials, device code). Credentials travel only on the respond
 * request; the app never receives a secret back. Rendered as one row, so the caller supplies the surrounding card.
 */
export function HarnessAuthSection({
  instanceId,
  driver,
  disabledReason,
}: {
  readonly instanceId: string
  readonly driver: HarnessDriver
  /** Why sign-in cannot start yet (for example the runtime is not installed); shown instead of the buttons. */
  readonly disabledReason?: string | undefined
}) {
  const store = useHarnessAuthStore(instanceId)
  const { openExternal } = useNativeStore()
  const action = useAction()
  const [chosenMethodId, setChosenMethodId] = useState('')
  const [draft, setDraft] = useState<InteractionDraft>({ key: '', values: {} })
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  const copyTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(copyTimer.current), [])
  // The copy result is a passing notice: it returns to the idle label after a moment, whether it worked or not.
  const showCopy = (result: 'copied' | 'failed') => {
    setCopy(result)
    window.clearTimeout(copyTimer.current)
    copyTimer.current = window.setTimeout(() => setCopy('idle'), COPIED_MS)
  }

  const auth = store.state.data
  const loadError = store.state.error
  const interaction = auth?.interaction ?? null
  const active = isAuthActive(auth)
  const methods = auth?.methods ?? []
  const method = auth === null ? null : (selectedAuthMethod(auth, chosenMethodId) ?? methods[0] ?? null)
  const url = interactionUrl(interaction)
  const flowId = auth?.flowId ?? null
  const driverLabel = harnessDriverInfo(driver).label
  const disabled = action.pending || auth === null || loadError !== null
  const blocked = disabledReason !== undefined && !active && auth?.signedIn !== true

  const draftKey = `${flowId ?? ''}:${interaction?.id ?? ''}`
  const values = draft.key === draftKey ? draft.values : {}
  const setValue = (name: string, value: string) => setDraft({ key: draftKey, values: { ...values, [name]: value } })
  const clearDraft = () => setDraft({ key: '', values: {} })

  const send = (response: HarnessAuthResponse): Promise<boolean> => {
    if (auth === null || flowId === null || interaction === null) return Promise.resolve(false)
    return action.run(() => store.respond({ instanceId, flowId, interactionId: interaction.id, response }))
  }
  const needsConsent = interaction?.type === 'browser' && interaction.requiresConsent

  const openBrowser = async () => {
    if (url === null) return
    if (needsConsent && !(await send({ type: 'browser', action: 'accept' }))) return
    openExternal(url)
  }
  const copyLink = async () => {
    if (url === null) return
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      showCopy('failed')
      return
    }
    showCopy('copied')
    if (needsConsent) await send({ type: 'browser', action: 'accept' })
  }
  const start = () =>
    void action.run(() =>
      store.start({ instanceId, ...(methods.length > 1 && method !== null ? { methodId: method.id } : {}) }),
    )
  const submitCredentials = (event: FormEvent) => {
    event.preventDefault()
    void send({ type: 'credentials', values }).then(sent => {
      if (sent) clearDraft()
    })
  }
  const submitCallback = (event: FormEvent) => {
    event.preventDefault()
    const callbackUrl = values['callback']?.trim() ?? ''
    if (flowId === null || callbackUrl === '') return
    void action
      .run(() => store.complete({ instanceId, flowId, callbackUrl }))
      .then(sent => {
        if (sent) clearDraft()
      })
  }

  const startLabel = auth === null ? null : authStartLabel(auth, method)
  const failure = auth?.phase === 'failed' ? auth.message : null
  const showCallbackForm = interaction?.type === 'browser' && interaction.acceptsCallback
  const idPrefix = `harness-auth-${instanceId}`

  return (
    <div role="group" aria-label="Account" className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-foreground text-[12.5px] font-medium">Account</span>
          <span role="status" className="text-muted-foreground text-[11px] break-words">
            {auth === null ? (
              loadError === null ? (
                'Checking sign-in…'
              ) : (
                'Sign-in status is unavailable.'
              )
            ) : (
              <MaskedEmailText text={authAccountDescription(auth, method)} />
            )}
          </span>
          {blocked && <span className="text-muted-foreground text-[11px]">{disabledReason}</span>}
          {failure && (
            <span role="status" className="text-destructive text-[11px] break-words">
              {failure}
            </span>
          )}
        </div>
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
          {!active && methods.length > 1 && method !== null && (
            <Select
              value={method.id}
              disabled={disabled}
              onValueChange={value => {
                if (typeof value === 'string') setChosenMethodId(value)
              }}
            >
              <SelectTrigger size="sm" aria-label="Sign-in method" className="w-44 text-[12px]">
                <SelectValue>{method.label}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {methods.map(item => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {url !== null && (
            <>
              <Button type="button" variant="outline" size="xs" disabled={disabled} onClick={() => void openBrowser()}>
                Open browser
              </Button>
              <Button type="button" variant="ghost" size="xs" disabled={disabled} onClick={() => void copyLink()}>
                {copy === 'copied' ? <Check /> : <Copy />}
                {copy === 'copied' ? 'Copied' : copy === 'failed' ? 'Copy failed' : 'Copy link'}
              </Button>
            </>
          )}
          {active && flowId !== null ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label="Cancel sign-in"
              disabled={disabled}
              onClick={() => void action.run(() => store.cancel({ instanceId, flowId }))}
            >
              Cancel
            </Button>
          ) : (
            startLabel !== null && (
              <Button type="button" variant="outline" size="xs" disabled={disabled || blocked} onClick={start}>
                {startLabel}
              </Button>
            )
          )}
          {!active && auth?.signedIn === true && (
            <ConfirmRemove
              label="Sign out"
              prompt={`Sign out of ${driverLabel}?`}
              onConfirm={() => void action.run(() => store.logout({ instanceId }))}
            />
          )}
        </div>
      </div>

      {interaction?.type === 'deviceCode' && (
        <p className="text-muted-foreground text-[12px]">
          Enter code{' '}
          <code className="text-foreground bg-muted rounded px-1 py-0.5 font-mono select-all">{interaction.code}</code>{' '}
          in your browser.
        </p>
      )}

      {interaction?.type === 'credentials' && (
        <form className="flex flex-col gap-2" aria-label="Credentials" onSubmit={submitCredentials}>
          {interaction.fields.map(field => (
            <label key={field.name} className="flex flex-col gap-1 text-[12px]">
              {field.label}
              <Input
                size="sm"
                type={field.secret ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                maxLength={16_384}
                placeholder={field.placeholder}
                value={values[field.name] ?? ''}
                disabled={disabled}
                onChange={event => setValue(field.name, event.target.value)}
              />
            </label>
          ))}
          <Button type="submit" variant="outline" size="xs" className="w-fit" disabled={disabled}>
            Connect
          </Button>
        </form>
      )}

      {showCallbackForm && (
        <form className="flex flex-col gap-1.5" aria-label="Paste sign-in callback" onSubmit={submitCallback}>
          <label htmlFor={`${idPrefix}-callback`} className="text-muted-foreground text-[11px]">
            If the final localhost page does not load, paste its full address here.
          </label>
          <div className="flex items-center gap-1.5">
            <Input
              id={`${idPrefix}-callback`}
              size="sm"
              className="font-mono"
              type="url"
              autoComplete="off"
              spellCheck={false}
              maxLength={16_384}
              value={values['callback'] ?? ''}
              disabled={disabled}
              onChange={event => setValue('callback', event.target.value)}
            />
            <Button
              type="submit"
              variant="outline"
              size="xs"
              disabled={disabled || (values['callback']?.trim() ?? '') === ''}
            >
              Continue
            </Button>
          </div>
        </form>
      )}

      {(action.error ?? loadError) !== null && (
        <div className="flex items-center justify-between gap-3">
          <p role="alert" className="text-destructive text-[11px] break-words">
            {action.error ?? loadError}
          </p>
          {loadError !== null && (
            <Button type="button" variant="outline" size="xs" onClick={store.refresh}>
              Retry
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
