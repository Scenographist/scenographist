# IFC site exchange

An explicit BIM export `ifcSite` option contains a CRS label, east/north/elevation in metres, a horizontal rotation in degrees and a scale factor. It records the projected map translation separately from local metre geometry using IFC4 map conversion. The sidecar identifies the authored datum and source revision. A source label or configured datum does not establish a field survey.

The qualified path emits exact rectangular wall/through-opening geometry and links the opening through IfcRelVoidsElement. Both identities derive from the same stable scene and object IDs used by earlier files. Missing, hidden or visual-only hosts, divergent axes, off-face or shallow cuts, overlapping apertures and a cut that completely removes the wall are refused. Other geometry can retain the existing proxy classification. A no-site request keeps its original bytes.

```sh
node --import tsx scripts/receiving/ifc-site-fixture.ts /tmp/bim-site
python -I scripts/receiving/check_ifc_site.py /tmp/bim-site
```

The checker requires the repository's independent export parsers plus ifctester 0.9.0 and bcf-client 0.9.0. It uses a local synthetic model and a pinned IDS 1.0 rule. The native IfcOpenShell 0.9.0.post1 solid produced 28 wall faces and a cut volume of 4.608 m³. The check compares all four projected controls and their inverse within 0.000001 m. IDs survived a rename, while a replaced element remained unresolved. IDS matched exactly one opening; a replacement yielded zero applicability and could not pass. ezdxf parsed 12 faces and rejected removal of one face. The independent checks and companion digests are in the [receipt](receiving/2026-12-21-ifc-site.json).

Create and reopen a local BCF 3.0 issue with `script/ifc-issue.py`. The issue contains a camera, opening GlobalId, relative attachment name and the exact companion IFC SHA-256. A revised IFC with the same opening is distinguished from the exact issued companion. The proof covers the software receiver; a surveyor, regulatory reviewer or desktop BIM application was not part of the qualification.
