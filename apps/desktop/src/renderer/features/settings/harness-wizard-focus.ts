/**
 * The swap unmounts the focused control, which would drop focus behind the dialog. Focus goes to `targetId`, else the
 * first control of the panel, else the footer. Focus still on a live control in the dialog is left alone.
 */
export function focusAfterWizardSwap(panel: HTMLElement, targetId: string | null): void {
  const popup = panel.closest<HTMLElement>('[role="dialog"]')
  const target = targetId === null ? null : document.getElementById(targetId)
  if (target !== null) {
    target.focus()
    return
  }
  const active = document.activeElement
  if (popup === null || (active !== null && active !== document.body && active !== popup && popup.contains(active)))
    return
  const enabled = ':not([disabled]):not([aria-disabled="true"])'
  const next =
    panel.querySelector<HTMLElement>(
      `input${enabled}, textarea${enabled}, button${enabled}, [role="radio"]${enabled}`,
    ) ?? popup.querySelector<HTMLElement>(`[data-slot="wizard-footer"] button${enabled}`)
  next?.focus()
}
