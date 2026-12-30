# Tests

Two suites, plus tools for driving the real app.

## `npm test` — frontend regression suite

```
npm test          # regression + color-pick + compare + stability, in parallel
```

Serves the real `src/` over loopback with a mock Tauri bridge injected ahead of
`api.js`, then drives it in headless Edge over CDP. It exercises the shipped
`app.js` rather than an extracted copy, because the bugs it covers live in the
interaction between `app.js` and the DOM.

Every case names a real defect that it failed on before the fix:

| area | what regressed |
|---|---|
| export guards | an over-budget canvas exported `data:,` — a 0-byte `.png` written to disk and reported as "Saved" |
| import guards | an over-budget import threw inside `img.onload`, so the promise never settled and Open Images hung |
| undo history | rotation/brightness sat outside the undo stack, so Ctrl+Z after a rotate silently deleted a drawing |
| split view | leaving split with the right pane focused, then re-entering, bound both panes to one version |
| zoom and view | every window resize called `fitToArea`, discarding a deliberate zoom |
| keyboard | Ctrl+Shift+Z did nothing (only Ctrl+Y redid) |
| drawing on an empty pane | not a regression: a drag starts a canvas, and its autosave keeps to its own file |
| cancellation, save/reopen | round-trip fidelity, and that a cancelled dialog writes nothing |

`color-pick.test.mjs` covers the Color tool (pixel/area picks, the RGB panel) with
real CDP mouse input. Set `PICK_SHOT=<path prefix>` to also write screenshots.

`compare.test.mjs` covers the Compare colors tool: picking A and B, and which pair
is there again after closing the panel, changing tabs, splitting or clearing. Set
`COMPARE_SHOT=<path prefix>` to also write screenshots.

`stability.test.mjs` covers editing bugs that lost work or put it in the wrong place:
undo history, interrupted strokes, crop and text on rotated images, saving, autosave.

`motion.test.mjs` covers the effects under ⚙ → Animations: when each one shows, where, and
when the app uses words instead. Set `MOTION_SHOTS=<folder>` to also write screenshots.

`tool-variations.test.mjs` covers right-clicking a tool: the menu, what is kept, and what
each variation draws. Set `VARIATION_SHOTS=<folder>` to also write screenshots.

`new-tab.test.mjs` covers the + in the tab bar: the empty tab, and that nothing in the
other tabs changes. Set `NEW_TAB_SHOTS=<folder>` to also write screenshots.

`copied.test.mjs` covers the sign that an image is already in the clipboard: when it goes on,
and that an edit, another crop, another part in view or another program's copy takes it off. Set
`COPIED_SHOTS=<folder>` to also write screenshots.

The bridge is served as a same-origin file (`/__mock.js`), not inlined: the page
ships a CSP with `script-src 'self'` that silently drops inline scripts.

`edges.test.mjs` covers what happens at the edges of an action: a turned picture and what
of it can be seen, the crop frame, text that is still being typed when something else is
clicked, a drag that is interrupted, and closing the window.

## `npm run test:rust` — clipboard, window geometry + data-URL guards

```
npm run test:rust     # cargo test --manifest-path src-tauri/Cargo.toml --lib
```

Pure-function tests for window save/restore, using this machine's real monitor
layout as the fixture — a 100% display at **negative** desktop x beside two 125%
displays, which is exactly the case that breaks naive handling:

- position must round-trip across a DPI boundary
- size must follow the *target* monitor's scale
- negative coordinates must never be clamped to zero (a `max(0, …)` off-screen
  guard makes a left-of-primary monitor unusable)
- a window saved on a since-disconnected monitor must be pulled back into view
- legacy all-logical records must migrate, not teleport

Plus the Rust-side data-URL guards, so an empty or non-image payload can never
reach `fs::write` as a 0-byte file.

The clipboard tests run on a window station of their own, which has its own
clipboard, so what you have copied is not touched. One of them copies 30 times
beside a reader that opens the clipboard at every change, as clipboard managers do.

## Driving the real app

`e2e-live.mjs` runs the whole capture-to-export workflow against a **running**
app with real screenshots and the real Rust commands — nothing mocked, including
the Windows clipboard round-trip.

```
td run screenshot-annotator-tauri --json          # note the cdpPort it prints
node tests/e2e-live.mjs <cdpPort> "<screenshotDir>" "<outDir>"
```

Helpers:

- `cdp-eval.mjs <port> "<js>"` — evaluate one expression in the live app
- `window-rect.ps1 -ProcessId <pid>` — a window's **true** physical rect. It opts
  into per-monitor-v2 DPI awareness first; without that Windows feeds a
  DPI-unaware process virtualized coordinates and even reports 96 DPI for a 125%
  display, which silently invalidates any placement measurement.
- `move-window.ps1 -ProcessId <pid> -X <x> -Y <y>` — place a window exactly, via
  `SetWindowPos`. The pointer is never moved or synthesized.
