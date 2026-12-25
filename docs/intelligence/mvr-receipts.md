# MVR, GDTF and receiver receipts (SCENO-INT-13, #593)

A receipt for the MVR rigs Studio writes (`shared/export/mvr.ts`). It keeps three things apart:
- **The checker:** `scripts/mvr/verify.py` and this collector.
- **Parser receivers:** pymvr and pygdtf, at their pinned versions and hashes.
- **Application receivers:** BlenderDMX, from dated records already committed under `docs/receiving/`.

No physical console, luminaire or DMX output is involved, and the receipt says so.

## Run

```bash
python -m pip install --require-hashes -r scripts/mvr/requirements.txt
node --import tsx scripts/mvr/generate.ts test-results/mvr
python -I scripts/intelligence/domain/mvr/collect.py test-results/mvr --out test-results/mvr-receipt.json --revision "$(git rev-parse HEAD)"
node scripts/intelligence/domain/mvr/validate.mjs test-results/mvr-receipt.json --root . --archives test-results/mvr --sha <trusted commit>
MVR_PYTHON=python node --test scripts/intelligence/domain/mvr/*.test.mjs
```

All three are added to the existing `mvr-interop` CI job, which already installs the pinned parsers. Without them, the tests skip and say why.

With `--root`, the check works out the digests, rig list, object and fixture counts, pinned parser versions and application records again from the files. It reads only the named files and never follows a symbolic link. `--archives` does the same for the generated MVR files. `--sha` requires the receipt and a clean checkout to be at the commit you trust; without it, the output says it is a local check.

`verdict` covers the parser lane only, and `verdictScope` says so. `applicationOutcome` states separately whether the application records contain findings. It is currently `findings`.

## Lanes

| Lane | Receiver | Class | What it shows |
|---|---|---|---|
| Parser | pymvr 1.0.7 and pygdtf 1.4.5 (version must equal the pin) | `parser-library` | Each of the five rigs in `tests/fixtures/mvr/rigs.json` reads back with golden world transforms, UUIDs, patch, fixture IDs, focus, beam alignment and GDTF modes, through `verify.py` (reused, not copied). |
| Application | BlenderDMX 2.3.2 on Blender 5.3.1 | `software-application`, `observation: recorded` | Three committed dated records: `2026-12-09-blenderdmx.json` (310 rows, recounted here), `2026-12-10-gdtf-modes.json` (46/46) and `2026-12-10-mvr-identity.json` (18/18). Each record's digest is in the receipt and recomputed with `--root`. |

The BlenderDMX record shows 56 `mismatch` and 25 `lost` rows, mostly position, orientation and focus on nested rigs. They stay listed under `findings`; nothing turns a receiver mismatch into a pass. Blender is not re-run here; the `receiving-blender` job does that.

## Adversarial controls

Each control mutates one generated file, and `verify.py` must reject it at the check the control was built to trip. A control that is accepted, or rejected for another reason such as an unrelated crash, fails the receipt.

| Control | Breaks |
|---|---|
| `duplicate-uuid` | two fixtures share one UUID |
| `missing-gdtf` | a named GDTF file is absent from the archive |
| `unknown-mode` | a DMX mode the profile lacks |
| `patch-shift` | DMX address moved by one |
| `fixture-id-change` | the `FixtureID` string no longer matches the source channel |
| `dropped-fixture` | a visible source fixture is missing |
| `gdtf-channel-count` | a profile mode loses a channel |
| `path-entry` | an archive member with a directory component |
| `orientation-loss`, `metres-as-millimetres`, `missing-group-childlist` | `verify.py`'s own `--self-test` controls, re-run |
| `archive-*` (7) | synthetic archives that `preflight()` must refuse before the parsers open them: a compression bomb, the same nested in a GDTF, too many members, a duplicate name, a path that climbs out, a symbolic link, and XML that declares entities |

`verify.py --self-test` runs 44 more controls, each refused for its own reason: a layer moved 5 m, a wrong lighting position, swapped fixture names, swapped profiles, a wrong colour, a second DMX address, a wrong DMX break, a wrong function, another scene's ID, a removed warning, swapped pan and tilt channels, a wrong pan range, a real manufacturer's name on a generic profile, an invented light output, a wrong beam type, channels on another DMX break, half of the DMX range without a function, a fixture that starts at full, a moved beam or yoke, a wrong field angle, an invented beam radius, colour temperature, power draw, lamp type or physical description, a "Certified fixture" description, a wrong attribute unit or model shape, and additions the exporter never writes: a certification warning, a truss, a scene object, a layer, a position, inverted pan, a gobo, a custom command, an extra attribute, a second DMX mode or model, a colour wheel, an RDM protocol, a mode relation and a "Verified by manufacturer" revision. They are not listed in the receipt. Colour is recomputed from the Rec.709 primaries and D65. Both XML files may hold only the elements and attributes the exporter writes, listed in `verify.py`, and the warnings must be the exact set. If the exporter gains an element, the list must gain it too. Some values are still not compared with the source, such as focus point names, the informational `Aim` angles and the writer's version. The lamp type the exporter writes (LED or Discharge) is a placeholder.

Limits: 16 MiB per archive and member, 32 MiB inflated in total including nested GDTF files, 256 members, and a ratio of 200 above 64 kB. They protect this collector. `verify.py` on its own has no size limits.

**Finding fixed here:** `fixture-id-change` was accepted on main. `verify.py` checked `FixtureIDNumeric` and `UnitNumber` but not the `FixtureID` string, which is the value most receivers display. One assertion was added to `verify.py`. With it, all 11 `verify.py` controls are detected; without it, 10 of 11.

The validator also refuses tampered receipts (35 cases in the test):
- **Receivers:** parser version drift, a physical receiver class, a missing parser, a receiver that is also the checker.
- **Controls:** a control marked detected though `verify.py` accepted it, a dropped control, an undetected control under a pass verdict.
- **Recounts and digests:** hidden mismatches (recounted from the record), dropped findings, altered record or checker digests, an escaping path.
- **Rows and summary:** a failed rig without an error, a pass with no content, a duplicate rig, an inflated summary.
- **Record fields:** an impossible date, an `observed` record (this version has no observed lane), a dropped not-run area, an unknown field.

## Not run

Every receipt lists these, and the check refuses one that omits any:
- **physical-console:** no lighting console imported these files.
- **physical-fixture:** no luminaire was patched or addressed.
- **dmx-output:** no DMX, Art-Net or sACN was sent; the application records are local file imports.
- **mvr-xchange:** MVR-xchange network exchange is not implemented or tested.
- **application-rerun:** BlenderDMX is not re-run by this collector.

## Coordination

- **#475 (scheduled receiving apps: Godot, GDTF):** keeps its workflows. This receipt reads the records those runs commit.
- **#482 (Blender mesh identity):** unrelated to MVR and not touched.

The shared envelope is #583 (Session 01); CI writes the parser lane as one `mvr.parser-readback` record ([domain-envelopes.md](domain-envelopes.md)). The dated application records stay in the payload: they were not measured at the tested commit.

## Failure handling and rollback

- A rig that fails `verify.py` is recorded with its error and fails the receipt. A record whose recount or digest differs is refused by the validator.
- Rollback: revert the PR. The CI change is three added steps in `mvr-interop`. The `verify.py` change is one assertion; reverting it restores the earlier, weaker check.
