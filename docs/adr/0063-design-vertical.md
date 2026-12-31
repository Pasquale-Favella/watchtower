# Designs are HTML screens on our own canvas

Status: accepted
Extends: [ADR 0060](0060-standalone-server-process.md) (the Server's endpoint and the renderer's content policy).

## Context

Users want to design screens for a Project next to the agents that build them. An agent already writes HTML, and HTML is
what it later turns into code. But a screen's HTML comes from an agent or an imported file, so nobody has reviewed it,
and a design can hold hundreds of screens that must all stay visible at once.

## Decision

1. **Design is a third vertical**, beside Workspace and Analytics. A design belongs to a Project, not to a checkout, so
   every worktree shows the same one.
2. **Designs live in the Workspace store**, on this computer. Every write to a screen adds a version. A write, a restore
   and a status change name the version their author saw and are refused when a newer one exists. A status change also
   names the size.
3. **Only the user approves a screen**, and approval belongs to one version. An agent may send a screen to review and
   may mark it implemented only while its approved version is the newest. An agent that resizes an approved screen sends
   it back to review.
4. **The server serves each version at a secret local address**, over plain HTTP on the endpoint of ADR 0060. An iframe
   cannot send that endpoint's token, so the address itself is the secret. The renderer's policy admits it for frames
   and images only. The page gets a sandbox, an origin of its own, inline styles, embedded images and fonts and
   the files of decision 13, and nothing else: no script, no network.
5. **The canvas is our own React, HTML and CSS.** One element holds the page and moves with a CSS transform that input
   handlers write directly, so React does not render while the camera moves over the same screens. Libraries that draw
   shapes would have us rebuild text and CSS layout, and node editors do not edit inside a node.
6. **Distant screens are images.** Each iframe costs a document, and about a hundred of them make panning uneven. The
   shell draws each newest version once, those in view first, in hidden windows that have no script and the size of the
   image, and the store keeps the result. It takes the frames a window paints, because Chromium's screenshot command
   ends the whole app when the page's process dies meanwhile. The canvas opens a screen's page only when it shows at
   240 pixels or more, or has no image yet, for at most 40 at a time. An older version being looked at always opens its
   page, and a design's cover in the list of designs opens the pages of its screens that have no image yet.
7. **An edited screen has the app's origin, and no script.** The user edits elements where they are, so the app must read
   and change them, which a frame of another origin forbids. The frame that shows an edited screen gets
   `allow-same-origin` and never `allow-scripts`: together they would let a screen into the app. A content policy in the
   page keeps it off the network, and the frame takes no pointer events except while the user types in it.
8. **Every edit is one of a closed list, and carries its inverse.** The saved copy and the one on the canvas change only
   through them, so undo, saving and applying an edit again over a newer version share one path. Elements are named by
   an attribute in the page, derived from their place when an agent left it out. A frame is marked in the page too, so
   it stays one in every copy.
9. **Edits save on their own, and a stretch of them is one version.** A save made on an outdated version is not refused
   to the user: the edits are applied again to the newer one, and those whose element is gone are dropped. A user's
   write replaces the version of the same stretch, unless it was approved. A closing window cannot wait for the server,
   so it leaves unsaved edits in `localStorage` for the next time the design opens.
10. **Gestures preview outside React.** A tool turns pointer events into previews on the page and hands over one edit
    when it ends. Tools are listed in a registry, which gives each its button, key and pointer.
11. **A Project's designs share a library, and a screen carries its own copy of what it uses.** Tokens are CSS variables
    and components are HTML with scoped CSS, both in style elements inside the screen, marked with their revision. So a
    screen shows the same on its own, in an old version and in an agent's hands, and changing the library cannot change
    a screen nobody looked at. The user updates screens after seeing the difference.
12. **A component is taken from a layer as the page shows it.** Its rules are read from the page's own styles, including
    states and media queries, because agents write pages with classes and not components. What the user changed in an
    instance is found by comparing it with its revision, and stays when it is updated.
13. **Added images and fonts are files on disk, named by the hash of their content.** The database would otherwise hold
    them again with every version. Screens name them by a relative address below the secret one, which is the only place
    their policy lets them load from. The server reads the family, weight and style out of a font.

## Consequences

- Files are never removed, because an older version may still show them. The revisions of a deleted component stay too,
  because other components may hold it.
- A screen that relies on script or on remote images and fonts looks different here than in a browser.
- The first time a large design opens, distant screens stay blank until their image is drawn, except the 40 nearest to
  the middle.
- A small image is taken once a screen has been still for 50 milliseconds, or after a second if it never is, so content
  that enters after a pause can be missing. An image that shows nothing is drawn again twice before it is kept.
- A server without a desktop shell has no images, so there the canvas shows only those 40 screens.
- Gestures, handles and guides are ours to write and maintain.
- The styles that a hand edit writes are inline, whatever the page did before.
- Only the last four screens that were edited keep their page open.
