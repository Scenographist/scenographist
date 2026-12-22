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

## Evidence

Blender 5.3.1 build `6dba84d904e6` independently loaded the frozen GLB with SHA-256 `fb4c82167bd578071310e34c4820db1308bd7134bf21b2738096e8c9b91c7843`. The fixture returned two distinct bench identities and an object-level finish change. The comparison preserved the current sibling's independent position and finish. Automated cases also exercised a conflicted transform, stale approval, a missing palette ID, omission, explicit deletion, compensation and repeat handling. The Blender fixture covers actual name and material extraction. Transform reconciliation is tested on normalized coordinates. Studio review UI, live connection and reparenting remain outside this implementation.
