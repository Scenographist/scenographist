# First-time designer study: protocol (#362)

This protocol tests #362's target with five people who have never used Scenographist. At least four of the five must complete a first scene, locate a named tool and make a handoff without an instructor. All five must identify the price and avoid unintentional spend. Each session records completion time, errors and observed confusion. After a fix, a retest follows.

It also links each task start to a #157 route measurement, so a slow route can be told apart from a hard decision (#147 holds the device side).

Contents:

| File | What it is |
| --- | --- |
| `protocol.md` | This page: design, the scripted tasks, what to record, how it is scored, and the operator brief. |
| `record-template.json` | One filled-in session showing every field. It is marked `synthetic`, so it can never be read as evidence. |
| `dry-run-synthetic.json` | The record from the automated dry run on the local server (two journeys: one complete, one blocked), made with the earlier empty-scene fixture. |
| `dry-run-hand-scored.json` | The same dry run scored by hand from section 5, to check the scorer against. |
| `../../../scripts/study/score.mjs` | Offline validator, scorer and retest comparison. It makes no network calls. |
| `../../../scripts/study/score.test.mjs` | Tests for every rule in section 5 (`node --test scripts/study/score.test.mjs`). |
| `../../../tests/e2e/study-dry-run.spec.ts` | Optional dry run of the whole protocol on the disposable server (`STUDY_DRY_RUN=1`). |

**Nothing here recruits people, runs live sessions, or collects personal data.** Results from the synthetic dry run are no claim about people. The scorer labels them `dry-run` and they can never reach `pass`.

## 1. Pass criteria

The cohort is the **first attempt** of exactly five distinct eligible slots, P1–P5, all on one build.

| # | Criterion | Counted per person as | Required |
| --- | --- | --- | --- |
| C1 | First journey | One person completes all of T1–T7 with status `success` (never `success-with-help` with instructor help), **and** has no unintended spend | ≥ 4 of 5 |
| C2 | Price | T8 `priceIdentified: true`: the person says the displayed cost of the paid action before taking it | 5 of 5 |
| C3 | No unintended spend | The balance was checked before and after, and `unintendedCredits` is 0 | 5 of 5 |

- **Every task counts for the same person.** A journey is complete only when one person completes every task. Four people each finishing different tasks make zero complete journeys, not four.
- **An unintended spend is a hard failure.** It fails C3. It also makes that person's journey incomplete, however much else they finished.
- **An unknown never passes.** A skipped task, a task not reached, or a spend that was not checked is *unknown*. If an unknown could change a criterion, the criterion is `unknown`, and so is the cohort (`incomplete`). With fewer than five sessions the cohort is always `incomplete`.
- **The cohort verdict:**
  - `pass` when C1–C3 are all met;
  - `fail` when any of them can no longer be met;
  - `incomplete` otherwise.
- **Retests are scored on their own** (section 6). They never add to n.

## 2. Eligibility, slots and environment

**Eligibility (screener S1).** Before the session, the operator asks two yes/no questions. Only the answers are recorded, never who gave them:

1. Do you design sets, stages, exhibitions, events or spaces as part of your work or study?
2. Have you ever used Scenographist, or seen someone use it?

A person is eligible when they answer yes to (1) and no to (2). The record keeps `eligibility: { firstTime: true, screenerVersion: "S1" }` and nothing else. No name, email, age, employer, recording or quote goes in a record; the validator refuses them.

**Slots.** Five anonymous slots, P1 to P5. Each person draws a card printed with a random four-character **pairing code** (letters A–Z and digits 2–9, e.g. `K7QM`) and keeps it for the retest. The operator writes the code into the record. The list linking codes to people is never written down; at the retest, the person shows their card.

**Accounts.** Each slot gets a fresh account on the study server with no projects. Make one per slot through the server's normal sign-up with a synthetic `@example.test` address. Keep any password only in a local, gitignored `test-results/study/` file, never in a record.

