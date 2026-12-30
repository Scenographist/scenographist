# Free breakdown authoring

Refs #6, #362, #150. Manual rows and `explicit-lines/v1` are local deterministic
authoring, not a replacement model evaluation. Neither invokes a provider,
queues generation, reserves credits or changes the hosted-execution policy.

**Review brief · free** in New scene, on the Scenes page and with ⌘/Ctrl+Enter in
the brief opens the review (`review-step.tsx`, its rules in `brief-review.ts`). It
sends nothing and starts nothing. It shows what was given and what happens to each
part, and what is missing: a room size, a brief check that did not pass, or the
first listed line that cannot be read, with its number. Its main button is the
first that fits:

1. An unfinished list from these same words: **Open the parts list you started · free**.
   A list from other words is offered as **Open the unfinished parts list** beside
   **Start another list**; the tab keeps one list for each project, and says so.
2. Every line lists a part with its size: **Read the listed sizes · free**.
3. A model is available and the server gave its price: **Read the brief · {price}**.
   It is the only paid button, and without both there is none. A brief under 12
   words turns it off; length stops nothing else.
4. Otherwise **List the parts yourself · free**, which stays beside 2 and 3 too.

While the model's availability or its price is still being read, the main place of 3
is held with **Checking…**. The paid button never takes a place where the review
has shown a free one: if it comes after them, it stands below them all.

**Start blank** is always there. An empty size field can be filled in the review;
**Use 12.0 m** takes the size an empty field would give. **Use three-room recipe** is under
More options and fills an empty brief. A parts list needs all three room sizes or
none. A project's unfinished list opens by itself only for a project the person or
the entry chose, and only over an empty brief; otherwise the form offers **Open the
unfinished parts list**, which leaves the typed brief as it is. Manual starts an editable assumed 1 m placeholder;
its dimensions are not extracted from the brief. Stamped autosave and the one
step below remain shared. Existing saved brief
reference data is untouched. These free actions do not analyze or attach images;
project-owned reference upload/resolution remains the existing brief-draft/Files
contract, rather than a new admission interface.

## Parts and sizes

The parts list is one step (`parts-step.tsx`, its table in `parts-table.tsx`): the
parts, their sizes, the brief with its numbered phrases, the totals and **Open the
scene · free**. Period, mood, palette and performers are under Details. Below
1280 px each part is a card. It shows the name the scene gets. A name typed there,
or on the form, is given to the scene with a rename once it is made: the page
does not send it with the confirm yet, and the draft does not keep it over a reload.

**Where the size comes from** (`size-source.ts`) reads a row's optional
`assumedSize`, the assumed value of each size nobody gave:

| The row says | The column says |
|---|---|
| no `assumedSize` | Not recorded |
| a mark equal to the size | Assumed, with a button to keep it |
| no such mark, and the row's phrase states that size | From your words |
| no such mark otherwise | Set by you |

Nothing else is a reason to claim a source, so a draft from before the field reads
"Not recorded". The page marks the starting box of a list made by hand, and later
boxes in a draft that has marks; listed sizes come with none. **Open the scene**
carries the marks into the scene (`docs/scene-foundation.md`, Assumed sizes). The line beside the button
counts parts, never sizes or objects. Assumed sizes do not hold the button up.

Ctrl/Cmd+Enter works in every field. A size being typed is taken first, as if its
field was left. One that cannot be read stops the key, the button, Start blank and
Back to the brief, and gets the focus. The list is saved, then confirmed, and it
cannot be edited meanwhile. One press counts at a time. The tag beside a phrase that
is not in the brief reads "Not in your words"; it says nothing about the size.

A refused save is shown above the buttons, which stay in view except on a screen
under 500 px high. Until a save passes, the line at the top says the last edits are
not saved. A refused Close moves the focus to the refusal, which offers **Discard
unsaved edits and close**.

The explicit recipe has one row per line:

```
room: Entrance | set | 1 | 4m x 3m x 3m | painted plywood
Plinth | prop | 2 | 3ft x 1ft x 6 1/2in | birch plywood
```

Fields are name, type, quantity, width × depth × height and material. Each
length needs its own explicit unit. Shared length parsing converts to metres;
missing, negative, ambiguous and excessive dimensions/counts refuse the whole
recipe with a line number. No guessing or partial overwrites. `room:` adds a
stable line ID, UTF-16 source range and supplied dimension evidence to the
existing version-1 proposal. Room boxes are proxies with suggested layout, not
surveyed rooms, certified circulation or fabrication geometry. Manual proposals
can retain unresolved dimensions; unknown scale is not converted to a number.

The existing manual route gains an optional UUID requestId. The new deterministic
route accepts the same project/brief/discipline/fixedDimensions/requestId envelope
without rows/header/proposal. Both check project ownership and validate before
storing. Migration `0028_manual_breakdown_replay.sql` adds immutable creation
inputs and a unique owner/request key. Concurrent or lost-ack retries return the
same draft, including later edits. Changed inputs refuse with 409. Older callers
without a key retain their contract. Keys remain with the draft until it or its
project/owner is removed. The UI retains an uncertain original request under the
signed-in account and uses a 20-second acknowledgement deadline; reopening can
recover it. A definitive validation refusal keeps the editable brief.

