# Studio first load without the PDF writer (#157)

23 December 2026. Before is main `74713d11`. After is `83e1cd76`, one change on top of it: `pdf-lib` loads when a PDF is made.

**Method:** `tests/e2e/route-measurements.spec.ts`, three samples per row, medians with ranges. Headless Chromium 158.0.8127.88 with SwiftShader against a local production build, one run at a time on one machine. **This is not phone evidence.**

| Cold load | Before | After |
| --- | ---: | ---: |
| Studio venue, desktop: bytes | 1.14 MB | 960.9 kB |
| Studio venue, desktop at 4G speed: first editable frame | 3,418 ms (3,387–3,725) | 3,211 ms (3,109–3,317) |
| Studio large asset, desktop at 4G speed: first editable frame | 2,573 ms (2,525–2,576) | 2,371 ms (2,352–2,474) |
| Field venue, 390 × 844: bytes | 1.10 MB | 918.6 kB |
| Field venue, no network limit: first editable frame | 4,190 ms (4,147–5,075) | 4,571 ms (4,316–4,842) |

- Every Studio cold load carries about 178 kB less JavaScript.
- At 4G speed the first editable frame is about 0.2 s sooner on both routes, and the ranges do not overlap. With no network limit the ranges overlap, so no time gain is claimed there.
- Warm loads, orbit frame times and memory show no clear change. Landing and Projects never loaded the writer.
- The first PDF in a session now downloads the writer, about 180 kB. Later ones use the cache.

## Where the growth came from

On 21 December (`48f5bd96`) the Field cold load was 1.03 MB. Building both commits and comparing the modules Studio loads at startup shows 71 kB more compressed code on main, spread over new panels. The largest are plan calibration, the scene outbox, sightline review, the fabrication check and the native and CAD editors. No single one stands out.

The PDF writer was already there on 21 December and was larger than all of that growth. Desktop Studio had passed the draft 1.1 MB limit; it is now under it. The panels still load at startup, so the size will keep growing with each new one.

## Raw reports

| | Desktop, 4G speed | Field, no network limit |
| --- | --- | --- |
| Before | [report](2026-12-23-pdf-on-demand-before-desktop-4g.json) | [report](2026-12-23-pdf-on-demand-before-field.json) |
| After | [report](2026-12-23-pdf-on-demand-after-desktop-4g.json) | [report](2026-12-23-pdf-on-demand-after-field.json) |

The after-Field report says `74713d11 (dirty)`: it ran just before the same source was committed as `83e1cd76`.
