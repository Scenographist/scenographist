# Release acceptance matrix, 28 December 2026

What is merged, what is live and what is proved, for the 32 issues of the production acceptance
pass, on main `5906cf26`. It closes nothing. Related pages: [how to release and go back](deployed-release-acceptance.md),
[owner walkthroughs](studio-acceptance-walkthroughs.md), [device packet](devices/operator-packet.md).

## What production serves

**Still the 8 December build. None of the fixes below are live.**

| Evidence | Read | Says |
| --- | --- | --- |
| Cloudflare account record of the Worker `scenographist-production` | 28 December, read-only | Last changed 8 December, 21:21:39 UTC. No other Scenographist Worker exists in the account |
| Front-end files on scenographist.com | 23 December | Identical to a build of `dcd087ef` |
| `/build.json` and `/api/release` | 23 December | No build ID; `/api/release` answers 401. Main answers both |

`dcd087ef` was committed at 21:40, after the Worker was last changed, so it cannot be the source.
The commit before it on main, `4489feba` (20:58), has the same client and Worker code and fits both facts.
The site itself was not opened on 27 or 28 December: this environment does not allow its address.

## Main is not ready to release

At `5906cf26` the type check fails in `shared/review-scene.ts`, and a review link cannot draw a scene
with a hoist or a cable. #1658 repairs both. Do not build a release from main before it is merged.

## The matrix

"Independently verified" means checked on the served build by someone other than the author.
Nothing can be in that column, or in "deployed but unverified", before a release.

| State | Issues |
| --- | --- |
| Merged, not deployed. Software criteria met by tests | #47, #134, #135 (closed), #136, #138, #151, #156, #353, #355, #358, #384, #385, #386, #387, #416, #417, #550, #551, #578, #836, #837, #841 |
| Merged in part, not deployed. Software still open or waiting for review | #5, #157, #549, #553, #554, #555, #556 |
| Deployed but unverified | None |
| Independently verified on production | None |
| Not software | #6 (issue text), #147 (devices), #158 (artboards) |

### What each issue still needs

| Issue | Last fix on main | Open software | Needs a person, a device or a release |
| --- | --- | --- | --- |
| #5 Studio | #891, #918, #966, #1581, #1644 | Advanced gives the scene 9 to 40% of the window | Owner: sizes to aim for |
| #6 Brief to breakdown | #972 | None in the free, manual route | Owner: apply the proposed issue text; hosted breakdown stays off |
| #47 Experience work | #759 | None | Owner: what a power point states |
| #134 Brief | #707, #972 (#972 is not in `a182cc46`) | None | Owner: design sign-off |
| #135 AV inspector | #755 | None. Closed 27 December | An installer's field review |
| #136 Journey rail | #973 | None | Owner: design sign-off |
| #138 Review walkthrough | #753 | None | Owner: design sign-off. A real phone |
| #147 Devices | #912 | None | Every device row |
| #151 Draw by touch | #164, #194, #909 | None | Release. A phone and a pen: rows P3 to P6 |
| #156 Field | #891 | None. The scene keeps 60 to 80% of the height at all 14 sizes, in landscape too | Release |
| #157 Performance | #947, #1564, #1585, #1621 | #1662: Export and three more panels load when they open, 43.6 kB less at each start | Phone rows, then budgets |
| #158 One site visit | #540 | None | Owner: confirm the artboards |
| #353 First project | #901. #965 came later and improves it; acceptance does not need it | None | Release |
| #355 Account and storage | #910, #958 | None | Release |
| #358 Draw and Voice names | #396, #795 | None | Release. A screen reader: rows P8 to P10 |
| #384 VR review | #930 | None | A named headset |
| #385 AR on site | #407, #435, #1576 | None. It opens from a frozen review | A named AR device and two surveyed marks |
| #386 Rehearsal | #432, #753 | None | People to rehearse |
| #387 Soundscape | #1506 | None. Room acoustics are not modelled, and nothing claims they are | A listening pass |
| #416 Alternative layouts | #736 | None | Designers judging usefulness |
| #417 Doorway sound | #428, #737 | None. The preview stays hidden until the listening pass on #387 | A sound designer |
| #549 Workflow catalogue | #713 | Runs are not stored, so reopening one on a retired version cannot be shown. #1634 is to store a request's plan and steps; a second store would need its own migration number | People comparing search methods |
| #550 Guides and support | #713, #876, #919 | None found | Release. A learner |
| #551 Reference regions | #816, #940, #1538, #1575 | None known | None |
| #553 Typed proposals | #926 | #1565 reads more requests. It waits for #1535. Both are in review | An approved model, if one is wanted (#394) |
| #554 Units and directions | #861, #941 | French and Turkish requests are not read; numbers and units are. The reader they belong in is #1535 | Native readers |
| #555 Scoring | #809 | #1565 has the new sealed results | A scorer who did not write the cases |
| #556 Conflicts | #951, #973, #1577, #1626, #1642 | #1661: tilted sizes, and a result for each value checked | A practitioner's review |
| #578 Audience journey | #871 | None: the criterion asks for a camera or an object path, and a camera path can be previewed. An object's cannot | A consented exercise |
| #836 Brief and size rules | #903 | None | Release |
| #837 Control names | #898 | None | Release. A screen reader: row P11 |
| #841 Object counts | #902 | None | Release. Owner: are failed and cancelled jobs charged? |

