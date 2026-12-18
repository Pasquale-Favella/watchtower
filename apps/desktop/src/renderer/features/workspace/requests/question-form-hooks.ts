import { RegistryContext } from '@effect/atom-react'
import type { AgentRequest } from '@watchtower/shared/schemas/execution'
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react'

import { questionDraftAtom, questionDraftKey, rememberQuestionDraft } from './question-draft-atoms.js'
import type { ResponseDeliveryState } from './request-controls.js'
import { digitShortcutIndex, type QuestionDraft } from './request-drawer-state.js'

function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && Boolean(target.closest('input, textarea, select, [contenteditable="true"]'))
}

/** One pending auto-advance at a time; scheduling replaces it and unmounting cancels it. */
export function useQuestionAutoAdvance(): {
  readonly schedule: (advance: () => void, delayMs: number) => void
  readonly cancel: () => void
} {
  const timer = useRef<number | null>(null)
  const cancel = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
  }, [])
  useEffect(() => cancel, [cancel])
  const schedule = useCallback(
    (advance: () => void, delayMs: number) => {
      cancel()
      timer.current = window.setTimeout(() => {
        timer.current = null
        advance()
      }, delayMs)
    },
    [cancel],
  )
  return { schedule, cancel }
}

/** The form's draft, starting from the one remembered for this request (an empty draft when none is). */
export function useQuestionDraft(request: AgentRequest): [QuestionDraft, Dispatch<SetStateAction<QuestionDraft>>] {
  const registry = useContext(RegistryContext)
  return useState(() => registry.get(questionDraftAtom(questionDraftKey(request))))
}

/** Keeps the remembered draft in step with the form: remembered while open, forgotten once accepted. */
export function useQuestionDraftMemory(
  request: AgentRequest,
  draft: QuestionDraft,
  delivery: ResponseDeliveryState | null,
): void {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    rememberQuestionDraft(registry, request, delivery === 'accepted' ? null : draft)
  }, [registry, request, draft, delivery])
}

/**
 * Inside the form the questionnaire owns digit shortcuts. This fallback keeps them working while focus is
 * elsewhere in the window (not in a text field), for the first question panel only.
 */
export function useQuestionDigitShortcuts(
  formRef: RefObject<HTMLFormElement | null>,
  options: readonly { readonly id: string }[] | undefined,
  disabled: boolean,
  onChoose: (optionId: string) => void,
): void {
  const choose = useEffectEvent(onChoose)
  useEffect(() => {
    if (disabled || !options?.length) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isEditableTarget(event.target)) return
      if (document.activeElement?.closest('[data-question-panel]')) return
      if (document.querySelector('[data-question-panel]') !== formRef.current) return
      const optionIndex = digitShortcutIndex(event, options.length)
      const option = optionIndex === null ? undefined : options[optionIndex]
      if (!option) return
      event.preventDefault()
      choose(option.id)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [disabled, options, formRef])
}
