# Studio acceptance packet (#134, #135, #136, #138, #47, #158)

For the owner. Put together on 25 December 2026. It says what is ready to accept,
what only you can decide, and what nobody has tested yet. It closes nothing.

## The live site is not this product yet

The production Worker was last changed on **8 December 2026, 21:21 UTC** (Cloudflare
account record, read on 25 December). Nothing below is live. A release is the first step
for every issue here.

## What was tested

One combination of main `c6376331` and the seven open Studio pull requests: #915, #926,
#941, #951, #965, #972 and #973. #861, #917, #930, #950 and #966 are already in main.
Everything ran in a container, in Chromium with software rendering and synthetic data.
These are not GitHub CI results.

Heads: #915 `570f0339`, #926 `edfd876e`, #941 `989f420d`, #951 `c76c1bef`, #965 `d078e493`,
#972 `6b945f88`, #973 `04eff56a`.

| Suite | Result |
| --- | --- |
| Browser, all specs | 684 passed, 8 skipped, 0 failed (before the last commits of #926 and #972) |
| Browser, starting a scene and drafts, on the heads above | 30 passed |
| Worker | 3,053 passed |
| Client | 1,542 passed |
| Deployment scripts | 151 passed |
| CI scripts | 173 passed |
| Types, and preflight for the local target | Clean |

The last commit of #972 makes the Worker refuse a brief or reference image sent from a page
that shows another account. The last commit of #926 is about object names, and no screen uses
that code yet. The 8 skipped browser tests need model files or measurement runs that are
switched on separately; the route measurements below are one of them.

#941 and #951 took in main while the tests ran. The combined files are identical with the
heads above, so the results stand.

## Issue by issue

"Met" means met in software, by automated tests. The boxes on the issues are yours to tick.

| Issue | Listed criteria | Tests | Still needed |
| --- | --- | --- | --- |
| #134 Brief | All three met | `brief-draft-recovery`, `keyboard-brief-to-review`, `start-a-scene` | Your design review |
| #135 AV inspector | All three met | `av-inspector` (Worker and browser) | An installer's field review. Two setups side by side is a separate pull request, #755 |
| #136 Plan and journey rail | All three met | `experience-journey` specs, down to 320 px | Your design sign-off on #149 |
| #138 Review walkthrough | Both met | `review-journey`, `review-stop-submit`, `review-compare-submit`, `playback-review-pin` | Your design sign-off on #149; a real phone |
| #47 Experience work | Presets and packs met | `experience-presets`, `experience-preset-preview`, `experience-packs` | Your choice for the draw rating of a power point |
| #158 Site visit | The software flow passes; the criteria are about artboards | `site-visit` specs | You confirm the private artboards cover every state and size, and mark what needs a device |

## Scene creation and saving

| Question | Result |
| --- | --- |
| Is the brief kept with the scene? | Yes, and it can be read in Studio by its owner only. Hidden while the scene or its project is in Recently deleted |
| Can another account see or receive a draft? | No. Drafts are kept per account. A page that still shows account A cannot start a project, breakdown or scene, or add a reference image, in account B after another tab signs in as B |
| Two tabs | They share one draft and the last edit wins. The other tab says "Draft not kept · changed in another tab" and keeps its text on screen |
| Lost replies | Sending again finds the first scene. No second project, scene or charge |
| Empty scene | Opens in Plan |
| Height changes | The base stays where it is, for tilted objects too |
| Selection, camera, zoom | Kept across Connect, Projects, Back and Guided/Advanced |

Known gaps: a brief typed inside the New scene sheet is lost on reload, and reference
images do not go into an empty scene. Both are said in the interface or the pull request.
Images uploaded inside Studio do not have the account check yet: after such a switch, the
file would be stored in account B.

## Screen sizes

Guided, Field and Advanced at 320, 390, 768, 834, 1024 and 1440 px, both ways up, with text
at 100% and 200%: no sideways scrolling, no covered control and no axe violation (checked
at 320, 834 and 1440 px wide). Two faults were found this way and fixed: at 200% text on a
1024 px window the top bar covered the workspace chooser, and links in the closed side rail
could still take focus.

## Decision: how much of a phone screen the scene gets

Two numbers are in the tests. **Neither was approved by you.**

| Where | Test asks for | Measured at 390 × 844 | Measured at 844 × 390 |
| --- | --- | --- | --- |
| Field, nothing open | 60% of the screen height | 73% of the area | 51% of the area |
| Guided | 55% of the area, nothing over it | 58% | 28% |

- **A. Accept both for upright phones, and set no number for landscape.** Recommended: it
  is what the design does now, and in landscape the object list needs the width.
- **B. Also set a landscape number for Guided.** 40% or more means hiding the object list
  until it is asked for.
- **C. Drop the numbers** and judge by the screens.

At 200% text on a phone, Guided shows the object list first and the scene behind "Show
plan, 3D". That is on purpose.

## Assisted editing

The rules adapter (#926) calls no model, is not connected to any screen yet, and only
proposes. Separate evaluators scored it on two sealed sets that I have not opened.

| Set | Cases | Wrong edits | Right edits | Right questions | Correctly left alone |
| --- | --- | --- | --- | --- | --- |
| 1 (rules version 4) | 60 | 0 | 11 of 36 | 11 of 16 | 8 of 8 |
| 2 (rules version 5) | 80 | 0 | 16 of 37 | 8 of 17 | 26 of 26 |

It is careful, and it misses more than half of ordinary requests. The evaluators were
models, not designers. A code review later found wrong readings neither set had, such as
"move centre stage left"; those now ask, with tests, but were not scored again.

## Speed

`tests/e2e/route-measurements.spec.ts`, three cold and three warm loads each, one after the
other on the same machine: main `c6376331`, then the combination. Emulated 9 Mbit/s
connection, 1440 × 900, **software rendering. These are not phone or GPU numbers.**
Medians, except where a range is given.

| Studio | Main | Combination |
| --- | --- | --- |
| Scripts, cold load of a 208-object venue | 839 kB | 885 kB |
| First edit possible, cold | 3.1 s | 3.3 s |
| First edit possible, warm | 2.2 s | 2.2 s |
| Peak script memory | 37 to 39 MB | 43 to 44 MB |
| Orbit frame time, 95th percentile | 50 ms | 50 ms |
| 980,000-triangle model: first edit possible, cold | 2.4 s | 2.5 s |
| Same model: visible, cold | 19.1 s | 19.3 s |
| Same model: orbit frame time, 95th percentile | 100 ms | 117 ms |

The redesign adds about 46 kB of scripts and 5 MB of memory. The PDF writer that #947 took
out of the start is still out. Part of the saving from #947 (178 kB) is spent, not all.

## Not tested by anyone

- A real iPhone, Android phone, tablet with a pen, or desktop GPU (#147: `devices/operator-packet.md`, sections 15 and 16).
- A real on-screen keyboard or a spoken screen reader.
- A headset or AR device (#384, #385), rehearsal participants (#386), listening (#387), designers' scores (#416).

## Merge order

1. #915, #941, then #951.
2. #973, #926, #972. #972 and #973 meet in a few lines of `dashboard.tsx`; keep both sides.
3. #791, then #960, then #965. Their migrations are 0038, 0039 and 0040, and 0041.
   #943 comes after them and takes 0042 (it now contains #979). If #943 merges first, #960
   and #965 must be renumbered above it.

#965 and #972 both change `app-shell-nav.tsx`, `dashboard.tsx`, `worker/routes/scenes.ts`
and `scene-creation.ts`. The second to merge must also add the two "is it deleted?"
conditions, `liveScene('s.id')` and `liveProject('s.project_id')`, to `sceneBrief`.
Otherwise the brief of a deleted scene can still be read by its owner.
