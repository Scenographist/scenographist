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
- **Confirming a dimension.** `confirmDimension` confirms an unresolved or suggested dimension once. A dimension that is already confirmed or supplied is left unchanged (`changed: false`).

## Not done here

- **Client UI.** There is no client UI for rooms, ambience or cues; S03 owns the sheet.
- **Layout.** Room placement does not yet change the shelf layout.
- **Model request.** Asking the model for rooms is an owner decision. It needs the model choice from `docs/assistance-models.md` and a replay of the recorded cases.
