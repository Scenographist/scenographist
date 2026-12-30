# Route measurements (#157)

`tests/e2e/route-measurements.spec.ts` is an opt-in observation harness, not a CI gate. It complements the #176 checklist. Run it against a local production build:

```sh
ROUTE_MEASUREMENTS=1 npx playwright test tests/e2e/route-measurements.spec.ts --trace off
node scripts/route-measurements-table.mjs test-results/route-measurements/<timestamp>.json
```

Optional settings:
- `ROUTE_SAMPLES` (default 3).
- `ROUTE_PROFILE`: `constrained-4g` (default) or `unthrottled`.
- `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`: needed when the installed Playwright browser does not match the project's Playwright.

## Fixtures

Both fixtures are generated in `tests/e2e/measurement-fixtures.ts`. They are synthetic data authored here, and their SHA-256 is recorded in every report.
- **Venue:** a 40 × 30 m hall with 208 objects: four walls, a stage, three bars of eight patched fixtures, 160 seats, 12 stands and four truss towers.
- **Large asset:** a 980,000-triangle, 17.7 MB height-field GLB. It is staged into the local R2 bucket and loaded through the real authenticated asset route.

## What is measured and how

| Field | Method |
| --- | --- |
| Cold / warm | Each sample is a **fresh persistent Chromium profile**, so its disk cache starts empty. Warm is a second navigation in the same profile. Playwright's ordinary contexts are incognito, with a memory cache that drops large bodies; a first run in them wrongly showed the 17.7 MB GLB re-downloaded when warm. |
| Wire bytes | A loopback TCP proxy counts every byte the server sends: HTTP and WebSocket, headers included. This is the authoritative figure. Chromium's own counters (Resource Timing `transferSize`, CDP `loadingFinished`) under-count the large GLB. It joins an in-flight cache entry and reports `deliveryType: "cache"` and about 0 bytes while it actually downloads. |
| Category split | Resource Timing per entry. Correct for app code and API calls; wrong for the large GLB, as above. |
| First editable frame | `performance.now()` at the first animation frame after the viewport canvas exists and the named object is an enabled outliner button. |
| Large asset visible | When the viewport stats show the GLB's triangles. Playwright polls for this, so it is an upper bound. |
| Orbit | One sample: `requestAnimationFrame` deltas while dragging across the viewport, 120 moves 25 ms apart. |
| Served (200 / 304 / cache) | CDP `Network.responseReceived` per request: a full 200 body, a 304 revalidation (empty body), or a disk or memory cache hit with no request. Also records the `Cache-Control` values the server sent. Added 9 December, second record. |
| Decode window | Large-asset route only. From the last `/api/assets/` Resource Timing `responseEnd` to "large asset visible", plus the [Long Tasks API](https://w3c.github.io/longtasks/) entries (main-thread tasks over 50 ms) that overlap it. Added 9 December, second record. |
| Peak JS heap | CDP `Performance.getMetrics` `JSHeapUsedSize`, sampled every 250 ms during each load. |
| Background / resume | One sample. CDP `Page.setWebLifecycleState` freezes the page for 5 s while the API renames an object, then makes it active. Records the time to the next frame and to the renamed outliner entry. |

**Unsupported**, and reported as such in every run:
- GPU and whole-process memory.
- Real radio behaviour: CDP shaping has no packet loss or radio wake-up.
- OS-level suspension and tab discard.
- Phone-GPU frame times: the reported renderer here is SwiftShader, a software renderer.

## 2026-12-09: desktop Chromium, emulated constrained network

**This is not a phone measurement.** Each device in #147 still needs its own dated row from real iOS Safari, Android Chrome and pen-tablet hardware. Raw report: [`2026-12-09-desktop-constrained-4g.json`](2026-12-09-desktop-constrained-4g.json). The app under test is `main` at `d76bc09`, unchanged; only the harness files were new.

Recorded 2026-12-09T10:47:37.831Z · commit `d76bc09d5201` · chromium 158.0.8127.36 · ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)
Network: constrained-4g (170 ms RTT, 9 Mbit/s down, 1.5 Mbit/s up (CDP emulation)) · samples: 3 · Desktop Chromium (headless) with CDP network emulation. Not a phone or tablet measurement.

