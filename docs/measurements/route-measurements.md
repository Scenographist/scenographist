# Route measurements (#157)

`tests/e2e/route-measurements.spec.ts` is an opt-in observation harness, not a CI gate. It complements the #176 checklist. Run it against a local production build:

```sh
ROUTE_MEASUREMENTS=1 npx playwright test tests/e2e/route-measurements.spec.ts --trace off
node scripts/route-measurements-table.mjs test-results/route-measurements/<timestamp>.json
```

Optional settings:
- `ROUTE_SAMPLES` (default 3).
- `ROUTE_PROFILE`: `constrained-4g` (default) or `unthrottled`.
- `PLAYWRIGHT_CHROMIUM_EXECURecorded 2026-12-09T10:47:37.831Z · commit `d76bc09d5201` · chromium 158.0.8127.36 · ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)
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

Unsupported: GPU memory and whole-process memory: not exposed to the page or via these CDP domains; only the JS heap is reported. Real mobile radio behaviour: CDP throttling shapes loopback traffic only; it does not model packet loss or radio wake-up. OS-level backgrounding (tab discard, iOS page suspension): CDP freeze is the closest desktop emulation. Frame times reflect the reported renderer; a software renderer (SwiftShader) is not representative of phone GPUs._PATH`: needed when the installed Playwright browser does not match the project's Playwright.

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
