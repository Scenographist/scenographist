# Browsers and devices: what is known

For the owner to approve before anything is published (#1347). This is evidence, not a promise.

| Browser | The build targets | Tested how | Not tested |
| --- | --- | --- | --- |
| Chrome, Edge | 107 and later | The full browser suite in Chromium on every pull request, with phone and tablet sizes emulated | Edge itself, an old version, a real phone |
| Firefox | 104 and later | Four journeys (first success, brief recovery, review reopening and expiry), nightly, advisory | Everything else, Firefox on Android |
| Safari | 16.4 and later | The same four journeys in WebKit on Linux, nightly, advisory | Safari itself, iPhone and iPad |

- **The versions** are the default target of Vite 7, except Safari: Vite says 16, but the app uses a text pattern (lookbehind) that Safari has only from 16.4. The build does not add missing browser features, and none of those exact versions was run.
- **Firefox 104 to 113** opens the app, but has no module workers. Sightlines, compressed textures and lighter model copies need them, so expect those to fail before Firefox 114.
- **Physical devices:** none is recorded (#147). The steps are in [the operator packet](devices/operator-packet.md).
- **3D needs WebGL.** Studio explains its absence and offers the plan instead.
- **A connection is needed.** The app is not an offline app. Some work is kept in the browser until it is saved: [cookie and storage inventory](cookie-and-storage-inventory.md).

## What an unsupported browser sees

`client/public/browser-check.js` runs apart from the app and shows a sentence at the top of the page when a feature the app needs is missing.
Without JavaScript the page says that it is needed. `tests/e2e/unsupported-browser.spec.ts` removes features from a
current browser to check this; a really old browser was not run.

## Still open in #1347

Resumable uploads, no double charge on a repeated top-up, a job's true state on return, and a slow-network run in CI.
