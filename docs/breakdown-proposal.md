# Editable breakdown proposal (#6 M1)

A breakdown draft may carry a **proposal** beside its legacy rows. It holds suggested rooms, where each row goes, descriptive ambience and inert cue references. It never replaces the rows.

- **Code:** `shared/breakdown-proposal.ts`.
- **Storage:** `breakdowns.proposal`, added by migration `0023`.
- **Tests:** `worker/test/breakdown-proposal.test.ts`.

## Shape (version 1)

| Part | What it holds | Rules |
| --- | --- | --- |
| `rooms[]` | `id`, `label`, `width`, `depth`, `height`, `source` | IDs follow brief order and look like `room-foyer`, `room-bay-2`. The same brief always gives the same IDs, and a rename keeps the ID. |
| dimension | `value` (metres or null), `basis`, `source` | `basis` is one of: `supplied`, the number is stated in metres in the room's own brief text, and the text's range is recorded; `suggested`, the model's guess; `confirmed`, the designer set it; `unresolved`, which is null and never filled in. |
| `objects[]` | `row` (legacy row index), `roomId` or null | An unknown room name from the model leaves the row unplaced. |
| `ambience[]` | `roomId` or null, `descriptors`, `note` | Words for people only. There are no levels, colours or tracks. |
| `cues[]` | `roomId` or null, `label`, `cueId` or null | `cueId` uses S09's score ID shape (T1, #380). No track, change or time is created; the score stays the only place playback lives. |

Source ranges are UTF-16 offsets into the brief, the same as `String.indexOf`. A range past the end of the brief, or one that splits a surrogate pair, is a problem.

## Where it is checked

- **Model output.** An optional `proposal` is accepted next to `header`, `rows` and `missing`. A response without one is the legacy shape and is stored with `proposal: null`. A proposal that does not parse is a model fault (502), like invalid rows. The request sent to Workers AI is unchanged, so no live model is asked for rooms yet.
- **PATCH.** `proposal` replaces the stored one only if every room and row reference resolves. Otherwise it returns 422 and lists the problems.
- **Rows edit.** An edit to `rows` alone can leave the stored proposal pointing at a removed row. The proposal is kept and listed in `proposalIssues` on every read.
- **Confirm (preview and build).** Confirm is refused with 422 while `proposalIssues` is not empty. The claim also compares the stored proposal, so a concurrent proposal edit is caught like a rows edit.
- **Take 1.** A built scene starts with Take 1, saved after the breakdown is marked confirmed, so its first command can be undone. If the take cannot be saved, the scene stays. Repeating or recovering the confirm saves the take, as long as the scene has not been edited (`ensureFirstTake`).
- **Assumed sizes.** The build writes the rows' assumed sizes with the objects, in one change, so a lost answer or a recovery never leaves a scene without them (`docs/scene-foundation.md`, Assumed sizes). A rooms proposal gives the scene no mark. An optional `title` names the scene.
- **Confirming a dimension.** `confirmDimension` confirms an unresolved or suggested dimension once. A dimension that is already confirmed or supplied is left unchanged (`changed: false`).

- **Manual draft.** `POST /api/breakdowns/manual` takes `{projectId, brief, discipline, fixedDimensions?, header?, rows, proposal?}`. It stores a draft with `modelId: "manual"` and `quotedCredits: 0`, and calls no model and no binding. Rows and the proposal pass the same checks as a model's (`normalizeBreakdownRows`, `proposalIssues`); a refused body stores nothing. The draft is then edited and confirmed like any other. This is the server half of the 2026-12-12 #6 milestone (manual input with zero hosted inference).

## Persistence evidence (`worker/test/breakdown-proposal-persistence.test.ts`)

- A draft whose `proposal` is NULL (the state migration 0023 leaves an older row in) reopens, takes a header edit, and accepts a hand-written proposal.
- Optional fields survive reload and unrelated header and rows edits: unplaced objects, rooms without source text, a cue with an S09 cue id, and an empty ambience note.
- An operation-like field in a proposal edit is refused (strict schema, 400) and nothing is written. Confirm commits only the rows' `add` operations; rooms, ambience and cues never become scene objects.
- A supplied dimension whose value no longer matches its cited brief text, or whose source runs past the brief, is refused (422). The designer's own value is stored as `confirmed`.
- A missing source dimension stays `unresolved` through edit, confirm and reload. A `supplied` value without source text is refused.
- A confirm retried after a lost acknowledgement returns the same scene and object ids when a proposal is stored.
- After an accepted edit, a later invalid edit (422) and a stale one (409) leave the accepted edit and its stamp in place.
- Provenance read back: brief-backed rows carry their source; an unbacked phrase is dropped and the row marked `assumed`. Dimensions read `supplied`, `suggested` or `unresolved` the same way for a manual and a generated draft; `modelId` says which.

## Not done here

- **Client UI.** There is no client UI for rooms, ambience, cues or the manual draft; S03 owns the sheet. Provenance is therefore checked in what the API returns, not in a browser.
- **Layout.** Room placement does not yet change the shelf layout.
- **Model request.** Asking the model for rooms is an owner decision. It needs the model choice from `docs/assistance-models.md` and a replay of the recorded cases.