| Route | Load | Wire bytes (median, range) | Bytes at first editable | First editable frame | Large asset visible | Peak JS heap |
| --- | --- | --- | --- | --- | --- | --- |
| Landing | cold | 441.1 kB (441.1 kB–441.2 kB) | n/a | n/a | n/a | 7.30 MB |
| Landing | warm | 5.7 kB (5.7 kB–5.7 kB) | n/a | n/a | n/a | 10.76 MB |
| Projects | cold | 438.0 kB (438.0 kB–438.0 kB) | n/a | n/a | n/a | 7.31 MB |
| Projects | warm | 2.6 kB (2.6 kB–2.6 kB) | n/a | n/a | n/a | 11.21 MB |
| Studio · venue (208 objects) | cold | 1.02 MB (1.02 MB–1.03 MB) | 1.02 MB | 3,114 ms (3,094 ms–3,356 ms) | n/a | 35.65 MB |
| Studio · venue (208 objects) | warm | 12.4 kB (12.4 kB–15.7 kB) | 12.4 kB | 2,210 ms (2,020 ms–2,304 ms) | n/a | 65.05 MB |
| Studio · large asset (980,000 tris GLB) | cold | 18.68 MB (18.68 MB–18.68 MB) | 5.02 MB | 2,333 ms (2,317 ms–2,461 ms) | 19,082 ms (18,975 ms–19,178 ms) | 22.33 MB |
| Studio · large asset (980,000 tris GLB) | warm | 6.8 kB (6.7 kB–6.8 kB) | 6.8 kB | 1,410 ms (1,301 ms–1,594 ms) | 4,581 ms (4,028 ms–4,687 ms) | 25.07 MB |

| Route | Orbit frames | p50 | p95 | max | > 50 ms | Resume: next frame | Resume: frozen edit visible |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Studio · venue (208 objects) | 427 | 33 ms | 50 ms | 50 ms | 8 | 44 ms | 95 ms |
| Studio · large asset (980,000 tris GLB) | 369 | 67 ms | 100 ms | 117 ms | 278 | 23 ms | 83 ms |

Cold transfer by category (first sample, Resource Timing):

- Landing: document 0.9 kB (1), font 128.8 kB (2), js 287.9 kB (1), css 17.5 kB (1), api 3.1 kB (6), image 1.4 kB (1)
- Projects: document 0.9 kB (1), font 128.8 kB (2), js 287.9 kB (1), css 17.5 kB (1), api 1.0 kB (2), image 1.4 kB (1)
- Studio · venue (208 objects): document 0.9 kB (1), font 128.8 kB (2), js 864.2 kB (3), css 17.5 kB (1), api 8.9 kB (6), image 1.4 kB (1)
- Studio · large asset (980,000 tris GLB): document 0.9 kB (1), font 128.8 kB (2), js 864.2 kB (3), css 17.5 kB (1), api 3.4 kB (6), image 1.4 kB (1), asset 0.3 kB (3)

Unsupported: GPU memory and whole-process memory: not exposed to the page or via these CDP domains; only the JS heap is reported. Real mobile radio behaviour: CDP throttling shapes loopback traffic only; it does not model packet loss or radio wake-up. OS-level backgrounding (tab discard, iOS page suspension): CDP freeze is the closest desktop emulation. Frame times reflect the reported renderer; a software renderer (SwiftShader) is not representative of phone GPUs.

## What the numbers show

These are observations only. No optimisation is claimed or made here (the issue requires a before and after).

1. **Studio cold load costs about 1 MB before the first editable frame,** against about 440 kB for Landing. The difference is two extra JS chunks: 864 kB of JS in total, compressed on the wire. On this profile the first editable frame took about 3.1 s.
2. **Warm loads re-validate rather than skip.** Each hashed JS, CSS and font file still costs a roughly 300-byte response, the size of a revalidation, not a cache hit. The status code was not recorded. The warm Studio first editable frame is still about 2.0–2.3 s. Two caveats:
   - This is the **local** Wrangler asset server.
   - The deployed build's `Cache-Control` for `/assets/*` needs checking before any `_headers` change is proposed, as a separate issue.
3. **The large asset dominates its route.** It is 18.7 MB cold, visible after about 19 s; that is mostly transfer at 9 Mbit/s. Warm, the GLB comes from the disk cache (6.8 kB on the wire), yet it is still visible only after about 4.5 s, which is decode and upload time on SwiftShader.
4. **Orbit:**
   - venue: p50 33 ms, p95 50 ms;
   - 980k-triangle mesh: p50 67 ms, p95 100 ms.

   These are software-renderer numbers, useful only for comparing runs on the same machine.