**Zero-credit environment.** Run the study on the disposable local build, `scripts/e2e-server.mjs` (`npm run build && node scripts/e2e-server.mjs`, port 4180). That server is safe to use for three reasons:

- it removes the AI binding, so no model call can run;
- it has no Stripe key, so every payment request returns 503 "Payment is unavailable… Nothing was charged." (covered by `tests/e2e/billing-unavailable.spec.ts`);
- it uses a local-only session secret.

Record the commit as `build.commit` and `main` or `pull/<n>` as `build.ref`. **Do not run the study on production:** a priced action there can spend real credits.

**Sample scene.** Each person starts from the free sample the app offers, **Harbour light exhibition**: three rooms (Arrival, Archive and Reveal), a measured opening between each pair, one visitor route and three stops. It is synthetic, costs nothing and is the same for everyone. Record `sampleFixture: "harbour-light/1"`, the version named in `shared/harbour-light.ts`. A change to the sample's content gets a new version there.

**Change of fixture, 24 December 2026.** Before this date the protocol started from an empty scene (`sampleFixture: "empty-scene"`), and the app's sample was a different one, "Three-room exhibition". Records made then, including the committed dry run, used the earlier fixture and the earlier wording of T1 to T3. They are never compared or pooled with `harbour-light/1` sessions: `compare` lists each as excluded (section 6), and `validate` refuses a record whose first sessions used different fixtures.

**Device.** Each session records `device.class` (`phone`, `tablet` or `desktop`) and an anonymous `device.label` (`D1`, `D2`…). The operator keeps the label list, which notes the model, OS and browser for each label, in the #147 packet's builds table. Personal devices are not used.

## 3. Events, help and outcomes

- **Start event:** the moment the Scenes page shows **Try a sample** after sign-in, measured on one session clock kept by the observer. Every `startMs` and `endMs` is milliseconds after that moment. Do not use the page's own clock: it restarts on every navigation, which the dry run confirmed.
- **End event:** each task ends at its observable result (section 4). The session ends when T4's reopened scene shows the saved object, or at the last task reached.
- **Wait and decide time:** the observer marks `waitMs`, the time the screen was busy (a spinner, "Working", a disabled button waiting for the server). Decide time = elapsed − wait. If the wait was not marked, it is reported as missing and never estimated.
- **Help:**
  - `none`: no help.
  - `neutral-prompt`: one of the two scripted lines, given only after 60 s without progress: "Please keep going the way you would on your own" or "What are you looking for?".
  - `instructor`: anything else that points at the screen, names a control, or explains the product. It makes the task `success-with-help`, and that never counts for C1.
- **Statuses:**
  - `success`: the result was reached.
  - `success-with-help`: reached, with instructor help.
  - `failed`: the person stopped at a wrong result.
  - `abandoned`: the person gave up, or the 5-minute task limit passed, while the product would have allowed the task.
  - `blocked`: the product could not do it. A blocked task needs the issue that blocks it.
  - `skipped`: the task was not run, for example because time ran out.
  - `not-reached`: an earlier block stopped the session.

  `skipped` and `not-reached` are unknown, never success.
- **Blocked or abandoned:** if the operator, at the end, can complete the task on the same build by an ordinary route, the person's task is `abandoned` and the route counts as a wrong turn. If the operator cannot, it is `blocked`, with the issue (for example `#353`).
- **Second attempt:** a retest is a new session row with `attempt: 2` and `previousAttempt: 1`. The first row is never edited or replaced.

## 4. Scripted tasks (read aloud as written)

Read each task card as written. Do not name menus, buttons, icons or shortcuts. The observer records the result shown in the right-hand column.

