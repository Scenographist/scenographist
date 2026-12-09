# Studio accessibility verification

Issue #137 builds on the merged #188 implementation. Physical-device acceptance
is tracked separately in #147. This change uses the existing shell, tokens,
scene operations and saved-take review pipeline; it adds no scene schema or D1
migration.

The workspace overflow fix in #222 is reused as the foundation. This follow-up
adds usable mobile drawing space and the remaining selection/focus coverage.
The dependency-only integration base contains both current main `cd95474` and
the exact #222 commit `66549f9`; it adds no separate implementation. After #222
is integrated by the owner, retarget/rebase the follow-up to main and rerun CI.

The remaining defects were reproducible on main `b47d9d6`:

- Picking a child on the Plan canvas left its outliner ancestor collapsed.
- Restarting a lost WebGL context removed the focused recovery button without
  giving focus a stable destination. Closing the controlled Takes sheet also
  lost focus because it has no Radix Trigger.
- Mobile Studio mounted Takes only inside the Viewport panel. Opening it from
  the Inspector or Outliner could therefore show no dialog.
- At 390 × 844, the header, default dock and mode panels squeezed the Blockout
  canvas to zero height and clipped the Structure locked switch. The existing
  `target-size` assertion failed; its assertions remain intact.
- Full WCAG-tagged axe checks found the Plan/perspective splitter's
  `aria-controls` referenced an ID absent from the DOM.

Selection now expands its ancestors without taking focus. Selection hidden by
an intentional filter has an explicit recovery action; clearing it returns
focus to the filter. Row buttons announce their pressed state while retaining
their existing accessible names. Recovery focuses the stable viewport, and
controlled Takes, Share and Export dialogs restore their opener. Mode changes
focus the persistent mode button, including when a shortcut removes the
previously focused tool. On mobile, the viewport pane scrolls with sufficient
drawing space, its panel selectors announce the active panel, and Takes remains
mounted independently of the selected panel. Explicit per-instance panel IDs
give the splitter a valid reference.
Named viewport/dimension groups, nonempty trees and a mobile review drawer
description also remove deterministic ARIA warnings. Tests retain axe's manual
review items for canvas contrast and modal focus guards; keyboard Tab/Shift+Tab
checks exercise the dialog trap. These are not a blanket accessibility claim.

## Reproduction

Use Node 22 and the lockfile, then run:

```sh
npm ci
npm run check
npm test
SCENOGRAPHIST_E2E_PORT=50400 npm run test:e2e -- \
  tests/e2e/studio-a11y.spec.ts \
  tests/e2e/keyboard-brief-to-review.spec.ts --trace on
```

The browser server creates disposable local D1/R2 state, strips the AI binding,
and uses synthetic accounts and scenes. Creating an empty scene and placing a
volume does not invoke a generation provider. No upload, provider, pricing or
permission gate is bypassed. A trace records the task; raw recordings and axe
attachments contain only this synthetic local session and must stay local.

| Automated check | Evidence asserted |
| --- | --- |
| Real Plan picking → outliner → keyboard selection | Collapsed child becomes visible, button/tree selection agrees with the inspector, and both rendered dimension overlays change from 2 m to 1 m. |
| Takes, Share and Export dismissal; mode changes | Escape restores the opener; the mode button keeps focus after a click or a shortcut from an unmounted tool. |
| Forced context loss and restart | A `role=alert` explains safe editing; keyboard edits/hide persist to the API; restart restores rendering without accumulating canvases and retains focus. |
| Browser-driven context restoration | The notice clears and rendering resumes. |
| 390 px forced loss with emulated touch | Actual canvas tap mirrors into the outliner. The explanation is fully readable after scrolling; recovery is hit-tested and tapped. A second loss stays active while hide/coordinate edits persist. WCAG-tagged axe covers loss, outliner and inspector states. Browser/renderer are attached, not inferred from flags. |
| Brief → empty scene → volume → rename → take → share → anonymous pinned comment → approval | Desktop keyboard with normal/reduced motion, 390 px keyboard and 390 px emulated touch. Keyboard variants retain the zero-pointer-event assertion on both owner and reviewer pages. The phone review uses its existing Comments drawer. |
| Reduced motion | Computed sheet animation duration is below 1 ms; the normal desktop variant still exercises its ordinary animation. Existing CSS disables transitions and smooth scrolling; camera pose changes are immediate. |
| Mobile accessibility | WCAG 2 A/AA, 2.1 AA and 2.2 AA axe checks on relevant flow states; the existing explicit target-size check covers all four Studio modes. |

## Acceptance boundaries

Chromium emulated touch is not a physical phone, pen, software keyboard or screen
reader test. The renderer attachment identifies software rendering when used;
it does not establish mobile GPU performance. Native keyboard/inset behavior,
VoiceOver/TalkBack, real touch/reach and hardware context recovery remain #147.
Automated axe results do not substitute for those checks. Owner acceptance and
merging remain separate from these regression results.

Original-provider GLB provenance remains independently tracked in #5. This
verification does not replace the existing decoder fixtures or reinterpret a
distributor hash as proof of an unchanged provider export.
