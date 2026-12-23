# Large-scene recovery after backgrounding and WebGL loss (#157, #137)

**Desktop Chromium only.** This is not phone or tablet evidence, and it proposes no mobile budget.

- **Recorded:** 9 December 2026, on main `8e5c8cb` plus this spec.
- **Browser:** Chromium 158.0.8127.88, headless, rendering on SwiftShader, at 1440 × 1000.
- **Spec:** `tests/e2e/large-scene-recovery.spec.ts`. It runs in the default Chromium suite. Three comparison flows also run when `ROUTE_MEASUREMENTS=1` is set.

## Fixtures

Both scenes are seeded through the ordinary API and stored in local R2. The fixtures already exist.

| Scene | Objects | GLB on the `Target` object |
| --- | --- | --- |
| Heavy | `venueObjects()`: the 208-object measured venue, plus `Target` | `largeGridGlb(300)`: 3,247,792 B, 180,000 triangles |
| Small | 1 box, plus `Target` | `cubeGlb()`: 864 B |

The shared SPZ fixture (#275) is not used.

## What is asserted (small and heavy)

1. **First editable frame, then select.** In Dress, the `Target` outliner row becomes enabled and is selected; the inspector shows x = 3.
2. **Context loss while the GLB is still in flight.** The response is held by request interception. A `WEBGL_lose_context` loss then shows the notice.
   - An inspector edit (x = 4) reaches the API while the view is lost.
3. **Restart before the read finishes**, then the read finishes.
   - The GLB's triangles become visible.
   - The selection is kept (`aria-pressed`), and the inspector still shows 4.
4. **Freeze.** An edit (x = 5) is committed, the page is frozen at once for 3 s with CDP `Page.setWebLifecycleState`, then resumed.
   - The API and the inspector both show 5. No edit is lost or reverted.
5. **Re-entry.** Going to `/projects` and back reopens the saved state (x = 5).
6. No page errors in any step.

**Result: no lost edit and no lost selection in either scene.**

## Paced link: is the GLB transferred twice?

CDP network throttling is not usable for this question. It slows delivery to the page, but the browser's HTTP cache still fills at loopback speed. In one throttled trial, a restart was served the whole file from disk cache after the page had received only 370 kB.

The spec instead routes the page through a loopback proxy that paces what the server sends to about 800 kB/s, and counts every byte. A GLB is allowed **one** network read. Every other read must come from the disk cache.

One run on a cold profile:

| Flow | First editable frame | Wire before editable | Wire after editable | Wire total | GLB network reads |
| --- | --- | --- | --- | --- | --- |
| Small scene, open Dress | 1.60 s | 1,044,829 B | 0 B | 1,044,829 B | 1 |
| Heavy scene, open Dress | 2.23 s | 1,720,964 B | 2,576,496 B | 4,297,460 B | 1 |
| Heavy, context lost about 1.5 s into the GLB read, restarted at once | 2.24 s | 1,742,270 B | 2,555,184 B | 4,297,454 B | 1 |
| Heavy, context lost mid-read, restarted 8 s later (\*) | 2.27 s | 1,663,742 B | 2,633,712 B | 4,297,454 B | 1 |
| Heavy, frozen for 5 s about 1.5 s into the GLB read | 2.31 s | 1,732,029 B | 2,565,424 B | 4,297,453 B | 1 |

\* This flow runs only with `ROUTE_MEASUREMENTS=1`.

A sixth comparison flow stays in Blockout for 1.5 s before Dress. It also totals 4,297,460 B with one network read. It is not shown in the table, because its before/after split was taken after that wait; the split is now taken first.

### Findings

- **No double download.**
  - Blockout opens plan and 3D views, each with its own model cache. Dress opens a third. Restart builds a fresh renderer and cache.
  - Each of these issues another GLB request, and the earlier ones are aborted (`net::ERR_ABORTED`).
  - In every flow, the server sent the GLB once. Later reads came from the cache entry that the first read filled, even when that read was aborted in the page.
- **Freeze mid-download.** The download carried on in the browser while the page was frozen. The triangles were visible 28 ms after resume.
- **Large file versus small scene.** The heavy scene's first editable frame came about 0.6 s later than the small scene's. About 0.7 MB more was already on the wire by then (1.72 MB against 1.04 MB), because the GLB read starts before the outliner is enabled. This is one desktop sample, not a budget.
- **Second decode after a restart.** A restart parses the GLB again, even though no bytes are downloaded again. The old renderer's cache is disposed. #238 measured 0.7–1.1 s of decode on the 17.7 MB fixture.
  - Keeping parsed geometry across a context restore would be a design change for the owner. It is not a defect.

## What this harness cannot observe

| Lifecycle event | What browser automation gives instead |
| --- | --- |
| OS backgrounding (Home button, app switch) | CDP freeze stops page tasks; it does not hide the page. |
| `visibilitychange` to hidden | Not fired: headless Chromium keeps the page visible. The Studio does not listen for it today. |
| A GPU or driver losing the context on its own (phone memory pressure, iOS backgrounding) | `WEBGL_lose_context.loseContext()` only. It fires the same `webglcontextlost` event, but the driver's timing and the browser's own restore policy are not modelled. |
| Tab discard or iOS page eviction, then reload on return | Not modelled. The closest case is re-entry by navigation, which reopens from the server. |
| Real radio behaviour (wake-up delay, loss, a changing link) | Only the steady paced link above. |
| GPU memory, whole-process memory, sustained frame rate on a phone | Not available. #214 records the JS heap only. |

## Smallest real-device run still needed (#147/#157)

The run needs **one named Android phone with Chrome and one named iPhone with Safari.** Record the OS and browser versions and connect remote DevTools: `chrome://inspect` for Android, Safari Web Inspector for iPhone. Run against a build the device can reach (a LAN preview, or a deployed preview the owner approves).

1. Seed the heavy fixture above.
2. Open it in Dress and select `Target`.
3. Edit x, then switch to the home screen for 60 s while the GLB is still downloading. Return.
4. Repeat with a 10-minute absence.

Record:
- whether the "3D view stopped" notice appeared, or the page reloaded;
- whether the edit and the selection are still there;
- the number of GLB requests and their bytes in the Network panel;
- the time from return to visible triangles.

Leave the result as a dated row in #157. No budget follows from a single run.