## The pull requests that were to be reviewed

All are merged: #861, #891, #912, #917, #918, #921, #924, #926, #940, #941, #947, #949, #950, #951, #958, #959 and #965.
None is in the served build.

**#959, the stored picture in "From image".** It resolves the finding, and it is not a dismissal. The page
used to show the chosen local file; it now shows the uploaded copy.

| Question | Answer |
| --- | --- |
| Does CodeQL still report it? | The run on `b9ddd22f`, the head of #891, passed with no new alerts. #891 contains #959, whose own head (`cdec9ffe`) had no CodeQL run. The alert list itself cannot be read from here |
| Can another account open the picture? | No. `/api/assets/` answers 403 to others and 401 when signed out |
| Can unchecked content be shown? | Type and signature are checked before anything is stored. A malware scan is built but switched off (`FILE_SCANNING`, [file intake](file-intake.md)), so no file is scanned today |
| Can a browser treat it as a page, or keep it? | No. `nosniff`, a restrictive content policy, and `private, no-cache` |

## Getting around Studio: which test covers what

| Case | Test |
| --- | --- |
| Connect and Projects return to the same scene, object and view | `shell-return`, `kept-selection`, `studio-kept` |
| Session ends while elsewhere, then Back and reload | `studio-session-return` (new) |
| Session ends with an edit waiting | `studio-unsaved-edits` |
| Deleted scene | `shell-return`, `recently-deleted` |
| Remembered choices belong to one account | `settings-account-storage`, `account-check-failed` |
| Late replies | `command-field`, `brief-draft-recovery`, `creation-recovery` |
| Offline and interrupted saves | `studio-unsaved-edits`, `files-upload` |
| Scene stays visible at every size | `studio-visible-canvas`, `tests/measurements/viewport-area.measure.ts` (measures, not in CI) |

Measurements of size, speed and memory: [route measurements](measurements/route-measurements.md).

## For the owner

1. **Release.** Eleven issues wait for one: #151, #156, #353, #355, #358, #550, #836, #837 and #841 directly,
   #134 and #138 for their walkthroughs. #1483 recommends `a182cc46` first, then main, because main cannot
   be rolled back past its Durable Object migration `v3`. #965 and #972 arrive with the second release.
2. **How much of the window the scene gets.** Field upright is 58 to 75%, and Guided on a desktop is 60 to 70%.
   Recommended: keep the numbers in the tests (Field 60% of the height, Guided 60% of the area at 1440 × 900 and
   55% at 390 × 844) and no separate one for landscape. An upright tablet gets about half in Guided. Advanced needs its own target; 9 to 14% on a laptop is low for a scene editor.
3. **Artboards (#158, #149).** Confirm there is one for each state in [design-flow-acceptance.md](design-flow-acceptance.md).
4. **A GLB from the original provider.** No unchanged file with proof of where it came from is available, so
   that check is not done. It needs the file, its source and its licence. Tests use generated models.
5. **Devices.** None was available, and nothing here counts as a device run.

| Device | Run | For |
| --- | --- | --- |
| Desktop with a named GPU | [Packet](devices/operator-packet.md) section 15, desktop | #147, #157 |
| iPhone and a mid-range Android phone | Section 15, then rows P1 to P7 | #147, #151, #156, #157 |
| Tablet with a pen | Section 15, then P3 to P5 | #147, #151 |
| Screen reader (VoiceOver, TalkBack or NVDA) | Section 9, then P8 to P11 | #147, #358, #837 |
| Headset | [XR packet](devices/xr-operator-packet.md), headset run | #384 |
| AR phone or tablet, two surveyed marks and a checkpoint | XR packet, AR run | #385 |

The record checkers pass their 32 tests. The packet's measuring steps were rehearsed in desktop Chromium on
27 December, on `fe546ba4`. The records are not kept in the repository; the run shows the packet works, not a device.