The free response reports zero quoted credits and identifies `manual` or
`explicit-lines/v1`. Historical hosted estimates are not execution permission.
No hosted baseline, model quality, latency or licence approval is claimed.

Help and Commands expose versioned `workspace-tools/v4` purpose, inputs, outputs,
availability and cost guidance, plus the free sample (Harbour light, `docs/free-scene-creation.md`) and this
explicit three-room recipe. Opening Help, the sample or the recipe sends no
authoring/generation request. The recipe explicitly names a new project and does not choose #514's dashboard loading default.

## Evidence and integration

Versioned synthetic labels: `evals/breakdown/explicit-lines-v1.json`. Worker tests
pin metric/fractional conversions, missing scale/refusals, source ranges,
concurrent replay, edited-draft preservation, malformed/foreign input and a
configured AI binding receiving zero calls. Browser/CI results are recorded in
the B1 durable handoff; fixtures are not human or deployed-provider evidence.

This main-based PR is independent of #523's free project/scene operation. Both
edit NewSceneSheet, so the owner must preserve the two recovery states when
integrating them and rerun the first-scene and free-breakdown browser specs.
Neither PR chooses a design sign-off or #514 default. C1 retains admission/runtime
ownership; B4/A5 retain joined score acceptance. Rollback can leave the additive
columns/index in place; no production migration or deployment was performed.

## Fresh local verification (2026-12-15)

Base `9da55ea1624662706e2ef9ff31fec7003d32af68`, macOS arm64, Node22.23.4.

- `npm run check`: four TypeScript targets passed.
- `npm run test:client`: 948 passed, 17.41s. Existing unknown-quote numeric assertion remains unchanged; free copy says “free” separately.
- `npm run test:worker -- worker/test/free-breakdown.test.ts worker/test/breakdown-binding.test.ts worker/test/breakdown-references.test.ts worker/test/breakdown-proposal-persistence.test.ts worker/test/breakdown-stale-draft.test.ts worker/test/breakdown-model-list.test.ts`: 49 passed, 7.07s, local bindings guarded against live calls.
- `npm run test:deployment`: 120 passed, 5 existing optional Chromium smoke skips; no failures.
- `SCENOGRAPHIST_E2E_PORT=4480 npm run test:e2e -- tests/e2e/free-breakdown.spec.ts`: 3 passed, 33.0s. Real local manual edit/save/reopen/confirm at1440/390 despite unavailable hosted quote; Commands sample; dropped committed deterministic response recovered across sheet re-entry with the original draft ID; axe found zero WCAG2A/AA/2.1AA/2.2AA violations in that sample dialog.
- `npm run eval:breakdown`: existing authored/offline recordings, never a model result (output in local task log).
- `node --test scripts/study/score.test.mjs`: existing scorer passed; no designer recruited or result invented.

The first attempted browser tests queried a nonexistent draft-list route; the
final checks use actual create/replay response IDs and preserve all acceptance
assertions. Fixture cardinality is additionally pinned in Worker tests.

## Unavailable-assistance correction

The real capability inventory now gates assisted creation and retry. Disabled,
unconfigured, missing/unknown-contract and failed availability reads cannot
start automatically or expose a historical model quote as an available action.
Manual/explicit authoring and stored draft confirmation remain independent.
A refused initial entry returns to editable fields without creating a project
or a model run. Server execution policy and pricing gates are unchanged.

Existing recorded-model UI tests explicitly declare synthetic availability
alongside their already-intercepted model response; every original source/body/
retry/conflict assertion remains. This is fixture capability evidence, not a
real available model. The one optional-empty-fields test call in
brief-draft-recovery.spec.ts was coordinated with A1's active #522 file ownership.

Fresh final checks: all952client tests pass (18.71s), including four unavailable/
unknown/error capability controls; four TypeScript targets pass; all24affected
Chromium cases pass (2.7min), covering free manual/sample recovery, recorded
legacy proposal editing, quote refusal, confirmation recovery, project-owned
reference restart/retry, foreign/stale drafts and unchanged exact request bodies.
The actual free flow also asserts assisted creation is disabled. No production
model, quote, credit reservation or paid operation was executed.

Dashboard and New scene now share the capability check, so an unavailable
assistance path no longer advertises a historical numeric model estimate there.
A late availability reply cannot override an explicitly chosen manual draft.
The dedicated race regression passes. Final client count is953passed. The
existing opt-in synthetic study also passes (34.3s), retaining its strict schema,
price criterion and dry-run label: replacement pricing is recorded as blocked
and unrecognised (#6), so its would-be cohort outcome is not a pass. This is not
human evidence. The study can redo a successfully undone placed object to
continue later tasks on the same ID when #523 is composed.

Help opens through the existing Commands entry, without an extra button in the
fixed application header. The added header button caused the original enlarged
text Field rotation/touch test to fail: clean main passed, the earlier B1 head
failed all three local repetitions, and removing only that button restored all
three unchanged checks (40.2 s). All three free-authoring/Commands cases also
pass (34.4 s). No Field source, assertion, timeout or tolerance was changed.
