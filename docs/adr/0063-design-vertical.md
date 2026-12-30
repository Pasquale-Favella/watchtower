# Designs are HTML screens on our own canvas

Status: accepted
Related: ADR 0060 (standalone server process), ADR 0062 (Director).

## Context

Users want to design screens for a Project next to the agents that build them. An agent already writes HTML, and HTML is
what it later turns into code. But a screen's HTML comes from an agent or an imported file, so nobody has reviewed it,
and a design can hold hundreds of screens that must all stay visible at once.

## Decision

1. **Design is a third vertical**, beside Workspace and Analytics. A design belongs to a Project, not to a checkout, so
   every worktree shows the same one.
2. **Designs live in the Workspace store**, on this computer. Every write to a screen adds a version. A write names the
   version it started from and is refused when a newer one exists, whoever wrote it.
3. **Only the user approves a screen.** An agent can send one to review. Approval belongs to one version, and only an
   approved, unchanged screen can become implemented.
4. **The server serves each version at a secret local address**, in a sandboxed iframe with an origin of its own. A
   content security policy allows inline styles and embedded images and fonts, and nothing else: no script, no network.
5. **The canvas is our own React, HTML and CSS.** One element holds the page and moves with a CSS transform that input
   handlers write directly. React renders only when the set of nearby screens changes. Libraries that draw shapes would
   have us rebuild text and CSS layout, and node editors do not edit inside a node.
6. **Distant screens are images.** Each iframe costs a document, and about a hundred of them make panning uneven. The
   shell draws each newest version once, in a hidden window without script, and the store keeps the small image. The
   canvas opens a screen's page only when it shows at 240 pixels or more, or has no image yet, for at most 40 at a time.

## Consequences

- A screen that relies on script or on remote images and fonts looks different here than in a browser.
- Images are drawn one at a time, about nine a second, the first time a large design opens. Until then its distant
  screens are blank, except the 40 nearest to the middle.
- A server without a desktop shell has no images, so there the canvas shows only those 40 screens.
- Gestures, handles and guides are ours to write and maintain.
