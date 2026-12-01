import { type RefObject, useCallback, useEffect, useEffectEvent, useRef } from 'react'

import type { AgentRequest } from '@/shared/schemas/execution.js'

import type { ResponseDeliveryState } from '../request-controls.js'
import {
  digitShortcutIndex,
  forgetQuestionDraft,
  type QuestionDraft,
  rememberQuestionDraft,
} from '../request-drawer-state.js'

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

/** Keeps the module draft memory in step with the form: remembered while open, forgotten once accepted. */
export function useQuestionDraftMemory(
  request: AgentRequest,
  draft: QuestionDraft,
  delivery: ResponseDeliveryState | null,
): void {
  useEffect(() => {
    if (delivery === 'accepted') forgetQuestionDraft(request)
    else rememberQuestionDraft(request, draft)
  }, [request, draft, delivery])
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
