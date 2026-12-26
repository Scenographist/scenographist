# Studio acceptance walkthroughs (#134, #135, #136, #138, #47, #158)

What the owner does to accept each issue. The browser tests named here check the
same steps with synthetic data in Chromium. They do not replace a look at the
screens, a real phone, or production.

## Before you start

1. **Know the build.** Open `/build.json` and `/api/release` on the site you test, and
   note the commit. If `/build.json` is missing, the site is older than this work: use
   a local server, and write "local" in the record.
2. Use a synthetic project. Nothing below needs credits: do not press **Start
   breakdown** or any **Generate** button.
3. Do each walkthrough at 1440 × 900 and on a phone (or 390 × 844, recorded as
   emulated). Emulated results never count as device results (#147).

Record for each: date, build, device and browser, pass or fail per row, and one line
on anything that looked wrong. Keep private artboards and screenshots out of GitHub.

## #134 · The brief keeps every field

| # | Do | You should see |
| --- | --- | --- |
| 1 | On Scenes, choose a project, type a brief of 12 words or more, add two reference images. | Both references listed in the order you added them. |
| 2 | Open **Saved draft and experience details**. Fill in Audience, Dwell intent, Access requirements, Deliverables and Venue units. **Save draft**. | "Draft saved." |
| 3 | Close the browser. Open it again, choose the project, **Resume saved draft**. | Every field, both references, same order. |
| 4 | Change one word. In another tab, resume the same draft, change Audience and save. In the first tab, **Save draft**. | "A newer draft is available. Your current text is kept." Nothing is lost until you choose. |
| 5 | Repeat 1 to 3 with the keyboard only. | Focus is always visible; no step needs the mouse. |
| 6 | With all the optional fields empty, press Ctrl/⌘+Enter, then **Create empty scene**. | The scene opens. The optional fields were never asked for. |

Tests: `brief-draft-recovery`, `brief-draft-editor`, `keyboard-brief-to-review`, `saved-brief.test.tsx`.
**Left for you:** the visual sign-off of the First project screens.

## #135 · AV inspector

Use a scene with a screen 4 m wide, a projector lens, a viewer and an Experience plan.

| # | Do | You should see |
| --- | --- | --- |
| 1 | Commands (Ctrl/⌘+K) → **AV: open evidence inspector**. Choose the screen, lens and viewer. **Mark lens ratio missing**. | Throw distance: "Blocked: missing Lens throw ratio". No number. |
| 2 | Lens minimum ratio 1.5, maximum 2. | 6.000 m and 8.000 m (4 × 1.5 and 4 × 2). |
| 3 | Choose another lens. | Blocked again: a ratio is not carried from one lens to another. |
| 4 | Enter a ceiling height with a note that it is an estimate. | Its clearance is marked "assumed". |
| 5 | Look for the word "exact" on anything generated. | It is not there. |
| 6 | **Save AV setup**, reload. | The same choices and results. |

Tests: `av-inspector`, `av-inspector-comparison`, `experience-journey-av-reload`.
**Left for you:** an installer trying it on a real installation.

## #136 · Plan and journey

Use an Experience scene with at least four stops, one zone visited twice.

| # | Do | You should see |
| --- | --- | --- |
| 1 | Open the scene. | The plan first, the numbered journey beside it (below it on a phone). |
| 2 | Select a stop in the journey. | Its zone is selected on the plan. |
| 3 | Select a zone on the plan. | Its stop is selected. In a zone visited twice, the visit you were on stays selected. |
| 4 | On a stop, Alt+↓. | The stop moves down one place. Focus stays on it. |
| 5 | Ctrl/⌘+Z on the stop, then reload. | The first order is back, with each visit's cue, and still there after the reload. Undo itself does not survive one. |
| 6 | Open **Creative beat** on a stop with a cue, **Open cue in Rehearsal**. | Rehearsal opens on that stop and cue. |
| 7 | Preview an older take. | Selecting stops moves nothing in the take's picture, and nothing can be changed. |

Tests: `experience-journey*` (axe runs at 1440 and 390 px).
**Left for you:** the private design sign-off. The **3D camera** picker is not shown
yet, on purpose: see [Releasing camera links](experience-journey-interpretations.md#releasing-camera-links).

## #138 · Review walkthrough

| # | Do | You should see |
| --- | --- | --- |
| 1 | Save a take of the #136 scene. **Share** → **Comment and decide** → create the link. Open it in a private window. | The numbered stops, no sign-in. |
| 2 | Enter a name, go to stop two, comment. | The comment is on stop two. |
| 3 | Move something, save another take, share it. In the review, **Compare a revised take** and paste the second link. | The two takes, and your comment still at stop two of the revised one. |
| 4 | **Return to source take**. | You are back at the stop you left. |
| 5 | Turn the network off, post a comment, turn it on, **Retry**. | One comment, not two. |
| 6 | As the owner, revoke the link while the review is open. | The open page closes by itself shortly after ([review-links.md](review-links.md)). |

Tests: `review-journey`, `review-stop-submit`, `review-compare-submit`, `review-expiry`, `review-revoked-cache`.
**Left for you:** the visual sign-off, and one pass on a real phone with its keyboard and screen reader (#147).

## #47 · Exhibition and event work

| # | Do | You should see |
| --- | --- | --- |
| 1 | Create a blank scene from Studio. | No industry question. |
| 2 | Under **Experience / Exhibition planning**, choose **Event** and **Apply preset**. | The same scene, with a plan. No object changed. |
| 3 | Undo, redo, save and reopen a take. | The same objects and plan. |
| 4 | **Export** a handoff package and open its `experience` folder. | `stand-drawing.pdf`, `graphics-schedule.csv`, `power-av-schedule.csv` and the visitor route sheet, with the same names and sizes as the scene. |

Tests: `experience-presets`, `experience-preset-preview`, `export-sheet`.
**Left for you, one decision:** what a power point states in the power/AV schedule. Today
the row asks for a draw rating, which an outlet does not have.
(i) Keep it as an installation item with a note. (ii) Add a power point kind with its
own supply capacity, not counted as load. (iii) Add capacity to existing equipment.
(ii) is the clearest to read, but it changes the saved format and the schedule's columns.

## #158 · One site visit

| # | Do | You should see |
| --- | --- | --- |
| 1 | On a phone, add a photo to a project in Files. | The photo in that project. |
| 2 | Add another with the network off, then on. **Retry**. | One copy, in the project it was for, even if you changed project meanwhile. |
| 3 | Refuse the camera permission. | A reason, and choosing a file still works. |
| 4 | Open the photo in Draw, draw with a finger, turn the phone, Undo and Redo. | The stroke stays where you put it. |
| 5 | Save the markup, make a task from it. | Both show the project. |
| 6 | Save a take, share it, open the link. | The review is of the same scene and take. |

Repeat at 320, 390, 768 and 834 px wide and in phone landscape. Tests: `site-visit-handoff`, `files-upload`, `draw-pointers`, `draw-fit`.
**Left for you:** confirm that the private artboards cover each state in
[design-flow-acceptance.md](design-flow-acceptance.md), with claims that need a real device marked.

## Closing an issue

Close it when its rows pass on the released build and its "left for you" line is done.
If only a decision is missing, say so on the issue and leave it open.