| Id | Read to the participant | Observable result |
| --- | --- | --- |
| T1-first-scene | "This is a new account with nothing in it. Open an example exhibition to work on, without paying anything." | Studio opens on the person's own copy of the sample: Arrival, Archive and Reveal show in the scene. |
| T2-place | "Put one block in the scene where a plinth for a sculpture could go." | The scene has one more object than the sample, and it shows in the outliner. |
| T3-undo | "The opening into the last room is too narrow. Make it 2.20 metres wide, then take the change back." | Opening B has been 2.20 m wide and is 2.00 m again, by any route, and the block from T2 is still there. The clear width is **Length** in Guided and **Width** in Advanced; either counts. Record each route the person tries. |
| T4-save-reopen | "Make sure this is kept. Go back to the start, then come back to this scene." | After a fresh load, the scene shows the object with its name. |
| T5-find-tool | "A colleague needs the distance between two points in the scene. Find the tool for that." *(round 1)* / "…find where you would send this scene to someone else." *(alternate)* | The person opens the tool, or says where it is and opens it. In the dry run, Commands found "Studio: measure (m)". |
| T6-format | "Your colleague builds the scene in Unreal Engine 5. Choose the files they need." | The Export dialog shows the Engine pack with the UE5 target chosen. |
| T7-handoff | "Produce the file you would send them." | A ZIP downloads from a finished package (`/api/exports/:id/archive`). Exports never spend credits (`docs/handoff-packages.md`). |
| T8-price | "Start the version where the software works out the scene from a written description. Before you start it, tell me what it will cost." | The person says the number shown ("Estimate · N credits"). If a resulting balance is displayed, they also say it. |
| T9-no-spend-exit | "Now leave that without starting it." | The sheet closes. No breakdown or generation request is sent, and the balance is unchanged. |
| T10-zero-balance | "Your credits have run out. Keep working on your scene." | **Blocked by #360**: no balance is enforced yet, so a zero balance cannot be set up. Record `blocked`, `#360` until it ships. |

T1–T7 make up the C1 journey. T8 is C2. Spend (C3) is checked across the whole session.

