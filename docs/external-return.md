# Review offline external edits

Use the saved v1 publication manifest and its independently trusted digest as **Sent**. Supply the latest same-scene snapshot as **Current**. A return document uses `scenographist.external-return/1`, the sent digest, the explicit `metres-y-up-right-xyz` frame and a list of observations keyed by source and occurrence ID. For the v1 publication those IDs are the same stable object ID. File names, renderer node indexes and display labels cannot resolve a lost identity. A visual-only return is available for reference and yields no editable changes.

A row can observe the display name, position in metres, XYZ rotation in degrees or an existing material ID. Unchanged and current-only values are reported separately from compatible external changes. Duplicate IDs, lost mapping, deleted palette entries, changed transforms on both sides, visual-only proxies and ambiguous inheritance are held. Omission and explicit deletion produce different reasons. Either kind of deletion needs a separate owner review. The tool never sends scene writes.

```sh
node --import tsx scripts/receiving/external-return-fixture.ts /tmp/return-case
python -I scripts/receiving/blender_external_return_fixture.py -- /tmp/return-case
node --import tsx script/compare-external-return.ts \
  /tmp/return-case/sent.json TRUSTED_SHA256 \
  /tmp/return-case/current.json /tmp/return-case/returned.json
```

To prepare an approved batch, supply an additional approval JSON with the preview's `revision` and `returnDigest` and the selected `changes` as pairs of `id` and `field`. The tool recomputes the comparison from the original inputs and checks the current revision before deriving the forward and compensating SceneOps. A caller can submit the batch using regular scene authorization and `baseRevision`. A compensation is guarded by `compensationBaseRevision` immediately after the accepted edit. If other work advanced the revision, obtain a new review before compensating. A repeat against the already applied scene will find those values equal.

Poses that pass through 32-bit floats, as glTF and Blender store them, come back slightly off (0.45 m returns as 0.44999998807907104). A position axis within 1 µm of the sent value (or 4 parts in 10 million, if larger) and a rotation axis within 0.0001° is read as the sent value, so untouched objects are not reported as edits or conflicts. A rotation that turns the object the same way within 0.0001° is also read as the sent value, whichever XYZ angles spell it: Blender returns (0, 270, 0) as (0, −90, 0) and (10, 90, 30) as (−20, 90, 0).

A person can match a returned row whose identity was lost to a sent object with `mappings: [{ "row": 0, "id": "obj_plinth" }]` in the approval. `row` is the row's index in the return. A row that kept its identity cannot be moved, and two rows for one object are held.

## Review in Studio

In **Takes**, open **Review return…** on the published take and choose the return file. Choosing a file writes nothing. For each property the panel shows **Sent** (from the stored publication and its server-held digest), **Current** and **Returned**.

- Only values that the return alone changed can be accepted. Local edits, conflicts and held rows keep the current value.
- Objects left out of the return are kept. An explicit deletion is shown and is not carried out.
- A row with a lost ID can be matched by hand, and the match can be removed again.
- **Apply** sends the accepted values as one edit at the revision they were compared with. If the scene has moved on, nothing is applied and the comparison is redone. A lost reply is settled by Studio's edit queue, so the batch is never applied twice.
- When an accepted value moves a lighting bar, its saved height and the fixtures hung on it follow in the same edit, as they do in Studio. The panel names those fixtures before **Apply**. If the bar cannot take them along, for example because one is locked, **Apply** is off and the reason is shown.
- **Undo these changes** steps that one edit back. It is offered only while no newer edit exists.

To roll this screen back, revert its commit. It adds no stored data, migration or route: accepted edits are ordinary scene revisions, and published packages are never written.

## Evidence

Blender 5.3.1 build `6dba84d904e6` independently loaded the frozen GLB with SHA-256 `fb4c82167bd578071310e34c4820db1308bd7134bf21b2738096e8c9b91c7843`. The fixture returned two distinct bench identities and an object-level finish change. The comparison preserved the current sibling's independent position and finish. Automated cases also exercised a conflicted transform, stale approval, a missing palette ID, omission, explicit deletion, compensation and repeat handling. The Blender fixture covers actual name and material extraction. Transform reconciliation is tested on normalized coordinates. Live connection and reparenting remain outside this implementation.

The Studio screen is tested with synthetic scenes and a hand-built return file: `client/src/components/takes/review-return.test.tsx`, and `tests/e2e/review-return.spec.ts` at 1440×900 and 390×844 against a really exported and published take. No file returned by a real editor has been loaded through the screen yet.
