# Authored sparse fixture modes

Stage fixtures can carry an optional `authoredDmx` layout for a selected synthetic mode. Each Dimmer, Pan or Tilt channel declares its one-based break and one or two occupied offsets. The first break uses the fixture's existing universe and address. Additional breaks declare their universes and start addresses. GDTF retains one-based breaks and ordered coarse/fine offsets. MVR's Address elements use zero-based break indexes and one-based absolute start addresses.

The exporter checks the actual occupied addresses rather than reserving every hole in a footprint. At address 501 the offsets 1, 2, 9 and 10 occupy 501, 502, 509 and 510. A fixture at 505 is valid. Occupied address 510 conflicts and a footprint beyond 512 is refused. Generated definition bytes for the same authored mode and beam stay stable across fixture position, focus and patch changes. The matching stage patch CSV lists each occupied address, break, mode and definition alongside the existing stage plot. These are synthetic profile records.

An offline returned focus review can prepare a single revision-bound SceneOp. The comparison verifies the trusted sent digest, fixture ID, mode and mounting frame. It converts the selected focus from MVR millimetres and retains the current fixture patch and other properties. Applying the edit uses the normal scene authorization and revision check.

## Receiver evidence

The real BlenderDMX 2.3.2 importer in Blender 5.3.1 opened all five 3-fixture rigs in flat and nested form with Art-Net and DMX output disabled. All 15 flat fixtures passed the 1 mm position tolerance, exact recorded mode and break addresses. The position oracle rejected an injected 10 mm shift. The flat focus targets matched and the reported flat aim axes were checked independently. The receiver's mounting matrix can differ and nested positions/aims diverged substantially. These are recorded separately in the [receiver receipt](receiving/2026-12-21-stage-sparse.json). Use the existing flat receiver option when qualifying BlenderDMX output. Professional console operation, physical fixtures and a returned tilted panel workflow remain unverified.

```sh
node --import tsx scripts/receiving/sparse-stage-fixture.ts /tmp/stage-sparse
python -I scripts/receiving/blenderdmx_modes.py -- /tmp/stage-sparse/concert-flat.mvr /tmp/stage-sparse/concert-flat-receiver.json
```

Run the receiver for each generated nested and flat MVR before running `python -I scripts/receiving/check_sparse_stage.py /tmp/stage-sparse`. The receiver uses the existing disconnected [BlenderDMX setup](receiving/gdtf-modes.md).