5. **Resume:** after a 5 s freeze, the next frame came within 44 ms or less. An edit made while frozen appeared within 100 ms or less: the live socket recovered.

## Proposed budgets

These are drafts, from this desktop run only. Re-base them on #147 device rows before adopting any.
- Cold Studio, bytes before the first editable frame: **≤ 1.1 MB** (today 1.02 MB).
- Warm Studio, wire bytes: **≤ 20 kB** (today about 12 kB).
- Warm first editable frame: **no worse than today's median plus 20%** on the same machine and profile.
- Generated assets: a per-object size cap, or a progressive or LOD path, for anything above about 5 MB. A 17.7 MB mesh costs about 16 s of transfer at 9 Mbit/s. This proposal belongs in its own issue.

## 2026-12-09 (second record): cache headers, warm revalidation and the large-asset decode path

This follows up on points 2 and 3 above. Like the first record, it is **desktop Chromium on the local Wrangler asset server, not a phone measurement**. It is not #147 device evidence, and it changes no distribution or cache setting.

**Why it is local.** No deployment exists: `docs/deployment.md` lists no public route, and the public origin is empty. A deployed build's headers could not be read. Every header below comes from the local Workers asset server (`wrangler` 4.171.1, `miniflare` 5.20260815.0-alpha) serving `dist/public`, built from commit `6c7d324`. Before any `_headers` change is adopted, repeat the header check with a read-only `curl -sI` against the first deployed origin.

### Cache headers on named hashed assets

These are read-only GET requests, each followed by a conditional GET with the returned ETag:

| Path | `Cache-Control` | Conditional GET |
| --- | --- | --- |
| `/assets/index-Bu3r5dyp.js` | `public, max-age=0, must-revalidate` | 304, 0-byte body |
| `/assets/studio-Uij4pYWJ.js` | `public, max-age=0, must-revalidate` | 304, 0-byte body |
| `/assets/index-7voqtsy2.css` | `public, max-age=0, must-revalidate` | 304, 0-byte body |
| `/assets/draco_decoder-C32yEggz.wasm` | `public, max-age=0, must-revalidate` | 304, 0-byte body |
| `/fonts/jetbrains-mono/italic-variable.ttf` | `public, max-age=0, must-revalidate` | 304, 0-byte body |
| `/` (document) | `public, max-age=0, must-revalidate` | 304, 0-byte body |
| `/api/assets/…` (the large GLB, Worker route) | `private, max-age=31536000, immutable` | not requested again (cache hit) |

`dist/public` has no `_headers` file. `wrangler.toml` `[assets]` sets only `directory`, `binding` and `not_found_handling`. So these values are the asset server's defaults, even for content-hashed file names.

### Harness: what each warm request did

Two runs at commit `6c7d324` (clean tree), 3 samples each, on the same machine and renderer as the first record:
- [`2026-12-09-revalidation-desktop-constrained-4g.json`](2026-12-09-revalidation-desktop-constrained-4g.json), SHA-256 `b4dee361…d10b`;
- [`2026-12-09-revalidation-desktop-unthrottled.json`](2026-12-09-revalidation-desktop-unthrottled.json), SHA-256 `4224aab9…d671`.

The fixtures are unchanged: venue SHA-256 as recorded in each report, and large asset `49d6ae48…868b` (17,657,396 bytes, 980,000 triangles).

Warm loads, totals over the 3 samples. Each cell is network 200 / 304 revalidation / cache hit. Both profiles give identical counts:

| Route | document | js | css | font | api | `/api/assets/` GLB |
| --- | --- | --- | --- | --- | --- | --- |
| Landing | 3 / 0 / 0 | 0 / 3 / 0 | 0 / 3 / 0 | 0 / 6 / 0 | 18 / 0 / 0 | n/a |
| Projects | 3 / 0 / 0 | 0 / 3 / 0 | 0 / 3 / 0 | 0 / 6 / 0 | 6 / 0 / 0 | n/a |
| Studio · venue | 3 / 0 / 0 | 0 / 9 / 0 | 0 / 3 / 0 | 0 / 6 / 0 | 18 / 0 / 0 | n/a |
| Studio · large asset | 3 / 0 / 0 | 0 / 9 / 0 | 0 / 3 / 0 | 0 / 6 / 0 | 18–21 / 0 / 0 | 0 / 0 / 9 |

