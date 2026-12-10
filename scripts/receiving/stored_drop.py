"""Unpack the stored-retrieval drop for the #145/#148 receiver check.

    python scripts/receiving/stored_drop.py <stored-drop.json> <out dir>

<stored-drop.json> is what worker/receiver/stored-drop.drop.ts writes: two
frozen takes (a, b) and take a exported again ("again"), each with the file
list GET /api/exports/:id returned, each file from its own download link, and
the ZIP GET /api/exports/:id/archive returned (base64). For each it:

  - reads the ZIP with Python's zipfile, and checks that its entries are exactly
    the listed files with the listed sizes, all succeeded (the package identity),
    and that each file's own download serves the same bytes;
  - writes the entries to <out>/<take>/archive/ unchanged, for
    publication-fixture.ts --stored to seal;
  - writes <out>/<take>-fixture.json (take and snapshot) for check_publication.py.

Take a exported again must name the same take, be a new package and hold the
same files byte for byte.

With "published" (#316), take a published through POST /api/takes/:id/publication:
the first answer must be 201 applied, the second 200 unchanged with the same
publication id, and the route's archive is written to <out>/published/drop/
(publication.json, receipt.json, files/) unchanged, for check_publication.py.

Negative control: take a's file list against take b's ZIP must disagree.
Take b adds a riser and swaps two materials, so at least one size differs.

Generated ids (user, take, package) are carried as given and never compared
with fixed values. Identity is the scene's own object and material ids, checked
later by check_publication.py. Exit 1 on any failure.
"""

from __future__ import annotations

import base64
import io
import json
import sys
import zipfile
from pathlib import Path


def entries(archive_b64: str) -> dict[str, bytes]:
    with zipfile.ZipFile(io.BytesIO(base64.b64decode(archive_b64))) as z:
        if z.testzip() is not None:
            raise SystemExit("a ZIP entry fails its CRC")
        return {i.filename: z.read(i) for i in z.infolist()}


def disagreements(package: dict, files: dict[str, bytes]) -> list[str]:
    listed = {f["path"]: f for f in package["files"]}
    out = [f"{p}: in the ZIP, not listed" for p in sorted(set(files) - set(listed))]
    out += [f"{p}: listed, not in the ZIP" for p in sorted(set(listed) - set(files))]
    for p in sorted(set(files) & set(listed)):
        f = listed[p]
        if f["status"] != "succeeded":
            out.append(f"{p}: listed as {f['status']}")
        if f["sizeBytes" if "sizeBytes" in f else "size_bytes"] != len(files[p]):
            out.append(f"{p}: {len(files[p])} bytes in the ZIP, {f.get('sizeBytes', f.get('size_bytes'))} listed")
    return out


def main() -> int:
    source, out = Path(sys.argv[1]), Path(sys.argv[2])
    drop = json.loads(source.read_text())
    fails: list[str] = []
    unpacked = {}
    for key in ("a", "b", "again"):
        t = drop[key]
        files = entries(t["archive"])
        unpacked[key] = files
        for d in disagreements(t["package"], files):
            fails.append(f"take {key}: {d}")
        # Each file's own download link must serve the ZIP entry's bytes.
        downloads = {p: base64.b64decode(b) for p, b in t["downloads"].items()}
        if downloads != files:
            fails.append(f"take {key}: per-file downloads differ from the ZIP: "
                         f"{sorted(p for p in set(files) | set(downloads) if files.get(p) != downloads.get(p))}")
        for path, data in files.items():
            p = out / key / "archive" / path
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(data)
        (out / f"{key}-fixture.json").write_text(json.dumps({
            "name": f"stored-{key}",
            "note": "Synthetic. A frozen take's engine package rendered in workerd, stored in R2 and read back through the archive route.",
            "ownerId": drop["ownerId"],
            "take": t["take"],
            "snapshot": t["snapshot"],
            "liveAfterFreeze": {"revision": t["take"]["sceneRevision"], "objectPatches": {}, "addedObjectId": "none"},
        }, indent=1) + "\n")
        print(f"take {key}: {len(files)} ZIP entries match the package's file list and each file's download" if not fails else f"take {key}: see failures")
    # Take A exported again after the live edits: same take, same files, byte for byte.
    if drop["again"]["take"] != drop["a"]["take"]:
        fails.append("take a exported again names a different take")
    if drop["again"]["packageId"] == drop["a"]["packageId"]:
        fails.append("take a exported again reused the first package")
    differ = sorted(set(unpacked["a"]) ^ set(unpacked["again"])) + sorted(
        p for p in unpacked["a"] if p in unpacked["again"] and unpacked["a"][p] != unpacked["again"][p])
    if differ:
        fails.append(f"take a exported again differs from the first export: {differ}")
    else:
        print(f"take a exported again (new package): same take, {len(unpacked['a'])} identical files")
    crossed = disagreements(drop["a"]["package"], unpacked["b"])
    if crossed:
        print(f"negative control: take a's file list against take b's ZIP disagrees ({len(crossed)}), e.g. {crossed[0]}")
    else:
        fails.append("negative control: take a's file list accepted take b's ZIP")
    if "published" in drop:
        p = drop["published"]
        if p["statuses"] != [201, 200] or p["status"] != ["applied", "unchanged"]:
            fails.append(f"publish twice answered {p['statuses']} {p['status']}, not [201, 200] applied then unchanged")
        if p["publicationId"][0] != p["publicationId"][1]:
            fails.append(f"publish twice gave two publications: {p['publicationId']}")
        files = entries(p["archive"])
        for path, data in files.items():
            q = out / "published" / "drop" / path
            q.parent.mkdir(parents=True, exist_ok=True)
            q.write_bytes(data)
        print(f"take a published through the route: {p['status'][0]} then {p['status'][1]}, "
              f"{p['publicationId'][0]}, drop entries {sorted(files)}")
    for f in fails:
        print("FAIL " + f)
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
