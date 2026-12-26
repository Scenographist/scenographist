# IFC site exchange

An explicit BIM export `ifcSite` option contains a CRS label, east/north/elevation in metres, a horizontal rotation in degrees and a scale factor. It records the projected map translation separately from local metre geometry using IFC4 map conversion. The sidecar identifies the authored datum and source revision. A source label or configured datum does not establish a field survey.

The qualified path emits exact rectangular wall/through-opening geometry and links the opening through IfcRelVoidsElement. Both identities derive from the same stable scene and object IDs used by earlier files. Missing, hidden or visual-only hosts, divergent axes, off-face or shallow cuts, overlapping apertures and a cut that completely removes the wall are refused. Other geometry can retain the existing proxy classification.

## Without a site datum (writer profile 2)

A new Architecture export needs no datum to carry wall openings. Every authored wall is an `IfcWall`, and each rectangular opening that passes through it is an `IfcOpeningElement` linked by `IfcRelVoidsElement`. A wall may be turned or drawn along either axis, and an opening may be a quarter turn from its wall. GlobalIds are the ones earlier files used for the same objects.

An opening that cannot be cut does not stop the export. It stays a labelled bounding-box proxy, its wall is labelled as missing that cut, and the export plan names both with the reason. With a site datum the export is refused instead, as before. No door or window leaf is written. Packages already queued without this profile keep their original bytes.

```sh
node --import tsx scripts/export-fixtures.ts /tmp/exports
python scripts/verify_ifc_voids.py /tmp/exports/ifc-voids
```

IfcOpenShell 0.9.0.post1 found no schema or rule errors, read the five walls and five voids at their expected volumes within 0.000001 m³, and rejected four altered files. The `export-parsers` CI job runs the same check. [Receipt](receiving/2026-12-23-ifc-voids.json)

## Qualified site check

```sh
node --import tsx scripts/receiving/ifc-site-fixture.ts /tmp/bim-site
python -I scripts/receiving/check_ifc_site.py /tmp/bim-site
```

The checker requires the repository's independent export parsers plus ifctester 0.9.0 and bcf-client 0.9.0. It uses a local synthetic model and a pinned IDS 1.0 rule. The native IfcOpenShell 0.9.0.post1 solid produced 28 wall faces and a cut volume of 4.608 m³. The check compares all four projected controls and their inverse within 0.000001 m. IDs survived a rename, while a replaced element remained unresolved. IDS matched exactly one opening; a replacement yielded zero applicability and could not pass. ezdxf parsed 12 faces and rejected removal of one face. The independent checks and companion digests are in the [receipt](receiving/2026-12-21-ifc-site.json).

Create and reopen a local BCF 3.0 issue with `script/ifc-issue.py`. The issue contains a camera, opening GlobalId, relative attachment name and the exact companion IFC SHA-256. A revised IFC with the same opening is distinguished from the exact issued companion. The proof covers the software receiver; a surveyor, regulatory reviewer or desktop BIM application was not part of the qualification.
