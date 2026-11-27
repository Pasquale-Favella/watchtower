/**
 * Where focus goes after the wizard swapped a step or a flow. The swap unmounts the control that had focus (Enter in
 * a field, Configure manually, Continue to sign-in), which would drop focus to the page behind the dialog. Focus goes
 * to the control the swap was meant to reveal (`targetId`), else to the first control of the new panel, else to the
 * footer. Focus that is still inside the dialog on a live control (the Next button, say) is left alone.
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
