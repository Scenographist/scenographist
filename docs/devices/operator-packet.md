# Device-operator packet (#147, #157; spoken checks for #154, #156)

This packet is a single, repeatable procedure for recording the Scenographist fixture on named hardware. It extends the [#176 checklist](../device-acceptance.md) and the [#157 route measurements](../measurements/route-measurements.md). It uses the same fixture bytes and the same wire-count method, so a phone row compares directly with the desktop rows.

**Status, 11 December 2026: no physical device has been recorded.** The owner has an Android phone, an iPhone or iPad, and a desktop with a GPU available for a run. To start a device run, go to [section 15, the run sheet](#15-run-sheet-one-path-per-os). The session that wrote this packet had no phone, tablet, GPU, display, attached computer or screen reader. Every number on this page comes from desktop Chromium on a software renderer (SwiftShader), some of it with device emulation. That is **not** device evidence for #147 or #157.

**Correction, 10 December 2026:** the emulated phone and tablet rows of 9 December (`docs/measurements/device-packet-2026-12-09/` Pixel 7, iPhone 15 and iPad Pro 11 sizes) were measured at a desktop-width frame (about 980 CSS px), because the collector page had no viewport meta. They are superseded by [`device-packet-2026-12-10/`](../measurements/device-packet-2026-12-10/), taken after the fix at each profile's own width. The desktop-1440 rows are unaffected.

Contents:
1. [What you need](#1-what-you-need)
2. [Fixture identity](#2-fixture-identity)
3. [Set up the fixture and the wire counter](#3-set-up)
4. [Origins and secure context per device](#4-origins-and-secure-context)
5. [Open the collector](#5-open-the-collector)
6. [Measurements: cold and warm repeats](#6-measurements)
7. [Backgrounding](#7-backgrounding)
8. [The brief-to-review path](#8-brief-to-review)
9. [Spoken assistive technology](#9-spoken-assistive-technology)
10. [Limitations per browser](#10-limitations-per-browser)
11. [Record and validate](#11-record-and-validate)
12. [Expected outcomes](#12-expected-outcomes)
13. [Desktop validation of this packet](#13-desktop-validation-of-this-packet)
14. [Cache revalidation: local vs deployed](#14-cache-revalidation-local-vs-deployed)
15. [Run sheet: one path per OS, and resuming a partial run](#15-run-sheet-one-path-per-os)
16. [Draw, Voice, brief and Studio size checks](#16-draw-voice-brief-and-studio-size-checks)

## 1. What you need

| Item | Why |
| --- | --- |
| One named Android phone with Chrome, one iPhone with Safari, one tablet with a pen | The #147 device slots |
| A computer with Node 22 and a checkout of the commit under test | It runs the disposable local server, the fixture and the wire counter |
| A Mac with Safari's Develop menu enabled, and a cable | Web Inspector for the iPhone and iPad (Settings › Apps › Safari › Advanced › Web Inspector on) |
| `adb` and USB debugging on the Android phone | `adb reverse` and `chrome://inspect` |
| The phone and the computer on the same Wi-Fi | iPhone and iPad reach the computer by LAN address |
| The owner's approval to record spoken output | Section 9 |
| For the complete #147 brief-to-review run on iPhone or iPad: `mkcert` on the computer, to serve the fixture over local HTTPS (no deployment needed) | Section 4 |

Before you start, put each device in Do Not Disturb, sign it out of anything that could pop up personal notifications, and use only the fixture account. Take no screenshots or screen recordings of anything outside the fixture.

## 2. Fixture identity

The fixture is generated from `tests/e2e/measurement-fixtures.ts`, the same code as every #157 record since 9 December. `tests/e2e/device-fixture.ts` refuses to report a run whose bytes differ.

| Fixture | Identity |
| --- | --- |
| Venue: a 40 × 30 m hall with 208 objects (walls, stage, 3 lighting bars of 8 fixtures, 160 seats, 12 stands, 4 towers) | SHA-256 of the object JSON `8d4c283cd80aff4d259641850a42ec8a823804b54f7769abaf4354f96c15c2a9` |
| Large asset: a 980,000-triangle height-field GLB, 17,657,396 bytes | SHA-256 `49d6ae4874c5b90ac305105a1ccbd25bc421573177398f34a91834df2709868b` |
| Field states: three boxes `Screen`, `Plinth`, `Assembly` | Generation-job rows written into the **local** D1 file: running 42%, failed, succeeded with a candidate. No provider is called and nothing is charged |
| Files project | Holds the Files filter strip (#154) |
| Journey scene (`journey` route) | A three-stop Experience route (Entry, Immersive room / Exit, Entry again) with an AV setup, from the same shared fixtures as `experience-journey.spec.ts`. Written through the local API only; nothing is generated or charged |

Seeding twice on the same server is fine: each run makes a new account and new scenes with the same pinned bytes (checked 11 December: two runs in a row, `matchesPinned: true` both times). No step calls a generation provider; the heavy scene is the pinned GLB written into local storage. The seeding script writes `test-results/device-fixture/manifest.json` (gitignored). It records the commit, the computed digests, the route of each scene, and the synthetic `@example.test` account. **The account and its password stay on the operator's computer.** Never copy them into the evidence record: the validator rejects email addresses.

## 3. Set up

Run each command from the repository root, on the computer.

```bash
git checkout <commit under test>
```

```bash
npm ci
```

```bash
npm run build
```

Terminal 1, the disposable local server. It has no AI binding, no secrets and no production data:

```bash
node scripts/e2e-server.mjs
```

Terminal 2, the fixture. It prints the routes and the digests; `matchesPinned` must be `true`:

```bash
node --import tsx tests/e2e/device-fixture.ts
```

Terminal 3, the wire counter. It forwards port 4190 to the server and counts every byte the server sends, WebSocket included. It logs counts only: no URLs, headers or bodies.

```bash
node scripts/device/lan-proxy.mjs
```

Read and reset the counter from the computer (its control port binds loopback only):

```bash
curl -s -X POST 127.0.0.1:4191/reset
```

```bash
curl -s 127.0.0.1:4191/wire
```

Android only: forward the port over USB, so the phone opens `http://127.0.0.1:4190`, which is a secure context:

```bash
adb reverse tcp:4190 tcp:4190
```

## 4. Origins and secure context

| Device | Origin | Secure context | What it supports |
| --- | --- | --- | --- |
| Android, Chrome | `http://127.0.0.1:4190` through `adb reverse` | Yes (`localhost`) | Every measurement and the full brief-to-review path |
| iPhone / iPad, Safari | `https://<LAN address>:4443` through the HTTPS wire counter, with the local CA trusted (below) | Yes | **Everything: use this one** |
| iPhone / iPad, Safari, without the local CA | `http://<LAN address printed by the wire counter>:4190` | **No** | Measurements, backgrounding and spoken checks. **Not** the full brief-to-review path |
| Any device | An owner-approved HTTPS preview origin | Yes | The full path. Wire bytes then come from the remote inspector, not the counter, and the large GLB has to be staged by the owner |
| Desktop browser on the computer | `http://127.0.0.1:4190` | Yes | Everything |

Why the LAN address is not enough on iOS: the client creates IDs with `crypto.randomUUID()` (Blockout adds, Files uploads, worlds, palette and part edits). Browsers expose it only in a secure context, so those edits fail over plain `http://<LAN address>`. Camera and microphone prompts also need a secure context. **Over plain `http://<LAN address>`, record steps that need edits on an iPhone or iPad as `blocked`.** Use local HTTPS instead. Do not use a public tunnel: it would publish the fixture server.

Two things do behave differently over plain http, and are worth one look there if the CA cannot be trusted:
- **Review comments are expected to post** (S03 row R5): the review page falls back to `crypto.getRandomValues` for its submission key (#319). Record that as R5 in section 8.
- **Field sheets do not open over plain http on main.** Since #329 merged (main `34c64ba`, 10 December 23:26 UTC), opening a Field sheet calls `crypto.randomUUID()` for its history entry, which is missing on a plain-http page. Session 09 reproduced it in emulation on 11 December: with `crypto.randomUUID` removed, Field mode failed to come up after a sheet entry. The fix is in #365 (open; it replaces the marker with a time-plus-counter token). **Until #365 is on the build under test, do not run Field over the plain-http iPhone fallback;** record those steps `blocked`, linking #365. Neither result has been seen on a real device or a real http LAN origin. Once #365 is in the build, two more checks belong in the spoken rows, not yet claimed as passed: picking a failed object makes the selection line announce "generation failed", and on the comment sheet Create reads as busy, then Retry, with focus staying inside the sheet.

### Local HTTPS for iPhone and iPad (`local-lan-https`)

The wire counter can serve HTTPS itself, with a certificate from a certificate authority (CA) that exists only on your computer. The iPhone trusts that CA for the length of the run. Nothing is published, and no deployment is needed. Set it up once per computer. Use a Mac, because the iPhone run needs Safari's Web Inspector anyway.

1. Install [mkcert](https://github.com/FiloSottile/mkcert) and create the local CA:

   ```bash
   brew install mkcert
   ```

   ```bash
   mkcert -install
   ```

2. Make a certificate for the computer's Wi-Fi address (the one the plain wire counter prints, for example `192.168.1.20`). Keep both files out of the repository:

   ```bash
   mkdir -p ~/scenographist-device-tls && cd ~/scenographist-device-tls && mkcert <LAN address>
   ```

   mkcert writes `<LAN address>.pem` and `<LAN address>-key.pem`.
3. Put the CA on the iPhone. Find it with `mkcert -CAROOT`, then AirDrop **`rootCA.pem` only** to the phone. **Never copy `rootCA-key.pem` anywhere.** On the phone:
   - Settings › General › VPN & Device Management › the downloaded profile › Install.
   - Settings › General › About › Certificate Trust Settings › turn on full trust for the mkcert root.
4. Start a second wire counter beside the plain one (section 3), on port 4443 with its own control port:

   ```bash
   node scripts/device/lan-proxy.mjs --listen 0.0.0.0:4443 --control 127.0.0.1:4193 --tls-cert ~/scenographist-device-tls/<LAN address>.pem --tls-key ~/scenographist-device-tls/<LAN address>-key.pem
   ```

   It prints `https://<LAN address>:4443`. Read and reset it with `curl -s 127.0.0.1:4193/wire` and `curl -s -X POST 127.0.0.1:4193/reset`, and record its readings with `source: "lan-proxy-tls"`. They count the server's bytes inside TLS; TLS framing adds a few percent on the air.
5. On the iPhone, open `https://<LAN address>:4443/api/health`. Safari must show the page with no certificate warning. If it warns, the CA is not trusted: repeat step 3. Never tap through a warning, because that page is not a secure context.
6. **After the run, remove trust.** Turn the switch off in Certificate Trust Settings and delete the profile in VPN & Device Management. On a computer you do not keep using, also run `mkcert -uninstall` and delete `~/scenographist-device-tls`.

Rehearsed on 10 December 2026 in iPhone 15 emulation in a cloud container, with a throwaway CA of the same shape. On `https://<LAN address>:4443` the page was a secure context, and `crypto.randomUUID` existed inside the app frame. Sign-in and a full collector sample worked, measured at 393×659, with 1,009,327 wire bytes for venue cold. Over `http://<LAN address>:4190` the same page was not secure and `crypto.randomUUID` was missing. That is not an iPhone run: trusting the CA on the phone is the step only a device can show.

**Microphone: expect no prompt on any origin.** The app sends `Permissions-Policy: camera=(), microphone=()` (`worker/index.ts`). Under it, the browser refuses the microphone to the page without asking, even over HTTPS; desktop Chromium reported `allowsFeature('microphone') === false` on both origins. The voice brief's speech recognition therefore cannot get the microphone on any device until that header changes. Its owner decides; this packet does not change it. Record `microphone` as `prompt: "not-shown"` with what Speak in New scene said (`/voice` opens it). A browser that reports the header says "Speech input is turned off on this site."; any other says the microphone was refused. Step 3 is not affected: it takes the photo through the file picker's camera (`capture="environment"`), which that policy does not block.

## 5. Open the collector

`scripts/device/collector.js` is a same-origin snippet. It adds no code to the app and sends nothing anywhere.
- It runs on `/api/health`, which loads no app assets, so a cold load stays cold.
- It signs in with the fixture account through the API.
- It opens the route in a full-screen same-origin frame and measures it there.
- It adds the app's own viewport meta to `/api/health` (which, being JSON, has none). Without it a phone lays the page and the measured frame out at about 980 CSS px, a desktop-width layout. Each row records `frameViewport`, the size the route actually had, and `environment.screen`.
- Results stay on the device until you press **Copy JSON**: in the tab, and in the origin's `localStorage`. After a reload or a discarded tab, paste the collector again and it restores them. `SGDevice.clear()` empties both; run it once before a new device run.

1. Open `<origin>/api/health` on the device.
2. Attach the remote inspector:
   - iPhone / iPad: on the Mac, Safari › Develop › *device* › the `/api/health` tab.
   - Android: `chrome://inspect` on the computer › Inspect.
3. Paste the whole of `scripts/device/collector.js` into its console. A status bar appears at the top of the device screen.
4. Call `SGDevice.run(...)` as in section 6. Fill `email` and `password` from `manifest.json` in the console only.

What it records per sample. **Visible is not usable:** on desktop, first editable means an enabled outliner button for the object, which a tap or key can act on. On a phone, `scene-response+canvas` means only that the scene data arrived and the canvas exists; the outliner is behind a switch, so input is not proven. Section 13 shows the two fell in the same frame on desktop, but on a phone note the first moment a tap actually selected the object in `limitations` if it was later.

| Field | Method |
| --- | --- |
| `firstEditable.ms` | From the frame's navigation start (t = 0 is the measured frame's own `performance.timeOrigin`, after the collector has signed in; `/api/health` and the sign-in are not in the figure) to the first frame after the viewport canvas exists and the object is reachable. There are two definitions. **`outliner-button`**: the editable object is an enabled outliner button. This is the harness definition, and desktop layouts reach it. **`scene-response+canvas`**: the scene API response has ended and a canvas is present. Phone layouts reach only this one, because they mount the outliner only behind the Outliner switch. Both are recorded when both occur; on desktop they fell in the same frame (section 13). |
| `contentVisibleMs` | Large asset only, and required there: a complete large-asset row without it is refused (run it with `largeAsset: true`). The viewport stats report at least 980,000 triangles. The collector presses **Dress**, as the harness does. Polled every 50 ms, so it is an upper bound. |
| `orbit` | `requestAnimationFrame` deltas in ms over 10 s while you drag one finger (or the pen) steadily across the viewport. `performed` is false if fewer than 3 moves arrived. Percentiles are nearest-rank (`floor(p × n)` of the sorted deltas), so below 20 frames p95 is simply the slowest frame; the validator warns about that, and refuses p50 > p95 > max out of order or a p50 under 1 ms (seconds entered as ms). |
| `inputDelay` | Event Timing API: `processingStart − startTime` for events of 16 ms or more, plus first input: only the **wait before the handler ran**. The whole action, to the next paint, is the event `duration`, reported separately as `durationP95Ms` (CSV `input_duration_p95_ms`). Neither is the time until the scene visibly changed. `supported: false` where the browser lacks it. |
| `peakJsHeapBytes` | `performance.memory` every 250 ms. Chromium only; `null` elsewhere, never 0. |
| `resourceTiming*` | Per-category transfer and an inference of served-from: `cache` (no bytes on the wire), `revalidated` (a 304: header bytes, no body), `network` (a body), `unknown` (the browser exposed no size; never assumed cached). Cache hits add no bytes to the total. `resourceTimingAtFirstEditable` stops at first editable, so a GLB still downloading is not in it. **It is not the authoritative wire figure**: it under-counts the large GLB (see the [route-measurements method](../measurements/route-measurements.md)). Use the wire counter or the inspector's network total. |

## 6. Measurements

**Repeat counts** for each route, `venue` and `largeAsset`:
- **3 cold samples**, each after clearing site data;
- then **5 warm samples**, in the same tab after the third cold one.

Warm samples are separate reloads, not a continuation of a cold sample. Hold phones in **portrait** for every sample (tablets in the orientation you choose, the same for all): the validator refuses a route whose samples mix portrait and landscape, because the layouts differ. Rotation checks belong in section 8. Do the routes in this order: venue cold ×3, venue warm ×5, large asset cold ×3, large asset warm ×5.

For each sample:

1. **Cold only: clear site data.** This also signs the fixture account out; the collector signs back in through the API without loading any app asset.
   - Android Chrome: in `chrome://inspect` DevTools, Application › Storage › **Clear site data**.
   - iPhone / iPad Safari: Settings › Apps › Safari › Advanced › Website Data › delete the LAN-address entry. Then close the tab.
   - Desktop: DevTools › Application › Clear site data.
2. Open `<origin>/api/health` and paste the collector (cold samples only; for warm samples it is still there).
3. On the computer, reset the counter: `curl -s -X POST 127.0.0.1:4191/reset`.
4. In the console, start the sample (copy the scene routes from the manifest; they end in `?workspace=advanced`, which opens that visit in Advanced Studio, where these rows were approved, without storing a choice. A new account otherwise opens Studio in Guided, #5):

   ```js
   SGDevice.run({ route: '/studio/<venue id>?workspace=advanced', editable: 'Stage', label: 'venue', load: 'cold', sample: 1, email: '<manifest>', password: '<manifest>' })
   ```

   For the large asset, use `route: '/studio/<large asset id>?workspace=advanced', editable: 'Large grid', label: 'large asset', largeAsset: true`.
5. When the status bar says **ORBIT NOW**, drag one finger steadily left and right across the middle of the viewport for the whole 10 s. Use the pen on the tablet.
6. When it says **Done**, read the counter on the computer (`curl -s 127.0.0.1:4191/wire`). Write `downBytes` into the record's `wire` list with the same route, load and sample.
7. **Memory**, where measurable, for one cold and one warm sample per route. Write it into `memory` with its source:
   - Safari: Web Inspector › Timelines › Memory; record the peak.
   - Chrome: DevTools › Memory, or `adb shell dumpsys meminfo com.android.chrome`; record the Total PSS.
   - Leave `peakBytes` null, not zero, when you could not read it.

After **each** sample, press **Copy JSON** and save the paste as its own file on the computer, e.g. `copies/<device>-01.json`. A copy holds every result so far, so the latest copy is enough, and older copies do no harm: `join` adds each result once (section 15).

If a sample is interrupted (you pressed **Close frame**, the tab reloaded, or it ended `INCOMPLETE` or `FAILED`), run it again with the **same** `load` and `sample` numbers. The failed attempt stays in the results as `ok: false`. It is not counted, and the validator counts each sample number once.

Network: record what you used, e.g. "home Wi-Fi, 5 GHz". To repeat the desktop `constrained-4g` profile on iOS, use Settings › Developer › Network Link Conditioner (it needs the Mac pairing); on Android Chrome, use DevTools network throttling. Name the profile in `network.profile`.

## 7. Backgrounding

Do this once with a 60 s return and once with a 10 min return, on the large-asset route while the GLB is still downloading. Take a cold load: clear site data first, as in section 6.

1. On `/api/health` with the collector loaded:

   ```js
   SGDevice.background({ route: '/studio/<large asset id>?workspace=advanced', editable: 'Large grid', email: '<manifest>', password: '<manifest>' })
   ```

2. In the frame, open the outliner (on a phone, use the Outliner switch), select **Large grid**, and change its x position in the Inspector.
3. While the GLB is still loading (the viewport stats do not yet show 980,212 tris), go to the home screen. Lock the device for the 10 min case.
4. Return after the time. Do not reload anything. Time it on the computer's clock as well: if iOS evicted the tab, the collector cannot measure the hidden time, so write it into `manual.awaySeconds`.
5. Press **Finish background**, then fill the record's `manual` fields:
   - `outcome`, one of these:
     - `live`: the scene is drawn and usable;
     - `notice`: the "The 3D view stopped after a graphics reset." notice with **Restart 3D view**;
     - `reload`: the page or the frame reloaded;
     - `blank`: a blank canvas with no notice. **A blank canvas is a fail.**
   - `editKept` and `selectionKept`: true or false.

The collector logs automatically:
- `visibilitychange`, `freeze`, `resume`, `pagehide` and `pageshow`, in the frame and in the collector page;
- WebGL context loss and restore;
- `online` / `offline`;
- whether the frame reloaded, whether the graphics-reset notice or the Restart control is visible, and every GLB request since the page was hidden.

If iOS evicts the whole tab, the collector is gone as well. Record that as `reload`, with `manual.awaySeconds`.

Each background record is its own measurement window, from `SGDevice.background()` to **Finish background**. It never joins the cold and warm medians. The final validator needs one return of about 60 s (45–299 s hidden) and one of about 10 min (at least 540 s); two 60 s returns do not count as both.

## 8. Brief to review

### Which build each check needs

No check in this packet needs a deployed build. The first and only one that does is the deployed cache-header comparison (section 14), and it waits for a first deployment. Everything else runs on the local server from a checkout.

**One record per build.** `build.commit` is the commit the local server was built from, and `build.ref` says what it is: `main` for released behaviour, or `pull/<n>` for a check that needs an unmerged pull request. Every route in one record (venue, large asset, Field, Files, Journey, review link) comes from that one build. Run main first. For a pending check, check out that pull request's head, rebuild, re-seed the fixture, and start a second record with `build.ref: "pull/<n>"`. The validator warns when `ref` is missing, and the summary then says the record cannot be attributed to a release.

| Check | Released (main, 11 December) | Pending | Build for the record |
| --- | --- | --- | --- |
| Measurements, backgrounding, the six steps (sections 6–8) | Yes | — | `main` |
| Spoken rows of section 9 (25) | Yes; names checked on main `036904c` (with #329) merged into this branch | — | `main` |
| Field: sheet header and landscape panel, F5, F7 | Yes (#329 merged 10 December, main `34c64ba`) | — | `main` |
| Field: Back closes the sheet (F6) | Yes (#329, main `34c64ba`); before it, Back left Studio | — | `main` |
| Studio: Plan outline cancel, turn past 90° | No | #303 | `pull/303` |
| Studio: gizmo cancel, reduced motion | Yes | — | `main` |
| Experience Journey J-1–J-8 (below) | Yes (#331 merged) | — | `main` |
| Review links R1–R6 (below) | Yes | — | `main` |
| Studio outliner state words in the DOM text | The accessible name is right on main; the visible text lacks a space | #345 | `main`; the spoken rows do not depend on it |
| Deployed cache headers (section 14) | Not deployed | — | the deployment's own commit |

Run the six #147 steps from the [#176 checklist](../device-acceptance.md#147-brief-to-review-task-per-device) on the fixture project. Record each step in `briefToReview` as `done`, `blocked` (with a reason), `defect` (with an issue link) or `not-run`. Include the fps from the viewport stats and any input delay the collector measured.
- On iPhone and iPad, run the steps over local HTTPS (section 4). Only over plain `http://<LAN address>` is every step that edits or uses the camera `blocked`, for lack of a secure context.
- Step 3 needs camera permission. Deny it once, then allow it, and record both.

### Field Mode device checks (#156)

These checks were reported by Session 09 on 9 December. The first three came with [#329](https://github.com/Scenographist/scenographist/pull/329), merged on 10 December (main `34c64ba`): record them against main. Record each check as a `briefToReview`-style note in `limitations`, or as its own issue if it fails.

| Check | On the device | Depends on |
| --- | --- | --- |
| Sheet header stays fixed | With an object selected, open More and focus an Inspector input. Rotate to landscape and back. Close stays visible, and the focused field stays in view above the software keyboard | main (#329) |
| Landscape side panel | At the largest system text size, in landscape: the Field side panel is at most half the width and scrolls | main (#329) |
| Back with a sheet open | Select an object, open a Field sheet (More, Measure or Select) and press the Android back button, make the iOS back swipe, or press the browser Back. **Expected (owner decision, history-backed sheets, #329, on main since `34c64ba`):** the sheet closes, the page stays in Studio field mode, the selection is kept, and focus returns to the action that opened the sheet. Then: (a) close a sheet with Close, Escape or a choice; one Back now leaves Studio. (b) With a sheet open, leave field mode (Shift+B or More › Full Studio); the next Back leaves Studio rather than returning to field mode. A build from before `34c64ba` leaves Studio and drops the selection: record that build's result as a known defect, not a pass | main (#329; Chromium emulation case only) |
| Back is the system's, not the sheet's | "Back" in these rows means the **system** Back only: the Android back button or gesture, the iOS edge swipe, or the browser's Back button. The sheet's own **Close** button and Escape are separate rows (F3, F4). Record which one you used in the note, for example "Android gesture Back" | main |
| Focus after closing a Field tool | After closing Select, Measure or More by any means (Close, Escape, a choice, system Back), the next thing the screen reader reads, or the keyboard focus ring shows, is the action that opened it: "Select Q", "Measure M" or "More ⇧M". Record what was read first. Anything else (the page title, the canvas, nothing) is `different` | main |
| Shell at 200% text | At 200% text in landscape (844×390 class): the app shell's top bar overflows. This belongs to the shell owner, not Field Mode; note whether it happens on the device | main |

**Field spoken rows proposed by Session 09** (10 December, from the DOM on main `d7f2ef0` and #329 `1bca9c6`; #329 renames no label). Open `/studio/<field scene>?field=1` at 390×844 portrait. The owner approved recording them as text on 10 December. F1, F2 (empty state), F4 and F8 (the dialog) are now validator rows in section 9; the chooser rows were already there. Record F2's announcement after choosing Screen, F5, F6 and F7 in `limitations`: F5, F6 and F7 came with #329, on main since `34c64ba`.

| Row | Control | Expected name and role |
| --- | --- | --- |
| F1 | "Field actions" landmark | Buttons "Select Q" (pressed), "Measure M", "Note N" (unavailable with nothing selected), "More ⇧M". Record how ⇧ is spoken |
| F2 | "Field selection" region, polite live | Choosing Screen announces "Screen" and its provenance tag; with nothing selected, "No object selected" |
| F3 | Choose an object | As section 9; choosing a row closes the dialog and focus returns to "Select Q" |
| F4 | More | Dialog "More tools", description "Existing Studio tools use this scene and selection."; the scene above and the Field actions stay in use, and can be reached by swiping (#156); "Close" returns focus to "More ⇧M" |
| F5 | Rotation with More open and "position x" focused | Focus stays on the field; Close stays visible and announced. |
| F6 | Back with a sheet open | The sheet closes, Studio field mode and the selection stay, and focus returns to the opening action ("More ⇧M", "Measure M" or "Select Q"); record what is announced. |
| F7 | Largest system text, landscape | Canvas keeps at least half the width; the shell top bar overflow belongs to the shell owner |
| F8 | Measure | Dialog "Measure scene distance"; fields "Point A x" … "Point B z"; after "Measure coordinates" the polite status reads "Scene distance 5.00 m" |

### Studio pointer device checks (#5, #137)

Session 05 proposed these on #147 (10 December). Each has an emulated test; only a device shows what the OS does with the gesture.

| Check | On the device | Emulated test | Depends on |
| --- | --- | --- | --- |
| Gizmo cancel | In Dress, select an object and start dragging the move handle with a finger, then let the OS take the gesture (edge swipe or notification shade). The object returns, nothing is saved, and the next one-finger drag orbits. Record whether the browser sent `pointercancel` | `viewport-drag-cancel.spec.ts` | main (#290) |
| Plan outline cancel | In Blockout, choose Volume, start an outline with one finger and add a second (pinch). No volume is added and no size label stays; the next one-finger outline adds exactly one volume | `plan-draw-cancel.spec.ts` | #303 (not merged) |
| Turn past 90° | Turn an object about the vertical by more than 90° with the rotate ring. The Inspector shows the turn in rotation y, with x and z at 0 | `viewport-drag-cancel.spec.ts` (rotate) | #303 (not merged) |
| Reduced motion | Turn on iOS Reduce Motion or Android Remove animations. Sheets appear without sliding. Studio's 3D view has no camera animation to reduce | `keyboard-brief-to-review.spec.ts` | main |

Two owner decisions change what these record: whether Escape cancels a gizmo drag, and whether a drag under way when WebGL is lost is discarded (see #303).

### Experience Plan and Journey device checks (#135, #136)

Session 07 proposed these rows on #147 (10 December). Open the fixture's `journey` route: a three-stop route (Stop 1 Entry, Stop 2 Immersive room / Exit, Stop 3 Entry again) with an AV setup, seeded from the same shared fixtures as `experience-journey.spec.ts`. The emulated tests cover each row in Chromium at 1440 and 390 px, and at 320×568 for the keyboard; none of that shows what a device or a person perceives. Owner defaults D1–D4 stay unsigned: a device pass does not sign them off.

| Row | Device | Steps | Expected | Emulated test |
| --- | --- | --- | --- | --- |
| J-1 | VoiceOver, TalkBack | Swipe to the selected stop in the Journey rail ("Numbered journey stops" list; stops are named like "3. Entry") | Its number and zone, then "Selected", the pressed state, and the hint "Arrows select; Alt+Up/Down reorders." | `experience-journey.spec.ts` |
| J-2 | VoiceOver, TalkBack | Select stop 3. On a phone, double-tap **Earlier** (named "Move selected stop earlier"); on a wide tablet or desktop layout, the row's own **Move stop 3 earlier**. Wait for the save | The new position is spoken; the move buttons' names follow the new order; "Planning edit saved" is announced once. After a reload the order is kept | `experience-journey-edges.spec.ts` (labels follow a reorder) |
| J-3 | Hardware keyboard (tablet or laptop) | Focus Stop 1, press Enter. Right arrow: Stop 2 is selected. End: Stop 3. Enter. Alt+Up: Stop 3 moves to second. Alt+Down, then Alt+Up again. Home, then Alt+Up on the first stop; End, then Alt+Down on the last | Arrows and Home/End only select. Alt+Up/Down moves the focused stop, and focus stays on it after each save. Alt+Up on the first and Alt+Down on the last do nothing. Ctrl/⌘+Z undoes the move | `experience-journey.spec.ts`; `-edges.spec.ts`; `-min-viewport.spec.ts` (320×568) |
| J-4 | Phone, touch and software keyboard, 390 wide | Use **Earlier** / **Later** | Both are reachable and the software keyboard does not cover the rail; both are disabled while a save is pending | `experience-journey-pending.spec.ts` |
| J-5 | Windows forced colours; iOS Increase Contrast | Select a stop | Selection stays legible without colour: the "Selected" text and the outline | `experience-journey.spec.ts` (forced colours) |
| J-6 | Phone, touch | Tap the Immersive room / Exit zone, then the Entry zone, in the Plan | The matching rail stop is selected. A zone with no visit stays selected with no stop (D3) | `experience-journey.spec.ts` (Plan ground picking) |
| J-6a | Phone or keyboard | **Plan selection after a reorder:** select Stop 3 (Entry), move it earlier (J-2 or J-3), then tap the Immersive room / Exit zone in the Plan, then the moved stop in the rail | The moved stop stays selected through the move and now reads "Stop 2 · Entry selected"; the Plan tap selects the Immersive room / Exit stop at its new number (Stop 3); selection follows the stop, not its old position | `experience-journey.spec.ts` (reload reads "Stop 2 · Entry selected"); `-integrity.spec.ts` (reorder beside another selection) |
| J-7 | Phone landscape 844×390 | Open full Studio › Plan | **Known L-1:** the Plan gets no visible height and focus sits under the "Viewport" tab. Record whether a real device matches. Supporting it or routing to Field mode is an owner decision | — |
| J-8 | VoiceOver, TalkBack | The AV inspector for the selected zone | The zone, and for each input whether it is measured, assumed or missing, spoken in words, not by colour alone | `experience-journey.spec.ts` (AV) |

Record each row in `limitations` as `J-n: done | blocked (reason) | defect (#issue)`, with the exact announcement for J-1, J-2 and J-8.

### Review links on devices (#138)

Session 03 proposed these rows on #147 (10 December). Use the review link that step 6 creates, opened on the phone, with a second device or a desktop browser as the other participant. Chromium covers each row in the `review-walkthrough-e2e` lane; WebKit was never run.

| Row | Device | Do this | Expected output | Emulated test |
| --- | --- | --- | --- | --- |
| R1 | iPhone Safari, Android Chrome | On a slow network (far from the router, or the Network Link Conditioner), type a name the moment the review opens | The page stays up; the second device shows "Also here: <name>" | `review-stop-submit.spec.ts` (#328) |
| R2 | iPhone Safari | The owner revokes a compared revised link while the phone is comparing | The comparison closes in place with "revoked"; an unsent comment keeps its text; no reload loop | `review-compare-submit.spec.ts` (#326). WebKit's accept-then-4403 close is unverified |
| R3 | Either phone | **Connection loss:** airplane mode for about 20 s past a short link's expiry, then back online | On reconnect the page closes as "expired" in place, without navigating; typed text stays on screen | local probe only (Chromium) |
| R3a | Either phone, screen reader on | **Focus after reconnect:** type a comment, go offline for 10 s (well before expiry), come back | The live socket reconnects without a reload; focus and the cursor stay in the comment box, its text is kept, and the screen reader is not moved to the top of the page. Record what is read on reconnect, if anything | not covered by software: a device-only row |
| R4 | VoiceOver, TalkBack | Retry a refused stop comment | The status is read as "Not posted · Retry posts to Stop N · Zone", and changes when the stop is retargeted | `review-stop-submit.spec.ts` |
| R5 | iPhone Safari over plain `http://<LAN address>` | Post a review comment | It posts: the submission key falls back to `getRandomValues` where `crypto.randomUUID` is absent | `submission-key.test.ts` (#319) |
| R6 | iPad with a keyboard | Leave a comparison with focus on "Return to source take" while the link is revoked | Focus lands on the selected source stop, not the page body | `review-compare-submit.spec.ts` |

Record each as `R-n: done | blocked (reason) | defect (#issue)` in `limitations`.

### Tablet with a hardware keyboard

Use this traversal on the iPad or Android tablet with a keyboard attached, after the six steps. Record `done`, or the first key that did something else, in `limitations` as `keyboard: …`.
- **If Tab skips buttons on iPadOS**, turn on Settings › Accessibility › Keyboards › Full Keyboard Access, and say so in the record. Without it, Safari moves Tab between text fields only, which is iPadOS behaviour, not an app defect.
- **Studio (venue):** Tab and Shift+Tab reach every control with a visible focus ring and no trap. In the outliner, Tab moves through each object's name button and its Hide and Lock buttons (the outliner has no arrow-key navigation); Enter or Space selects. With Stage selected, Tab reaches the Inspector's `position x`. Write down the order Tab took.
- **Field (`fieldDirect`):** Q, M, Shift+J and Shift+M open Select, Measure, Comment and More; Escape closes each, and focus returns to its action (above). Shift+B leaves Field mode and focus lands on "Field mode".
- **Journey:** row J-3.
- **Review link:** row R6.

## 9. Spoken assistive technology

**The owner approved recording on 10 December 2026: text only, no audio or screen recording, for every row below, except the five `settings` rows, which changed later and need approval again.** Set `assistiveTechnology.approvedForRecording: true` and name the screen reader and its version.
- iPhone / iPad: VoiceOver.
- Android: TalkBack.

Use the default verbosity. Swipe to each control, and write down **what you hear, as text**. Do not record audio or the screen. Record only the listed controls of the fixture pages, so nothing personal can be captured.

| ID | Page (manifest route) | Control | DOM today (name, role, state) |
| --- | --- | --- | --- |
| `files-filter-all` · `-images` · `-docs` · `-cad` | `files` | Filters sheet, "File type" radio group, 320–390 px | All / Images / Docs / 3D & CAD, radio button, checked when active, one of 4 |
| `apps-category-all` · `-images` · `-videos` · `-cad` | `apps` | Filters sheet, "App categories" radio group | All / Images / Videos / 3D & CAD, radio button, checked when active, one of 4 |
| `settings-section-plan` · `-connections` · `-preferences` · `-data` · `-version` (new rows, not approved yet) | `settings` | "Settings sections" navigation (phones) | Plan and tokens / Connections / Preferences / Files and data / App version, button |
| `field-chooser` | `fieldDirect` | Field actions › Select | Choose an object, dialog |
| `field-object-screen` | `fieldDirect` | Choose an object | Screen · generating 42%, button |
| `field-object-plinth` | `fieldDirect` | Choose an object | Plinth · failed, button |
| `field-object-assembly` | `fieldDirect` | Choose an object | Assembly · candidates ready, button |
| `field-action-select` · `-measure` · `-note` · `-more` | `fieldDirect` | "Field actions" navigation | Select Q (pressed) / Measure M / Note N (unavailable with nothing selected) / More ⇧M, button. Record how Q, N and ⇧ are spoken |
| `field-selection-empty` | `fieldDirect` | "Field selection" region, polite live | No object selected |
| `field-more-dialog` | `fieldDirect` | Field actions › More | More tools, dialog, "Existing Studio tools use this scene and selection." Close returns to More |
| `field-measure-dialog` | `fieldDirect` | Field actions › Measure | Measure scene distance, dialog |
| `studio-outliner-object` | `venue` | Outliner (on a phone, open the Outliner switch) | Stage, button, pressed when selected |
| `studio-inspector-position-x` | `venue` | Inspector, with Stage selected | position x, text field |

For each filter, select it, then move away and back. Record both the selected and the unselected announcement in `heard`, separated by ` / `.

Set `match` to one of these:
- `exact`;
- `equivalent`: the same name and state in the reader's own words, e.g. "3D and CAD, tab, selected, 4 of 4";
- `different`;
- `missing`: the state or the name was not spoken;
- `not-run`.

A `different` or `missing` result needs its own issue, linked in the announcement's `issue`. A `not-run` result needs a `reason`. The validator refuses all three without them, and refuses `exact` or `equivalent` when `heard` does not contain the control's name and, for the three generation rows, its state words. So a blank or unrelated reading can never pass.

**Name and state are separate.** For the three Field objects, the name is the object and the state is the status after the separator. A reader may pause at "·", skip it, or read it as "dot". It may read "%" as "percent", and it may add a hint such as "double-tap to activate". None of that changes the match. What counts:

| ID | Name (must be heard) | State (must be heard) | VoiceOver, typical `equivalent` | TalkBack, typical `equivalent` |
| --- | --- | --- | --- | --- |
| `field-object-screen` (generating) | Screen | generating, 42 | "Screen, generating 42 percent, button" | "Screen generating 42 percent, button, double-tap to activate" |
| `field-object-plinth` (failed) | Plinth | failed | "Plinth, failed, button" | "Plinth failed, button, double-tap to activate" |
| `field-object-assembly` (ready) | Assembly | candidates ready | "Assembly, candidates ready, button" | "Assembly candidates ready, button, double-tap to activate" |

These are expectations, not recordings: write what the reader actually said. If the state is spoken before the name, it is still `equivalent`. If only the name is spoken, it is `missing`, with an issue. The progress is 42% because nothing advances the seeded row; if a different number is spoken, record it as `different`.

**When a missing announcement blocks a step.** A `missing` or `different` result is a defect in its own row. It blocks a brief-to-review step only when the operator could not complete that step with the screen reader as a result: for example, the "Choose an object" dialog is not announced, so the object cannot be found. Then mark that step `defect` with the same issue link, and stop the screen-reader pass for that step. A wrongly spoken state, or a shortcut glyph read oddly, does not block a step: record the row and carry on.

The last eight rows were proposed by Session 09 (Field) and Session 05 (Studio) and added after the owner's approval.

The Field states need no provider. The `Screen` progress stays at 42% because nothing advances the seeded row.

## 10. Limitations per browser

The collector detects each capability at run time and reports it in `environment.supports` and the `supported` / `transferSizeExposed` flags. These are the expected gaps; trust the flags over this table.

| Browser | Not measurable in the page | Use instead |
| --- | --- | --- |
| Safari, iOS / iPadOS (and every iOS browser, which all use WebKit) | JS heap (`performance.memory`); Long Tasks; Event Timing may be absent; Resource Timing transfer sizes may be zero; the WebGL renderer may be masked as "Apple GPU" | Web Inspector Timelines (memory, frames) and Network (transferred); the wire counter |
| Chrome, Android | GPU and process memory | `dumpsys meminfo`; DevTools Memory |
| Firefox, Android | JS heap | `about:memory` (record as manual) |
| Any browser | OS-level suspension details, radio behaviour, thermal throttling | Note them in `limitations` |

Wherever the collector reports `inputDelay.supported: false`, record the input delay as not measured, and note any visible lag by hand in `briefToReview`.

## 11. Record and validate

Copy [`evidence-template.json`](evidence-template.json) to `docs/devices/YYYY-MM-DD-<device>.json` and fill it in. Add the collector results with `join`; do not paste them by hand:

```bash
node scripts/device/evidence.mjs join docs/devices/<file>.json copies/<device>-*.json --write
```

- `units` stay exactly as in the template: durations and frame times in ms, bytes and memory in bytes, timestamps in UTC from the device clock.
- `clock.timeZone` and `clock.utcOffsetMinutes` come from any collected row's `environment`. If you compared the device clock with the computer's, put the difference in `clock.deviceClockOffsetSeconds`; otherwise leave it null.
- `permissions` holds one entry for `camera` (step 3) and one for `microphone` (the voice brief): `prompt` is `shown`, `not-shown` or `unavailable`, and a shown prompt needs `afterDeny` and `afterAllow`.
- `build.secureContext` is what the collector reported in `environment.secureContext`, not what you expect.
- `build.commit` is the commit under test.
- `build.originKind` is `local-adb`, `local-lan`, `local-lan-https`, `preview`, `production` or `local-loopback`. **Never put an IP address or hostname in the record**: the validator rejects IP addresses.
- `blocked` takes one entry per blocked step, with `nextOwnerAction`. For an iPhone over plain `http://<LAN address>`, for example: "trust the local CA and use local HTTPS (section 4) for steps 3–6".

Validate while filling it in:

```bash
node scripts/device/evidence.mjs validate docs/devices/<file>.json --draft
```

Validate the final record (without `--draft`), then produce the summary table and the CSV for the device record:

```bash
node scripts/device/evidence.mjs validate docs/devices/<file>.json
```

```bash
node scripts/device/evidence.mjs summary docs/devices/<file>.json
```

```bash
node scripts/device/evidence.mjs csv docs/devices/<file>.json > docs/devices/<file>.csv
```

A final physical record must contain:
- 3 cold and 5 warm complete samples per route;
- a wire reading for each sample;
- the 60 s and 10 min background records with their manual fields;
- all six steps;
- if a screen reader was approved, all 26 announcements.

The validator also rejects:
- email addresses, credential fields and IP addresses anywhere in the record;
- in a record with `device.physical: true`, any row the device collector did not take, and any row whose renderer is software (SwiftShader, llvmpipe and similar) or whose browser is headless. A desktop or emulation row cannot be relabelled as a device row;
- the same complete sample, or the same wire reading, entered twice;
- a secure-context reading that contradicts `originKind` (`local-adb`, `local-lan-https`, `local-loopback`, `preview` and `production` are secure; `local-lan` is not), and steps 3 or 5 marked `done` on a non-secure page, or a permission prompt reported as shown there;
- a `recordedAt`, on the record or a row, without a time and a zone (`Z` or `±hh:mm`);
- a `device.model` that is a size such as `412x915` (sizes go in `device.viewport`), and a row measured wider than its screen (a desktop-width layout on a phone);
- the same observation `id` twice.

- a physical record whose model, OS, OS version, browser or browser version is blank or a placeholder (`unknown`, `n/a`, `-`), or whose versions contain no number;
- a `recordedAt` that does not exist on the calendar (30 February, 25:00);
- rows from more than one user agent in one record (one record is one device and browser; a stray copy can be voided), and a phone record whose renderer is a desktop GPU (DevTools device mode on a computer is not a phone);
- a blocked step with no `blocked` entry naming it, and a `blocked` entry without its `step`;
- `memory.peakBytes` or `peakJsHeapBytes` of 0 (unknown is `null`), orbit percentiles out of order or under 1 ms, a complete large-asset row without `contentVisibleMs`, and one route's samples mixing portrait and landscape;
- two background returns of the same length (one about 60 s and one about 10 min are required);
- local paths and computer names (`/Users/…`, `/home/…`, `C:\Users\…`, `*.local`).

A software record without `device.browser` or `device.browserVersion` gets a warning, and so does any record without `build.ref`.

**Before and after.** To compare two records, for example main against a pull request on the same phone, use:

```bash
node scripts/device/evidence.mjs compare docs/devices/<before>.json docs/devices/<after>.json
```

It prints the medians side by side only when the two records differ in nothing but the build: the same model, OS and browser versions, network profile, origin kind and fixture, and a commit and `ref` on each side. Otherwise it lists what differs and prints no numbers. An Android row and an iPhone row are never pooled or compared.

**Correcting a row.** Never delete or edit a collected row. If one is wrong (the counter was not reset, you dragged too early, the wrong route), add `"void": { "reason": "…" }` to it, or to its `wire` or `memory` entry. The row stays for audit and counts for nothing, and every other row stays as recorded. Then re-run that sample under the same number. Each attempt carries its own `id` (`obs-…`), so `join` keeps both attempts and never merges them.

[`evidence-template.csv`](evidence-template.csv) holds the same columns, for anyone who records in a spreadsheet: one row per measurement, background run, step, announcement or blocked item, with the `kind` column saying which.

## 12. Expected outcomes

These come from desktop software runs (section 13), so they are **expectations, not budgets**. A device that differs is the finding.

| Check | Expected |
| --- | --- |
| Fixture | `matchesPinned: true`; the record's digests equal section 2 |
| First editable | Reached on every sample. Desktop layouts report `outliner-button`; phone layouts `scene-response+canvas` |
| Cold wire, venue | About 1.0 MB through the counter (desktop 1.05 MB; phone and tablet layouts 1.01 MB) |
| Cold wire, large asset | About 18.7 MB, with the GLB crossing the wire **once** |
| Warm wire | Under 20 kB on either route. JS, CSS and fonts are **revalidated (304)**, not cache hits, on the local server (section 14) |
| Large asset visible | The GLB is a disk-cache hit when warm; cold is dominated by the transfer |
| Orbit | `performed: true`. No desktop number predicts a phone GPU |
| Backgrounding | `live` or `notice`, with `editKept` and `selectionKept` true. `blank` fails (#188) |
| Field states | All three names in section 9 are present before any AT check (the desktop validation asserts this) |

## 13. Desktop validation of this packet

`tests/e2e/device-packet.spec.ts` (opt-in) runs the packet end to end on desktop software:
- the fixture with digest check;
- the wire counter on loopback;
- the collector, signing in from `/api/health`;
- 3 cold and 5 warm samples per route on the desktop profile, and 1 + 1 on each emulated phone and tablet;
- a scripted drag (mouse, or CDP touch);
- the background watcher (a CDP freeze and a forced `WEBGL_lose_context`);
- the validator;
- the check that every section 9 name exists in today's DOM.

```bash
npm run test:device:software -- --trace off
```

The same spec also rehearses a partly recorded run (`DEVICE_PACKET_ONLY=resume` runs only that). It closes the frame mid-sample, reloads the tab, joins two overlapping copies, lists what a device run still needs, and checks that the same rows labelled `physical: true` are refused. Its record is [`device-packet-2026-12-10/resume-rehearsal.json`](../measurements/device-packet-2026-12-10/resume-rehearsal.json).

```bash
DEVICE_PACKET=1 DEVICE_PACKET_ONLY=resume npx playwright test --config=playwright.device.config.ts --trace off
```

```bash
node --test scripts/device/*.test.mjs
```

**Result, 9 December 2026: 5 of 5 passed in 9.2 min.** Chromium 158.0.8127.88, WebGL through SwiftShader, unthrottled loopback through the wire counter. The app code is main `8e5c8cb`; the record names `21ba3ad`, the packet branch, which adds only the packet. The validator unit tests pass 6 of 6.

The records are in [`../measurements/device-packet-2026-12-10/`](../measurements/device-packet-2026-12-10/), as JSON and CSV per profile, taken at `aa4e601` after the viewport fix (each emulated route measured at the profile's own width: 412×839, 393×659, 834×1194). The 9 December records are kept for history; their phone and tablet rows were measured in a 980 px frame and are superseded. Each validates with `--draft` with 0 errors. The 2 warnings are the operator-only background fields: outcome, edit kept, selection kept.

| Profile | Route | Load | n | Wire bytes (median) | First editable (method) | Large asset visible |
| --- | --- | --- | --- | --- | --- | --- |
| Desktop 1440×900 | venue | cold / warm | 3 / 5 | 1,050,541 / 13,508 | 927 / 704 ms (outliner-button) | n/a |
| Desktop 1440×900 | large asset | cold / warm | 3 / 5 | 18,703,161 / 7,989 | 652 / 405 ms (outliner-button) | 1,997 / 1,758 ms |
| Pixel 7 (emulated, DPR 2.625, 412×839) | venue | cold / warm | 1 / 1 | 1,009,213 / 9,143 | 984 / 709 ms (scene-response+canvas) | n/a |
| Pixel 7 (emulated) | large asset | cold / warm | 1 / 1 | 18,664,884 / 6,708 | 671 / 393 ms (scene-response+canvas) | 2,825 / 2,530 ms |
| iPhone 15 size (Chromium, DPR 3, 393×659) | venue | cold / warm | 1 / 1 | 1,009,220 / 9,143 | 826 / 716 ms (scene-response+canvas) | n/a |
| iPhone 15 size (Chromium) | large asset | cold / warm | 1 / 1 | 18,665,995 / 6,708 | 552 / 435 ms (scene-response+canvas) | 2,774 / 2,626 ms |
| iPad Pro 11 size (Chromium, DPR 2, 834×1194) | venue | cold / warm | 1 / 1 | 1,009,222 / 9,143 | 912 / 615 ms (scene-response+canvas) | n/a |
| iPad Pro 11 size (Chromium) | large asset | cold / warm | 1 / 1 | 18,664,899 / 6,708 | 599 / 384 ms (scene-response+canvas) | 2,850 / 2,485 ms |

At the true width the emulated orbit is faster than in the 980 px frame (Pixel 7 venue p50 50 ms against 200 ms on 9 December), because the software renderer drew a far larger canvas there. Neither figure predicts a phone GPU.

What the validation established:
- **Fixture:** the seeded bytes equal the pinned identity (`matchesPinned: true`).
- **Wire counter:**
  - The cold large asset costs about 18.7 MB through the counter on every profile, so the GLB crossed the wire once.
  - Warm loads are under 14 kB.
  - Its figures agree with the harness's own proxy on the same app: 1.05 MB cold venue and 18.70 MB cold large asset in the fourth #157 record.
- **First editable:**
  - Desktop reaches both definitions **in the same frame** in all 16 samples. So `scene-response+canvas` is a faithful stand-in where the outliner is not mounted.
  - Every phone and tablet layout reached only `scene-response+canvas`: the outliner is behind the Outliner switch.
- **Revalidation:** every warm JS, CSS and font request on every profile was classified as a revalidation (header bytes, no body). That is 60 of 60 on desktop and 10 of 10 per emulated profile, matching the server's `max-age=0, must-revalidate` (section 14).
- **Background watcher:**
  - After a CDP freeze and a forced `WEBGL_lose_context`, it recorded `webglcontextlost`.
  - It found the "The 3D view stopped after a graphics reset." notice and the Restart 3D view control.
  - It saw no frame reload.
- **Announcements:** all 25 names in section 9 exist with the stated role in today's DOM: at 412×839 (Pixel 7 emulation), and at 1440×900 for the two Studio rows. That includes the three seeded Field states, the Field action buttons, the empty selection status, and the "Choose an object", "More tools" and "Measure scene distance" dialogs. Checked again on main `9698583` on 10 December. **This is not a spoken result.**

**Rerun, 11 December 2026, with no deployment reachable:** the packet branch at `fce1cab` (main `961a9e9` merged in), Chromium 158.0.8127.88 on SwiftShader. The four profiles and the announcement check passed in the first run (9.5 min). The resume rehearsal failed only on the reworded backgrounding message, and then passed, together with the announcement check, after the spec was updated. Medians are within 1 % of the 10 December records: desktop venue cold 1,051,062 / warm 13,505 wire bytes, large asset cold 18,703,663 / warm 7,992; phone and tablet layouts 1,009,7xx venue cold and 18,665,4xx large asset cold. The announcement check now also opens the fixture's `journey` route at 1440×900 and 390×844 (three stops in order; per-stop move buttons only on the wide layout, **Earlier**/**Later** on the phone), and checks that focus returns to "Measure M" after Escape. The validator and collector unit tests pass 31 of 31. The fixture was seeded twice in a row on one server, and `matchesPinned` was true both times. These records were not committed; the 10 December ones stand. After main moved to `036904c` (with #329 and #338), the branch was rebuilt and the announcement check and resume rehearsal passed again (2 of 2).

Collector first-editable figures are lower than the harness's: about 0.85 s cold here against 3.3 s in the fourth #157 record. This run is unthrottled loopback; the harness uses `constrained-4g`. **Compare rows only within the same network profile.**

**What desktop software cannot validate.** Headless Chromium never reports a hidden page, and dispatches no `freeze`/`resume` for a CDP freeze. So the collector's visibility capture is untested until a real device runs section 7. Emulated touch on SwiftShader at phone pixel ratios renders at about 6–20 fps; those orbit and input-delay figures describe the software renderer, not any phone. Safari behaviour cannot be exercised here at all: this container has Chromium only.

## 14. Cache revalidation: local vs deployed

Checked 9 December 2026 at commit `8e5c8cb`. Both checks are read-only: a GET, then a conditional GET with the returned ETag. The script is [`scripts/device/cache-headers.sh`](../../scripts/device/cache-headers.sh).

**Local: measured.** Wrangler 4.171.1 Workers asset server, serving `dist/public` built from `8e5c8cb`. There is still no `_headers` file, and `wrangler.toml` `[assets]` sets no cache rule.

| Path | Status | Cache-Control | ETag | Conditional GET | Body bytes on revalidation |
| --- | --- | --- | --- | --- | --- |
| `/` | 200 | `public, max-age=0, must-revalidate` | present | 304 | 0 |
| `/assets/index-D0SOWlbD.js` | 200 | `public, max-age=0, must-revalidate` | present | 304 | 0 |
| `/assets/studio-BP7zbG8-.js` | 200 | `public, max-age=0, must-revalidate` | present | 304 | 0 |
| `/assets/viewport-CB8T7jpa.js` | 200 | `public, max-age=0, must-revalidate` | present | 304 | 0 |
| `/assets/index-BjWjFAZW.css` | 200 | `public, max-age=0, must-revalidate` | present | 304 | 0 |
| `/assets/draco_decoder-C32yEggz.wasm` | 200 | `public, max-age=0, must-revalidate` | present | 304 | 0 |
| `/fonts/jetbrains-mono/italic-variable.ttf` | 200 | `public, max-age=0, must-revalidate` | present | 304 | 0 |
| `/favicon.png` | 200 | `public, max-age=0, must-revalidate` | present | 304 | 0 |

Rechecked on 10 December 2026 at main `1d0bc38`: `/`, the index and studio JS, the index CSS and the font are unchanged (`public, max-age=0, must-revalidate`, an ETag, a 304 with 0 body bytes). The repository still documents no public origin (`PUBLIC_ORIGIN` is empty in `wrangler.toml`), so the deployed comparison was not attempted.

So, locally, content-hashed `/assets/*` files are **revalidated on every ordinary read**: a 304 with no body, costing one round trip each. The browser confirms it: on every warm load in section 13, the collector classified each JS, CSS and font request as a revalidation, not a cache hit. This is unchanged since the [second #157 record](../measurements/route-measurements.md#2026-12-09-second-record-cache-headers-warm-revalidation-and-the-large-asset-decode-path).

**Deployed: not measured. The owner confirmed on 10 December 2026 that Scenographist is not deployed yet**, so this check waits for a deployment. The notes below are from 9 December.
- This session's network policy refuses every candidate public host. Requests to the Pages and custom-domain names were rejected by the session proxy before reaching Cloudflare, so nothing about the deployed origin was observed.
- The connected Cloudflare account does list a `scenographist-production` Worker, created 8 December 2026 at 20:47 UTC. That is later than `docs/deployment.md`'s "no public route" and the second #157 record's "no deployment exists". So a deployed surface probably exists, but its public hostname is not recorded in the repository. A read of the Worker's details was refused by this session's permission policy, and was not retried.
- Cloudflare Pages (`cloudflare-pages/`) can apply cache rules that differ from Workers Static Assets. **The local result must not be read as the deployed result.**

**Owner action:** run the same read-only check from any machine that can reach the deployed origin. It sends no cookies and makes no writes. Take the asset names from that deployment's `index.html`:

```bash
scripts/device/cache-headers.sh https://<deployed origin> / /assets/<index>.js /assets/<studio>.js /assets/<index>.css /fonts/jetbrains-mono/italic-variable.ttf
```

Then record the table and the origin kind on #157. Alternatively, allow that hostname in this environment's network settings, and a later session will run the check. The candidate follow-up in the second #157 record (`/assets/*` immutable, via `_headers` or the Pages equivalent) stays with its owner. It is not made here.

## 15. Run sheet: one path per OS

Do the set-up of section 3 once on the computer. Then follow **one** path below per device. Each path ends with the same validation, and each names the secure-context value the collector must report in `environment.secureContext`. If it reports anything else, stop: the origin is not the one in the path.

Before the first sample on each device, run this in the console after pasting the collector, and check the output against the path:

```js
SGDevice.clear(); SGDevice.environment()
```

It shows `secureContext`, `timeZone`, `utcOffsetMinutes`, `renderer` and `userAgent`. If `renderer` names SwiftShader or llvmpipe, the browser is drawing in software; record it, because the validator will refuse that row as physical evidence.

### Android phone, Chrome: `local-adb`

1. USB debugging on; `adb reverse tcp:4190 tcp:4190`.
2. On the phone, open `http://127.0.0.1:4190/api/health`. On the computer, `chrome://inspect` › Inspect › Console. Paste the collector.
3. Probe: **`secureContext: true`**. Record `build.originKind: "local-adb"`, `build.secureContext: true`.
4. Section 6: 3 cold + 5 warm per route, wire counter for each.
5. Section 7: background 60 s and 10 min.
6. Section 8: all six steps; camera and microphone prompts (Deny, then Allow) into `permissions`.
7. Section 9 only with approval: TalkBack.

### iPhone, Safari: `local-lan-https`

1. Set up local HTTPS once (section 4) and start the HTTPS wire counter on 4443.
2. Same Wi-Fi as the computer. On the iPhone, open `https://<LAN address>:4443/api/health`; there must be no certificate warning. On the Mac, Safari › Develop › the iPhone › that tab. Paste the collector.
3. Probe: **`secureContext: true`**. Record `build.originKind: "local-lan-https"`, `build.secureContext: true`.
4. Section 6 and section 7 in full, resetting and reading the counter on control port 4193 (`source: "lan-proxy-tls"`). Memory from Web Inspector Timelines.
5. Section 8: all six steps. For step 3, deny and then allow the camera in the photo picker, and record both. Record `microphone` as described in section 4.
6. Section 9: VoiceOver (approved, text only).
7. Remove trust for the local CA afterwards (section 4, step 6).

If the CA cannot be trusted on the phone, use `http://<LAN address>:4190` instead. The probe is then `secureContext: false` and `originKind` is `local-lan`. Record steps 3–6 as `blocked`, and add one `blocked` entry `{ "step": "3–6", "reason": "no secure context over the LAN address", "nextOwnerAction": "trust the local CA (section 4)" }`. Record both permissions as `prompt: "unavailable"`. Still try R5 (a review comment posts over plain http) and note what Field sheets do there (section 4).

### iPad with a pen, Safari: `local-lan-https`

As the iPhone path, with the same local CA trusted on the iPad, `device.class: "tablet"` and `device.pen` naming the pen. Drag with the pen during **ORBIT NOW**. Step 4 (Draw, stylus cancellation) runs over local HTTPS. Over plain `http://<LAN address>` it would be `blocked`, like steps 3, 5 and 6.

### Android tablet with a pen, Chrome: `local-adb`

As the Android phone path, with `device.class: "tablet"` and `device.pen`. Every step can run.

### Desktop, any browser: `local-loopback`

On the computer itself, open `http://127.0.0.1:4190/api/health`, DevTools › Console, paste the collector. Probe: **`secureContext: true`**, `originKind: "local-loopback"`. Set `device.physical: true` only for a real browser with a hardware GPU, never for headless or a cloud container: the validator refuses software renderers and headless browsers in a physical record.

### Resuming a partly recorded run

Nothing is lost by stopping part-way, provided each copy was saved.

1. On the same device and origin, open `/api/health` and paste the collector. If the status bar says **Restored N result(s)**, the results so far are back; press **Copy JSON** and save it as the next copy.
2. If the tab was cleared, nothing is restored, but the saved copies already hold every sample up to the last copy.
3. Join every copy into the record, then ask the validator what remains:

   ```bash
   node scripts/device/evidence.mjs join docs/devices/<file>.json copies/<device>-*.json --write
   ```

   ```bash
   node scripts/device/evidence.mjs validate docs/devices/<file>.json --draft
   ```

   The draft warnings list each route and load with the number of complete samples and the number required, and each missing wire reading, background run, step, permission or announcement.
4. Continue from the first missing sample. Re-run an interrupted sample with its own number; do not renumber.
5. Use the same build commit and the same fixture. If the server was restarted, re-run `node --import tsx tests/e2e/device-fixture.ts`: the digests must still match. A new fixture account is fine; the record never names it.
6. Validate without `--draft` when the warnings are gone.

This was rehearsed on desktop Chromium on 10 December 2026 (`DEVICE_PACKET=1 DEVICE_PACKET_ONLY=resume`): an interrupted sample, a tab reload that restored two results, two overlapping copies joined into three unique results, the draft listing what remains, and the same rows relabelled `physical: true` refused as headless SwiftShader.

### Physical gates that remain open

| Gate | Owner action |
| --- | --- |
| Android phone rows (#147, #157) | Run the Android path on a named phone |
| iPhone rows | Run the iPhone path over local HTTPS (section 4); no deployment needed |
| Tablet with a pen rows | Run the iPad or Android tablet path |
| Physical desktop row on a hardware GPU | Run the desktop path in a normal browser |
| Camera and microphone prompt behaviour | Recorded on each device, in `permissions` |
| Spoken TalkBack and VoiceOver output (#154, #156, #137) | Approved (text only) on 10 December: run section 9 on each device |
| Real backgrounding, 60 s and 10 min | Section 7 on each device; headless desktop cannot hide a page |
| Deployed cache headers | Waits for a first deployment (none on 10 December); then section 14 |
| Journey J-1–J-8 and review R1–R6 (#147, #135, #136, #138) | Section 8 on each device; J-7 also needs an owner decision on phone landscape |
| Field checks (sheet header, landscape panel, Back, F5–F7) | Section 8 on main (#329 merged 10 December) |

### Missing evidence by route and device (11 December)

Nothing physical is recorded yet, so every cell is missing. The cell says what closes it, and **pending** marks the cells that also need an unmerged pull request.

| Route or check | Android phone (`local-adb`) | iPhone (`local-lan-https`) | iPad or Android tablet with pen | Desktop on a hardware GPU (`local-loopback`) |
| --- | --- | --- | --- | --- |
| `venue` cold ×3, warm ×5, wire, memory | section 6 | section 6, counter on 4193 | section 6, pen orbit | section 6 |
| `largeAsset` cold ×3, warm ×5, wire, memory | section 6 | section 6 | section 6 | section 6 |
| Background 60 s and 10 min (`largeAsset`) | section 7 | section 7; time an evicted tab | section 7 | section 7 (minimise the window) |
| Six steps (`venue`, `files`, review link) | section 8 | section 8 | section 8, step 4 with the pen | section 8 |
| Camera and microphone prompts | `permissions` | `permissions` | `permissions` | `permissions` |
| 26 spoken rows (`files`, `apps`, `settings`, `fieldDirect`, `venue`) | TalkBack | VoiceOver | VoiceOver or TalkBack | optional (NVDA, Narrator, VoiceOver) |
| Field checks (`fieldDirect`) | section 8 | section 8 | section 8 | n/a |
| Studio pointer checks (`venue`, Blockout) | gizmo cancel, reduced motion; **pending** #303 for two | the same | the same, with the pen | n/a |
| Journey J-1–J-8 (`journey`) | J-1, J-2, J-4, J-6–J-8 | J-1, J-2, J-4–J-8 | J-3 (keyboard), J-6a | J-3, J-5 (forced colours) |
| Review R1–R6 (step 6's link) | R1, R3, R3a, R4 | R1–R5 (R5 over plain http) | R6 (keyboard) | second participant |
| Hardware-keyboard traversal | n/a | n/a | section 8 | optional |

## 16. Draw, Voice, brief and Studio size checks

Added 23 December 2026 for #151, #156, #358, #836 and #837. That day's production report used desktop Chrome with emulated sizes, so none of it is device evidence. These rows can run on their own, without the measurements in section 6.

### First, which build is on the device

On the local server the build is the commit you checked out. On `https://scenographist.com`, open `/build.json` first:
- If it shows JSON, record its build ID.
- If it shows the app instead, the site is an old build. Stop: a result there says nothing about main.

On 23 December production still served the frontend of `dcd087ef` (8 December). Its four script files are byte-identical to a local build of that commit. A result there describes that build, not main.

### Rows

Use the path for your device in [section 15](#15-run-sheet-one-path-per-os) as far as the probe, then open each page in the same tab. Hold the phone upright unless the row says otherwise.

| Row | Page | Do this | Passes when |
| --- | --- | --- | --- |
| P1 | Studio, `venue` | Open 3D view upright, then turn to landscape and back. Repeat with the Scene dock open and closed | The scene is visible each time, and no field, Dress control or price sits on top of another |
| P2 | Studio, `fieldDirect` | Upright, all sheets closed. Take the canvas height from Web Inspector or `chrome://inspect` and divide by the visible page height | At least 60% |
| P3 | `/draw` | Draw a line along each of the four edges with one finger | Each line appears under the finger, and the page does not scroll |
| P4 | `/draw` | Draw, turn the device, draw again, then Undo twice | The first drawing survives the turn, the second lands under the finger, and Undo removes them one at a time |
| P5 | `/draw`, tablet with a pen | As P3 with the pen, with your palm resting on the screen | Only the pen draws |
| P6 | `/draw` | Without drawing over it, find **Cancel** and **Add to brief**. Do not press them | Both are fully on screen, upright and in landscape |
| P7 | New scene › Write a brief | Tap the brief, type three words, then twelve | The keyboard does not cover the brief or its message. The message gives the length needed and goes away at twelve words |

Screen reader rows, text only, with the same rules as [section 9](#9-spoken-assistive-technology):

| Row | Page | Swipe to | Name that must be heard |
| --- | --- | --- | --- |
| P8 | `/draw` | The tool buttons | "Select tool", "Pen tool", "Eraser tool", "Line tool", "Rectangle tool" and "Circle tool", with the chosen one spoken as pressed or selected |
| P9 | `/draw` | Colour, width, then the actions | "Stroke colour: Black" (or the current colour), "Stroke width: … px", "Undo", "Redo", "Download drawing as PNG to this device", "Clear drawing" |
| P10 | `/voice` | The brief field and its buttons in New scene | "Design brief or script page", "Speak", "Sketch" |
| P11 | `/projects`, then a project | The view buttons and every button around the brief | Each has a name that says what it does. None is only "button" |

P7 and P11 need [#903](https://github.com/Scenographist/scenographist/pull/903) and [#898](https://github.com/Scenographist/scenographist/pull/898); P1 needs [#891](https://github.com/Scenographist/scenographist/pull/891). Until each merges, run its rows on that pull request and set `build.ref` to match, as [section 8](#which-build-each-check-needs) explains.

### Recording

Add one line per row to `limitations` in the device record, for example `P3 pass: iPhone, Safari, finger, all four edges`. A failed row needs its own issue, linked in that line. A row nobody ran is `P5 not-run: no pen`. The validator does not check these rows, so read them back before you send the record.

Nothing here generates, buys or uploads anything. If a price or a confirmation appears, cancel it.