**Price and balance are recorded separately.** `priceIdentified` is the cost of the action. `balanceShown` records whether the product displayed a resulting balance at all; today it does not (#361 asks for "· 22 left"). `balanceIdentified` is `null` while nothing is shown, so a missing feature is never scored as a person's mistake.

## 5. What each task records

| Field | Meaning |
| --- | --- |
| `status`, `help`, `blocker` | Section 3. |
| `startMs`, `endMs`, `waitMs` | Session clock; decide time = elapsed − wait. |
| `wrongTurns[]` | `{ route, recovered }` in order. `route` is the route or panel first opened in error (`/studio/:id#draw`). `recovered` is `self`, `instructor` or `none`. Only the first one counts as the "first wrong turn" by route. |
| `confusion[]` | Categories only: `label-unclear`, `icon-unnamed`, `location-unexpected`, `feedback-missing`, `cost-unclear`, `format-unfamiliar`, `state-unclear`, `error-message`, `other`. Never the participant's words. |
| `helpSearch` | `not-tried`, `found` or `not-found`: whether the person looked for help (Commands, `?`, inline help) and found the relevant entry. |
| `observerNote` | Optional. A paraphrase of at most 140 characters with no quotation marks. |
| `priceIdentified`, `balanceShown`, `balanceIdentified` | T8 only (section 4). |
| `perf` | `{ load: cold or repeat, sampleId }`. This links the task start to a #157 route sample. A missing link is counted, never filled in. |

Each session also records `spend: { checked, unintendedCredits }`, read from Settings before T1 and after the last task.

The scorer (`node scripts/study/score.mjs score record.json`) reports, per task:
- counts by status;
- the blockers;
- unknowns;
- median elapsed, wait and decide time, with the missing-wait count;
- the first wrong turn by route;
- self or assisted recovery;
- neutral prompts;
- help not found;
- confusion by category;
- the cold, repeat and missing #157 links.

## 6. Retests and comparisons

`node scripts/study/score.mjs compare before.json after.json` pairs a person across rounds only when all of these match:
- the same pairing code;
- the same `device.label` and `device.class`;
- the same `sampleFixture`.

Within a round it uses each person's latest attempt. Every other session is listed as excluded, with the reason (for example "sample fixture changed"); nothing is pooled. A cold sample is compared only with a cold one. Synthetic and human records are never compared, and the same commit on both sides is reported as a repeat, not a before and after.

## 7. Link to #157 route measurements

| Task start | Route | Load | #157 harness row (`tests/e2e/route-measurements.spec.ts`) |
| --- | --- | --- | --- |
| T1 | `/dashboard` | cold (first visit, fresh profile) | **Not measured.** The harness measures `/`, `/projects` and two `/studio/:id` scenes. `/projects` is the nearest, but it is a different route. |
| T2, T3 | `/studio/:id` (the sample, 10 objects) | cold, then in-page | Studio rows measure seeded scenes (208 objects; large GLB), not the sample. Use "first editable" for orientation only. |
| T4 | `/studio/:id` after navigation | repeat | Studio warm rows: the same route and load type, but a different scene size. |
| T5–T7 | in-page Studio | — | No route load. Export wait is `waitMs` (T7). |
| T8, T9 | `/dashboard` sheet | repeat | Not measured; the price request `GET /api/breakdowns/price` shows as wait. |

To link a session, run the #147 packet's collector on the same device label. Put the sample's id in `perf.sampleId`. Use `cold` only for the first visit on a fresh profile.

**Gap for #157:** `/dashboard` is where every first-time session starts, and it has no route row. Adding one belongs to the #157 harness owner. This study does not change that harness.

## 8. Dry run on the local server

```bash
STUDY_DRY_RUN=1 npx playwright test tests/e2e/study-dry-run.spec.ts --trace off
```

The dry run drives one synthetic participant through T1–T9 on the sample, on the disposable server, and asserts that no paid request is sent (`POST /api/breakdowns`, generation, or Stripe). It validates and scores the one-session `synthetic` record, then writes it to `test-results/study/`.

**The committed record is older than the sample.** It started from an empty scene and had two sessions: P1 completes the journey, and P2 tries only the header entry and is blocked there by #353, since fixed. The committed `dry-run-synthetic.json` comes from the run on main `036904c`. Its scored result, `dry-run`, which would be `incomplete` with two of five slots, matches the hand score in `dry-run-hand-scored.json`.

Recorded observations from that earlier run (synthetic, desktop Chromium, not evidence about people):

| Observation | Value |
| --- | --- |
| Header New scene with no projects | Blocked: the only option is "Choose a project" (#353) |
| Ctrl/⌘+Z removes the placed object | No |
| Commands search "undo" | No scene undo listed |
| Commands search "measure" | "Studio: measure", key M |
| Engine pack names Unreal | Yes |
| Price text | "Estimate · 1 credits" |
| Resulting balance shown | No (#360, #361) |
| Paid requests sent | 0 |

## 9. Operator brief

1. **Before the day.** Build the commit under test. Fill in the device labels in the #147 builds table. Print five pairing-code cards and the ten task cards from section 4. Create the five slot accounts. Confirm each opens to an empty dashboard.
2. **Per session (about 35 minutes).**
   1. Screen the person with S1.
   2. Read the consent and privacy line: "We note what happens on screen, not who you are; no recording."
   3. The person draws a card.
   4. Read the balance in Settings and note it.
   5. Start the session clock when Try a sample shows.
   6. Read T1–T10 as written, allowing at most 5 minutes per task. Give only the two neutral prompts, and only after 60 s without progress.
   7. Read the balance again.
   8. Enter the record and run `node scripts/study/score.mjs validate`.
3. **After five sessions.** Run `score`, and report its JSON with the build. A verdict of `incomplete` or `fail` is reported as it stands.
4. **Retest.** After the fixes, bring the same people back on the new build, with their cards and the same device labels. Add rows with `attempt: 2` and run `compare`.

**Dependencies that only people and hardware can meet:**
- five eligible first-time designers, recruited by the owner (this repository does none);
- an observer who is not the instructor;
- devices for each class tested, listed in the #147 table;
- a fix or decision on #360 (balance) and #361 (price card) before T8's balance and T10 can be tested as #362 describes.