Every hashed JS, CSS and font file is **revalidated (304) on every warm load; none is served from the cache**. This answers the open question in point 2 above: the roughly 300-byte entries are 304s. The GLB, served by the Worker with `immutable`, is a cache hit every time. Warm wire bytes (median) on Studio · venue are 12.8 kB on both profiles; constrained-4g warm first editable frame is 2,330 ms. Each revalidation costs a round trip (170 ms RTT on constrained-4g), and a lazily imported chunk is requested only after the module that imports it has been revalidated.

On a cold load of the large-asset route, the GLB shows 1 network 200 and 2 cache entries per sample. These are the same in-flight-join entries described under "Wire bytes"; the TCP proxy confirms one 17.7 MB transfer.

### Large-asset decode path

The window runs from the GLB's last byte (Resource Timing `responseEnd`) to the triangles being visible. Main-thread Long Tasks inside that window are from the Long Tasks API. Per sample:

| Profile | Load | Window (ms) | Long-task time (ms) | Longest task (ms) | Last GLB byte (ms) | Visible (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| constrained-4g | cold | 876 / 1,126 / 1,056 | 800 / 1,100 / 1,028 | 129 / 198 / 182 | 18,005 / 18,070 / 18,086 | median 19,142 |
| constrained-4g | warm | 736 / 877 / 829 | 661 / 812 / 761 | 185 / 185 / 157 | 3,420 / 3,536 / 3,570 | median 4,399 |
| unthrottled | cold | 796 / 873 / 711 | 739 / 805 / 637 | 138 / 142 / 146 | 2,549 / 2,867 / 2,943 | median 3,654 |
| unthrottled | warm | 923 / 834 / 781 | 855 / 773 / 719 | 180 / 161 / 195 | 2,322 / 2,563 / 2,534 | median 3,315 |

What this shows, as observations only:
1. **Decode and upload take about 0.7–1.1 s and do not depend on the network.** The window is the same on both profiles and on cold and warm loads. 90–98% of it is main-thread long tasks of up to about 200 ms each. That is long enough to drop frames and delay input while the asset appears.
2. **On a warm load, the time before decode is spent before the GLB's last byte, not in transfer.** The GLB is a cache hit, yet its `responseEnd` comes 2.3–3.6 s after navigation, 1.7–2.2 s after the first editable frame. That includes the delay before the request starts and the disk-cache read of 17.7 MB. This harness does not separate the two: Resource Timing `requestStart` for a cache hit is not recorded.
3. **Software renderer.** These are SwiftShader numbers. Device rows (#147) are needed before any decode or upload budget is set.

### Candidate follow-ups (not made here; each needs its own issue and owner decision)

- **Immutable hashed assets.** Add a `dist/public/_headers` rule: `/assets/*` → `Cache-Control: public, max-age=31536000, immutable`. Leave the document and `/fonts/*` (which are not content-hashed) as they are.
  - *Acceptance:* on this harness and profile, warm Studio · venue shows **0 revalidations** for `/assets/*` (js and css columns 0 / 0 / n). Warm wire bytes fall below today's 12.8 kB median, and the warm first-editable median improves on 2,330 ms at constrained-4g.
  - The same `curl -sI` check must pass on the first deployed origin.
- **Decode off the main thread.** Move GLB parsing and geometry building to a worker, or split them into frames.
  - *Acceptance:* longest long task inside the decode window **≤ 50 ms** (today 129–198 ms) on this harness and fixture, with "large asset visible" no worse than today's median plus 10%.
- **Earlier GLB request** on warm loads.
  - *Acceptance:* the gap between the first editable frame and the last GLB byte shrinks from today's 1.7–2.2 s. Record `requestStart` first, so the cause is known before any change.

#157 remains measurement-only. None of these changes is made by this record.

## 2026-12-09 (third record): when the large GLB is requested

This closes the open question in the second record's point 2. Again, this is **desktop Chromium on the local Wrangler asset server, not a phone measurement**, and no setting is changed.

The harness now records the Resource Timing `startTime`, `responseStart` and `responseEnd` of every `/api/assets/` entry. For the entry that finished last, it also records `assetFetch`: when it was requested, how long after the first editable frame that was, and the first and last byte relative to the request.

The run is [`2026-12-09-asset-fetch-desktop-constrained-4g.json`](2026-12-09-asset-fetch-desktop-constrained-4g.json): commit `1a3828b` (clean tree), constrained-4g, 3 samples, 0 page errors. The large asset is the same fixture (`49d6ae48…868b`).

| Load | First editable (ms) | GLB requested (ms) | Requested after first editable (ms) | Last byte after request (ms) | Visible (ms) |
| --- | --- | --- | --- | --- | --- |
| cold | 2,339 / 2,293 / 2,341 | 2,497 / 2,408 / 2,499 | 159 / 115 / 159 | 15,410 / 15,447 / 15,439 | 18,847 / 18,898 / 18,922 |
| warm | 1,415 / 1,338 / 1,402 | 3,359 / 3,038 / 3,206 | 1,944 / 1,700 / 1,805 | 235 / 196 / 198 | 4,467 / 4,126 / 4,287 |

What this shows, as observations only:
1. **On a warm load the gap before decode is almost all request delay.** Reading the 17.7 MB GLB from the disk cache takes 0.20–0.24 s. The fetch that delivers it is issued 1.7–1.9 s after the first editable frame. On a cold load the same fetch is issued 0.1–0.2 s after it.
2. **Three `/api/assets/` entries per load.** Two start at about 1.0–1.1 s, and the third, the one that finishes last, at 2.4–3.4 s. On a cold load the later two join the first's in-flight cache entry: the TCP proxy still counts one transfer. This harness does not show which client code issues each request.

**Candidate follow-up** (separate issue and owner decision; not made here). Issue the GLB fetch once, at the first request.
- *Acceptance:* on this harness, warm "requested after first editable" is ≤ 200 ms (today 1.7–1.9 s), and there is one `/api/assets/` entry per GLB per load.
- *First step:* instrument which component issues the later request.

#157 remains measurement-only. Device rows (#147) are still required.

## 2026-12-09 (fourth record): dated baseline at `8e5c8cb`, with the device-operator packet

This record was taken as the baseline for the [device-operator packet](../devices/operator-packet.md) (#147). Like the earlier records, it is **desktop Chromium 158.0.8127.88 on SwiftShader, local Wrangler, `constrained-4g`, 3 samples, not a phone measurement**.
- **Code under test:** the app code of main `8e5c8cb`. The report names `f14a3e4`: that commit differs from `8e5c8cb` only in the packet's own docs, scripts and tests.
- **Run:** 0 page errors.
- **Fixture:** unchanged. Venue `8d4c283c…c2a9`, large asset `49d6ae48…868b`.
- **Raw report:** [`2026-12-09-baseline-8e5c8cb-desktop-constrained-4g.json`](2026-12-09-baseline-8e5c8cb-desktop-constrained-4g.json).

| Route | Load | Wire bytes (median) | First editable frame (median, range) | Large asset visible (median) | Peak JS heap |
| --- | --- | --- | --- | --- | --- |
| Landing | cold / warm | 454.4 kB / 6.1 kB | n/a | n/a | 7.62 / 11.33 MB |
| Projects | cold / warm | 451.0 kB / 2.7 kB | n/a | n/a | 7.68 / 11.57 MB |
| Studio · venue | cold | 1.05 MB | 3,330 ms (2,989–3,394) | n/a | 36.32 MB |
| Studio · venue | warm | 12.8 kB | 2,088 ms (2,008–2,165) | n/a | 58.86 MB |
| Studio · large asset | cold | 18.70 MB | 2,345 ms (2,279–2,520) | 18,981 ms | 22.82 MB |
| Studio · large asset | warm | 8.3 kB | 1,446 ms (1,390–1,478) | 4,539 ms | 27.14 MB |

Orbit: venue p50 33 ms and p95 33 ms; large asset p50 50 ms and p95 83 ms. Resume after a 5 s freeze: next frame within 43 ms or less, and the frozen edit visible within 100 ms or less.

**Compared with the first record (`d76bc09`), as observations only:**
- Studio's cold JS grew from 864.2 kB to 887.4 kB on the wire; cold venue wire went from 1.02 MB to 1.05 MB. This is still inside the draft ≤ 1.1 MB.
- Warm loads still **revalidate** every hashed JS, CSS and font file: 304 on every sample, `public, max-age=0, must-revalidate`.
- On warm loads, the GLB fetch that delivers is still issued about 2.2 s after the first editable frame (2,211 ms in sample 1). On cold loads it is issued 168 ms after.
- Both behaviours are unchanged. Their follow-ups stay with their owners (#281 for the GLB read).

The packet's own desktop validation (3 cold + 5 warm through the same kind of wire counter, plus emulated phone and tablet layouts) is in [operator-packet.md §13](../devices/operator-packet.md#13-desktop-validation-of-this-packet).

## 2026-12-21 · Field viewport before/after

Measured the same 208-object venue against a local production build at
390 × 844, emulated touch and DPR 3, unthrottled loopback. Browser was headless
Chromium 159.0.8154.6 with ANGLE SwiftShader. Canonical main `b0e4b448` supplied
the baseline application. The measurement harness was the only changed file for
that baseline. Optimized application source was `48f5bd96`.

```sh
ROUTE_MEASUREMENTS=1 ROUTE_FIELD=1 ROUTE_SAMPLES=3 ROUTE_PROFILE=unthrottled \
  npx playwright test tests/e2e/route-measurements.spec.ts --trace off
```

Each cold/warm row is the median of three paired loads. First editable
includes Playwright interaction overhead and records the first observed frame
after Select, choosing Stage and observing its enabled Dimensions action.
The wire counter includes HTTP and WebSocket bytes. Memory is sampled CDP JS
heap. The orbit and background rows are single observations per build.

| Field venue metric | Canonical main | Optimized |
| --- | ---: | ---: |
| Cold wire bytes, both at first editable and settled | 1,072,515 | 1,026,049 |
| Warm wire bytes, both at first editable and settled | 10,989 | 11,207 |
| Cold JavaScript transfer (Resource Timing) | 951,064 B | 904,676 B |
| Cold first editable | 4,445 ms | 3,763 ms |
| Warm first editable | 4,750 ms | 3,517 ms |
| Cold peak JS heap | 30,686,352 B | 31,137,220 B |
| Warm peak JS heap | 56,682,468 B | 55,201,424 B |
| Orbit p50 / p95 | 50.0 / 66.6 ms | 33.3 / 33.4 ms |
| Frozen-tab update visible after resume | 1,005 ms | 657 ms |

In Field, the DPR cap drops from 2 to 1.5, so a high-DPR canvas draws about
56% as many backing pixels at the same CSS size. Assets and world colliders
load their decoder code on demand. The 46,466-byte cold reduction applies to
this primitive-only fixture. Scenes that request GLBs still fetch the decoder
chunks. A candidate repeat-run threshold for this exact fixture and profile is
1.05 MB on the cold wire. Time and heap samples are exploratory and show no
established memory reduction. Phone GPU memory, physical-device frame times and
real backgrounding remain unmeasured. The original desktop and heavy-asset
measurement modes remain available.

Synthetic application captures from the same source show the
[desktop Guided workspace](studio-field/guided-1440.png) and
[390 px Field workspace](studio-field/field-390.png). Generated using
`studio-guided.spec.ts` and `field-studio-design.spec.ts`.

## 2026-12-23 · Field venue on main, and with nine open pull requests

The same fixture and command as the 21 December entry. "Main" is `6a23bf2d`. "Combined" is a local merge of the heads of #876, #877, #891, #898, #901, #902, #903, #909 and #910 onto it, measured to see whether they cost anything together. Headless Chromium 158.0.8127.88 with SwiftShader, 390 × 844, DPR 3, unthrottled loopback, medians of three loads. **This is not phone evidence.**

| Field venue metric | Main | Combined |
| --- | ---: | ---: |
| Cold wire, first sample | 1,085,788 B | 1,092,616 B |
| Warm wire | 7.9 kB | 7.9 kB |
| Cold JavaScript transfer, first sample | 965,939 B | 968,971 B |
| Cold first editable | 5,137 ms | 4,824 ms |
| Warm first editable | 5,135 ms | 4,670 ms |
| Cold peak JS heap | 30.06 MB | 30.57 MB |
| Warm peak JS heap | 58.06 MB | 58.65 MB |
| Orbit p50 / p95 | 83 / 100 ms | 67 / 100 ms |
| Frozen-tab update visible after resume | 1,381 ms | 1,136 ms |

- The nine pull requests add about 7 kB cold (0.6%) and leave p95 unchanged. The time differences are within what separate runs on a shared machine vary by, so no speed-up is claimed.
- Main's cold wire is over the 1.05 MB threshold suggested on 21 December. It was 1,026,049 B then, so main has grown by about 60 kB in between. That needs its own look.
- Times are not comparable with the 21 December table: the machine and the browser version differ.

## 2026-12-27 · Main with and without the PDF writer at start, 208 and 500 objects

Main is `1c99ee59`. "PDF at start" is the same commit with #947's on-demand import turned back into a static one, built only for this comparison. Medians of five cold and five warm loads, headless Chromium with SwiftShader (software graphics), on a shared cloud machine. Field is 390 × 844, unthrottled. Studio is 1440 × 900 on emulated 9 Mbit/s with 170 ms. **None of this is phone, GPU or production evidence.** The 500-object hall is the 208-object venue filled with chairs; 500 is the most a scene can hold.

| Route | Cold transfer, main / PDF at start | Warm | First editable, cold | Peak JS heap, cold / warm (medians) | Long tasks, total / longest | Orbit p50 / p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Field, 208 | 1,040,994 / 1,223,388 B | 15.7 kB | 5,421 / 5,570 ms | 34.5 / 57.2 MB | 8,245 / 896 ms | 117 / 133 ms |
| Field, 500 | 1,040,361 / 1,222,784 B | 18.3 kB | 5,918 / 6,077 ms | 59.4 / 73.5 MB | 8,810 / 943 ms | 150 / 167 ms |
| Studio, 208 | 1,081,605 / 1,264,001 B | 21.0 kB | 3,941 / 4,157 ms | 38.1 / 69.3 MB | 6,985 / 1,162 ms | 67 / 83 ms |
| Studio, 500 | 1,087,967 / 1,270,408 B | 27.4 kB | 3,984 / 4,227 ms | 69.4 / 108.4 MB | 7,229 / 1,119 ms | 83 / 83 ms |
| Studio, 980,000-triangle GLB | 18.77 / 18.95 MB | 18.6 kB | 2,815 / 2,954 ms | 24.7 / 27.4 MB | 5,708 / 397 ms | 117 / 117 ms |

First contentful paint is 224 ms in Field and 960 ms in Studio. The first editable column is main / PDF at start; the other columns after transfer are main. Orbit is one sample per route, not a median.

- **#947's saving is real: about 182 kB on every Field and Studio route.** That is 14 to 15% of the transfer, or 1% where a large GLB loads too. Landing and Projects never loaded the PDF writer and don't change. The 918.6 kB it reported for Field was right for its own commit. Field is 1.041 MB now, because the code grew after it.
- **Where the growth came from.** Compressed code at Studio's start went from 796.7 kB (`83e1cd76`) to 922.8 kB (`fe546ba4`), gzip of the files in a production build of each; no raw record of that is kept. Most of it is about 40 small panels of 1 to 4 kB. Three parts are avoidable: the model reader (13.6 kB), which had become part of the start, pages that are not open (about 46 kB), and the database table definitions (10 kB). #1585 removes the first two.
- **Objects cost frames and memory, not transfer.** Going from 208 to 500 adds 26% to Field's p95 frame time and 25 MB of cold heap.
- **A PDF export after a failed download** works on the next press: `pdf-on-demand.spec.ts` blocks the file, checks the message, then exports.
- First editable is 139 to 243 ms earlier with #947 by median. The runs overlap in Field. In Studio they don't at 208 and 500 objects, but five runs on a shared machine are too few to claim a speed-up.

Raw reports: [Field](2026-12-27-field-main.json), [Studio](2026-12-27-desktop-main.json), [Field, PDF at start](2026-12-27-field-pdf-at-start.json), [Studio, PDF at start](2026-12-27-desktop-pdf-at-start.json).

```sh
ROUTE_MEASUREMENTS=1 ROUTE_SAMPLES=5 ROUTE_OBJECTS=500 npx playwright test route-measurements --trace off
```

## 2026-12-27 · How much of the window the scene gets

`tests/measurements/viewport-area.measure.ts` on main `fe546ba4`, and on #1581 at `d719ddea` for its column (a later version changes only the rows' own minimum height): the part of the scene that is on screen and not covered, as a share of the window. A new scene, nothing selected, emulated sizes.

| Window | Advanced | Advanced with #1581 | Guided | Field |
| --- | ---: | ---: | ---: | ---: |
| 320 × 568 | 36% | 36% | 46% | 58% |
| 568 × 320 | 33% | 33% | 27% | 36% |
| 390 × 844 | 31% | 31% | 58% | 72% |
| 844 × 390 | 37% | 37% | 28% | 50% |
| 430 × 932 | 28% | 28% | 60% | 75% |
| 932 × 430 | 36% | 40% | 33% | 54% |
| 768 × 1024 | 21% | 28% | 49% | 61% |
| 1024 × 768 | 9% | 9% | 60% | 59% |
| 834 × 1112 | 25% | 32% | 52% | 64% |
| 1112 × 834 | 10% | 14% | 64% | 62% |
| 1280 × 720 | 12% | 14% | 63% | 60% |
| 1280 × 800 | 11% | 16% | 66% | 62% |
| 1366 × 768 | 11% | 15% | 66% | 62% |
| 1440 × 900 | 14% | 19% | 70% | 66% |

Part of the scene is below the fold in Advanced at 568 × 320 (49% of it) and 320 × 568 (10%), and in Guided at 568 × 320 (8%). Elsewhere about 1% or less is cut off. [Raw values](2026-12-27-viewport-area.json).

```sh
npx playwright test -c playwright.measure.config.ts --trace off
```

## 2026-12-28 · Main, and with four panels loaded when they open

Main is `e3018d78`. "On demand" is `7028d6a6`: Export, the build sheet, the shot review and the sound controls download the first time they open. Same machine, method and fixtures as [27 December](#2026-12-27--main-with-and-without-the-pdf-writer-at-start-208-and-500-objects): medians of five loads, software graphics. **None of this is phone, GPU or production evidence.**

| Route | Cold transfer, main / on demand | Warm | First editable, cold, main / on demand | Peak JS heap on main, cold / warm | Long tasks on main, total / longest | Orbit p50 / p95 on main |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Field, 208 | 1,064,653 / 1,021,095 B | 22.9 / 21.3 kB | see the repeats below | 42.4 / 63.3 MB | 5,883 / 569 ms | 83 / 100 ms |
| Field, 500 | 1,067,253 / 1,023,693 B | 25.5 / 23.9 kB | 3,890 / 3,927 ms | 62.0 / 90.2 MB | 6,262 / 579 ms | 83 / 117 ms |
| Studio, 208 | 1,108,500 / 1,064,950 B | 28.2 / 26.6 kB | 3,572 / 3,639 ms | 62.4 / 77.8 MB | 2,882 / 906 ms | 50 / 67 ms |
| Studio, 500 | 1,114,869 / 1,071,310 B | 34.5 / 32.9 kB | 3,702 / 3,735 ms | 84.7 / 135.9 MB | 3,934 / 916 ms | 50 / 67 ms |
| Studio, 980,000-triangle GLB | 18.81 / 18.77 MB | 25.7 / 24.2 kB | 2,316 / 2,285 ms | 24.8 / 28.9 MB | 4,190 / 208 ms | 67 / 67 ms |

- **Main grew by 24 kB in Field and 27 kB in Studio since `1c99ee59`,** although #1585 took code out. Landing and Projects fell by 42 kB. The new code at Studio's start is mostly equipment (about 17 kB), the shot review (7 kB), walks and cues (about 10 kB) and sound (about 6 kB), gzip, shared out by source map.
- **Loading four panels on demand saves 43.6 kB (4%) on every Field and Studio start.** Bytes don't vary between runs, so this is certain.
- **It is not faster here, and may be slightly slower.** The first Field run looked 0.8 s slower, so both builds were run six more times, in both orders. Over 30 loads each, first editable went from 3,949 to 4,002 ms cold and from 3,849 to 4,017 ms warm. The ranges overlap almost entirely, and five of the six warm pairs were slower. No cause was found: it loads two files fewer, in the same way. Software drawing takes most of this time, so a phone has to settle it.
- **A panel that cannot download** says so, keeps the tab's work and opens on the next try: `panels-on-demand.spec.ts`.
- **Studio keeps more memory than on 27 December.** After a forced clean-up, with 208 objects at 1440 × 900, it holds 28.7 MB, against 23.7 MB on `1c99ee59` (four loads each, within 0.5 MB). Most of the rise is lamps: each is now drawn from seven or eight parts, and every part had its own material. Parts of one colour in a lamp now share one, which brings it to 26.9 MB. The rest of the higher peak in the table is garbage not yet collected. The table was measured before this change.
- The differences in time from 27 December are a different day on a shared machine, not an improvement.

Raw reports: main [Field](2026-12-28-field-main.json), [Studio](2026-12-28-desktop-main.json); on demand [Field](2026-12-28-field-panels-on-demand.json), [Studio](2026-12-28-desktop-panels-on-demand.json); [the repeats](2026-12-28-field-repeats.json).
