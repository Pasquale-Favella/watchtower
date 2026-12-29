# Notices as toasts, states in place

Status: accepted
Related: ADR 0036 (Effect atoms behind feature store hooks), ADR 0048 (automatic update checks).

## Context

Transient messages were spread across the renderer: a coloured pill and a restart countdown in the sidebar footer, an
"Added" line under the Projects header, red lines under Settings sections and inside popovers (which disappeared with
the popover), success lines under buttons. The app already had a Sonner toaster with `showErrorToast` and
`useErrorToast`, but only some features used it.

## Decision

1. **A notice is a toast.** The result of something the user did (an action that failed, a confirmation such as
   "Export finished" or "Brought back") and the progress of background work the user started (Harness updates) are
   raised as toasts. They are not rendered inline.
2. **A state stays in place.** What a view shows right now stays in the view: load and refresh failures
   (`ErrorPanel`, `RefreshFailedNotice`, `RemoteNotice`), field validation, forms inside an open dialog, errors tied
   to a draft with their own recovery (composer Retry, editor Retry/Discard), and persistent states (damaged ledger,
   provider sign-in failed, archived Project, app update status).
3. **Raise a notice where the command finishes.** A notice is raised by the handler or store command that ran the
   action, from its `{ ok, message }` result (`reportCommand`, `reportCommandResult`, `showErrorToast`) or from its
   promise (`reportOperation`); a store hook that owns the command reports it, so every pane calling it reports the same
   way. It is not mirrored from a stored error: a view that mounts later would raise an old failure again.
   `useErrorToast` stays for an error held in component state that its own view clears.
4. **One slot per notice.** Every toast has a stable id, so a repeated failure or a progress→result change updates the
   toast instead of adding another, and a retry closes the previous failure. Sonner removes a closed toast by id after
   its exit animation, so a notice that state raises again right after its toast closed (the Harness update notice,
   which moves on to the next unread result when one is seen) takes a fresh id for the next result. A notice raised by
   a user action keeps its id: the next action comes after the exit animation.
5. **Errors stay until read.** An error toast has no timeout; the user closes it or a retry replaces it. A success
   closes on its own.
6. **Time-critical choices get their own surface.** A notice that acts on its own unless the user intervenes (the
   restart countdown after "Update everything") has a toaster of its own, so newer notices cannot push it out of reach.

## Consequences

- Feature code imports `toast` from Sonner, or the helpers in `platform/lib/error-toast.ts`. The single app toaster is
  mounted by `RendererRoot`.
- A new inline message needs a reason from rule 2. Otherwise it is a toast.
