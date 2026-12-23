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

Before any of that (#490), and before any path is used as a key or written:
no ZIP may hold two entries with one path, no file list (a package's, or the
published manifest's) two rows with one path, and no JSON object two members
with one name; every ZIP path must be a plain relative one. A dict built from
such input keeps the last value and hides the first, so these stop the run
with the duplicated path named and nothing unpacked. That includes each take's
engine/manifest.json and the published publication.json and receipt.json, read
here whenever the ZIP holds them once.

Identity (#491). Generated ids (user, take, package) are never compared with
fixed values, but they must agree with each other wherever they appear:
  - each take: its package id, the package's scene and take id, each file's
    download link, the snapshot's scene and revision, and the scene named in
    the ZIP's engine/manifest.json, which must be there;
  - across takes: one scene and project; take b is another take than a; no two
    of the three exports share a package id;
  - published: the receipt (shared/export/take-publication.ts,
    publicationExchangeReceipt) and the manifest's source in the route's
    archive, against take a's row, the snapshot's project and scene and the
    signed-in owner; the two publication ids the route answered against the
    archive's publication.json; the package it sealed against take a's packages.
    The receipt's revision, error and target are null as the route writes
    them, and its time is a timestamp not before the take was frozen.
A member that is absent never agrees with anything, another absent one included.
Each disagreement is reported as "identity_mismatch: <field>: ...". The scene's
own object and material ids, the manifest digest and the file hashes are
checked later by check_publication.py. Exit 1 on any failure.
"""

from __future__ import annotations

import base64
import io
from hashlib import sha256
import json
import posixpath
import sys
import zipfile
from collections import Counter
from datetime import datetime
from pathlib import Path

TAKES = ("a", "b", "again")
PUBLICATION_JSON, RECEIPT_JSON = "publication.json", "receipt.json"
ENGINE_MANIFEST = "engine/manifest.json"


class _Missing:
    """What at() returns for an absent member. No value read from a drop can be this object."""

    def __repr__(self) -> str:
        return "<missing>"


MISSING = _Missing()


def load_json(text: str | bytes, where: str, fails: list[str]):
    """json.loads, reporting any object that names one member twice (the last would win)."""
    def pairs(items):
        for name, n in Counter(k for k, _ in items).items():
            if n > 1:
                fails.append(f"duplicate_json_key: {where}: {name!r} appears {n} times in one object")
        return dict(items)
    return json.loads(text, object_pairs_hook=pairs)


def zip_names(archive_b64: str) -> list[str]:
    """Every entry path in the ZIP's directory, in order, repeats included."""
    with zipfile.ZipFile(io.BytesIO(base64.b64decode(archive_b64))) as z:
        return [i.filename for i in z.infolist()]


def duplicate_paths(paths: list, code: str, where: str) -> list[str]:
    return [f"{code}: {where}: {p} appears {n} times" for p, n in sorted(Counter(paths).items(), key=lambda kv: str(kv[0])) if n > 1]


def unsafe_paths(names: list[str], where: str) -> list[str]:
    """A path that is not its own plain relative form would alias another entry once written."""
    out = []
    for n in sorted(set(names)):
        if not n or n.startswith("/") or "\\" in n or ":" in n or posixpath.normpath(n) != n or n.split("/")[0] == "..":
            out.append(f"unsafe_zip_path: {where}: {n!r} is not a plain relative path")
    return out


def preflight(drop: dict) -> list[str]:
    """#490: duplicates and aliases, found from the raw lists before any index exists."""
    fails: list[str] = []
    for key in TAKES:
        t = drop[key]
        names = zip_names(t["archive"])
        fails += duplicate_paths(names, "duplicate_zip_entry", f"take {key} ZIP")
        fails += unsafe_paths(names, f"take {key} ZIP")
        fails += duplicate_paths([f["path"] for f in t["package"]["files"]], "duplicate_manifest_row", f"take {key} file list")
        if names.count(ENGINE_MANIFEST) == 1:
            with zipfile.ZipFile(io.BytesIO(base64.b64decode(t["archive"]))) as z:
                load_json(z.read(ENGINE_MANIFEST), f"take {key} {ENGINE_MANIFEST}", fails)
    if "published" in drop:
        raw = drop["published"]["archive"]
        names = zip_names(raw)
        fails += duplicate_paths(names, "duplicate_zip_entry", "published ZIP")
        fails += unsafe_paths(names, "published ZIP")
        # Each document is read when the ZIP holds it once, whatever else is duplicated.
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(raw))) as z:
            if names.count(PUBLICATION_JSON) == 1:
                pub = load_json(z.read(PUBLICATION_JSON), "published publication.json", fails)
                fails += duplicate_paths([f["path"] for f in pub["manifest"]["files"]], "duplicate_manifest_row", "published manifest files")
            if names.count(RECEIPT_JSON) == 1:
                load_json(z.read(RECEIPT_JSON), "published receipt.json", fails)
    return fails


class Joins:
    """Collects identity disagreements, each naming the field that disagrees."""

    def __init__(self) -> None:
        self.fails: list[str] = []

    def same(self, field: str, got, source: str, want) -> None:
        # An absent member (MISSING) agrees with nothing; against a present value the types already differ.
        if got is MISSING or type(got) is not type(want) or got != want:
            self.fails.append(f"identity_mismatch: {field}: {got!r}, but {source} is {want!r}")


def at(value, *path):
    """Nested lookup; an absent member reads as MISSING, which Joins.same never accepts on either side."""
    for k in path:
        if isinstance(value, dict) and k in value:
            value = value[k]
        elif isinstance(value, list) and isinstance(k, int) and k < len(value):
            value = value[k]
        else:
            return MISSING
    return value


def take_identity(key: str, t: dict, files: dict[str, bytes], j: Joins) -> None:
    take, pkg, snap = t["take"], t["package"], t["snapshot"]
    w = f"take {key}"
    j.same(f"{w} package.id", at(pkg, "id"), f"{w} packageId", t["packageId"])
    j.same(f"{w} package.options.takeId", at(pkg, "options", "takeId"), f"{w} take.id", take["id"])
    j.same(f"{w} package.sceneId", at(pkg, "sceneId"), f"{w} take.sceneId", take["sceneId"])
    j.same(f"{w} package.kind", at(pkg, "kind"), "the engine package kind", "engine")
    j.same(f"{w} snapshot.id", at(snap, "id"), f"{w} take.sceneId", take["sceneId"])
    j.same(f"{w} snapshot.revision", at(snap, "revision"), f"{w} take.sceneRevision", take["sceneRevision"])
    for i, f in enumerate(pkg["files"]):
        j.same(f"{w} package.files[{i}].url", at(f, "url"), "this package's link for that path", f"/api/exports/{t['packageId']}/files/{f['path']}")
    if ENGINE_MANIFEST not in files:
        j.fails.append(f"identity_mismatch: {w} {ENGINE_MANIFEST}: not in the ZIP, so nothing in it names {w}'s scene and revision")
    else:
        scene = at(load_json(files[ENGINE_MANIFEST], f"{w} {ENGINE_MANIFEST}", j.fails), "scene")
        j.same(f"{w} engine/manifest.json scene.id", at(scene, "id"), f"{w} take.sceneId", take["sceneId"])
        j.same(f"{w} engine/manifest.json scene.revision", at(scene, "revision"), f"{w} take.sceneRevision", take["sceneRevision"])


def instant(value) -> datetime | None:
    """An ISO 8601 timestamp with its offset (Z as the route writes it), or None."""
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value[:-1] + "+00:00" if value.endswith("Z") else value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else None


def published_identity(drop: dict, files: dict[str, bytes], unpacked: dict[str, dict[str, bytes]], j: Joins) -> None:
    """#491: the route's receipt and manifest source against take a, its scene, project and owner."""
    p, a = drop["published"], drop["a"]
    take, snap = a["take"], a["snapshot"]
    missing = [n for n in (PUBLICATION_JSON, RECEIPT_JSON) if n not in files]
    if missing:
        j.fails.append(f"identity_mismatch: published ZIP: no {' or '.join(missing)} to join")
        return
    pub = load_json(files[PUBLICATION_JSON], "published publication.json", j.fails)
    receipt = load_json(files[RECEIPT_JSON], "published receipt.json", j.fails)
    src = at(pub, "manifest", "source")

    # The publication the route answered with is the one in its archive.
    for i in (0, 1):
        j.same(f"published.publicationId[{i}]", at(p, "publicationId", i), "the archive's publication.json publicationId", at(pub, "publicationId"))
    digest = at(pub, "digest")
    j.same("publication.json publicationId", at(pub, "publicationId"), "the id derived from publication.json digest", "pub_" + str(digest)[:24])
    of_a = [a["packageId"], drop["again"]["packageId"]]
    package_id = at(p, "packageId")
    package_files = None
    if package_id not in of_a:
        j.fails.append(f"identity_mismatch: published.packageId: {package_id!r}, but take a's packages (first export, exported again) are {of_a!r}")
    else:
        package_files = unpacked["a" if package_id == of_a[0] else "again"]

    # The manifest's source is take a's own row and the frozen snapshot's scene and project.
    m = "publication.json manifest.source"
    j.same(f"{m}.system", at(src, "system"), "the take source system", "scenographist-take")
    j.same(f"{m}.takeId", at(src, "takeId"), "take a take.id", take["id"])
    j.same(f"{m}.takeNumber", at(src, "takeNumber"), "take a take.number", take["number"])
    j.same(f"{m}.takeName", at(src, "takeName"), "take a take.name", take["name"])
    j.same(f"{m}.sceneRevision", at(src, "sceneRevision"), "take a take.sceneRevision", take["sceneRevision"])
    j.same(f"{m}.frozenAt", at(src, "frozenAt"), "take a take.createdAt", take["createdAt"])
    j.same(f"{m}.sceneId", at(src, "sceneId"), "take a take.sceneId", take["sceneId"])
    j.same(f"{m}.projectId", at(src, "projectId"), "take a snapshot.projectId", at(snap, "projectId"))

    # The receipt, field by field as publicationExchangeReceipt and the publish route write it.
    r = "receipt.json"
    j.same(f"{r} contract", at(receipt, "contract"), "the Connect contract", "scenographist.connect/v1")
    j.same(f"{r} connector", at(receipt, "connector"), "the publishing connector", "frozen-takes")
    j.same(f"{r} direction", at(receipt, "direction"), "a publication's direction", "out")
    j.same(f"{r} status", at(receipt, "status"), "the first publish answer", at(p, "status", 0))
    j.same(f"{r} error", at(receipt, "error"), "an applied receipt's error", None)
    j.same(f"{r} revision", at(receipt, "revision"), "a publication receipt's revision", None)
    j.same(f"{r} target", at(receipt, "target"), "an unverified target", None)
    j.same(f"{r} source.system", at(receipt, "source", "system"), "the take source system", "scenographist-take")
    j.same(f"{r} source.versionId", at(receipt, "source", "versionId"), "take a take.id", take["id"])
    j.same(f"{r} source.label", at(receipt, "source", "label"), "take a take.name", take["name"])
    j.same(f"{r} source.createdAt", at(receipt, "source", "createdAt"), "take a take.createdAt", take["createdAt"])
    j.same(f"{r} scope.projectId", at(receipt, "scope", "projectId"), "take a snapshot.projectId", at(snap, "projectId"))
    j.same(f"{r} scope.sceneId", at(receipt, "scope", "sceneId"), "take a take.sceneId", take["sceneId"])
    j.same(f"{r} ownerId", at(receipt, "ownerId"), "the drop's ownerId", drop["ownerId"])
    j.same(f"{r} connectionId", at(receipt, "connectionId"), "the frozen-takes connection of take a's scene", f"frozen-takes:{take['sceneId']}")
    exchange = at(receipt, "exchangeId")
    if not isinstance(exchange, str) or not exchange:
        j.fails.append(f"identity_mismatch: {r} exchangeId: {exchange!r} is not an exchange id")
    stamp, frozen = instant(at(receipt, "at")), instant(take["createdAt"])
    if stamp is None or frozen is None or stamp < frozen:
        j.fails.append(f"identity_mismatch: {r} at: {at(receipt, 'at')!r} is not a time at or after take a take.createdAt {take['createdAt']!r}")

    # The archive holds exactly the two documents and the manifest's files.
    rows = at(pub, "manifest", "files")
    listed = {"files/" + row["path"] for row in rows} | {PUBLICATION_JSON, RECEIPT_JSON}
    for n in sorted(set(files) - listed):
        j.fails.append(f"identity_mismatch: published ZIP: {n} is not publication.json, receipt.json or a manifest file")
    for n in sorted(listed - set(files)):
        j.fails.append(f"identity_mismatch: published ZIP: {n} is listed in the manifest, not in the ZIP")

    # A valid publication of this route preserves the chosen export package's
    # stored bytes. Hash/path agreement inside the publication alone does not
    # bind that publication to the package it claims to seal.
    if package_files is not None:
        for row in rows:
            path = row["path"]
            name = "files/" + path
            if name not in files:
                continue
            archive_bytes = files[name]
            source_bytes = package_files.get(path)
            if source_bytes is None or source_bytes != archive_bytes:
                j.fails.append(f"identity_mismatch: published ZIP {name}: bytes differ from the named export package")
                continue
            j.same(f"publication.json files/{path}.bytes", at(row, "bytes"), "the named export file size", len(source_bytes))
            j.same(f"publication.json files/{path}.sha256", at(row, "sha256"), "the named export file digest", sha256(source_bytes).hexdigest())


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
    fails: list[str] = []
    drop = load_json(source.read_text(), "stored-drop.json", fails)
    # #490: nothing is indexed by path, compared or written until every path is known to be unique.
    fails += preflight(drop)
    if fails:
        for f in fails:
            print("FAIL " + f)
        return 1
    joins = Joins()
    unpacked = {}
    published_files = {}
    for key in TAKES:
        t = drop[key]
        files = entries(t["archive"])
        unpacked[key] = files
        take_identity(key, t, files, joins)
        for d in disagreements(t["package"], files):
            fails.append(f"take {key}: {d}")
        # Each file's own download link must serve the ZIP entry's bytes.
        downloads = {p: base64.b64decode(b) for p, b in t["downloads"].items()}
        if downloads != files:
            fails.append(f"take {key}: per-file downloads differ from the ZIP: "
                         f"{sorted(p for p in set(files) | set(downloads) if files.get(p) != downloads.get(p))}")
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
        published_files = entries(p["archive"])
        published_identity(drop, published_files, unpacked, joins)
        print(f"take a published through the route: {p['status'][0]} then {p['status'][1]}, "
              f"{p['publicationId'][0]}, drop entries {sorted(published_files)}")
    # One scene, one project and one owner throughout; take b is another take of it.
    for key in ("b", "again"):
        joins.same(f"take {key} take.sceneId", drop[key]["take"]["sceneId"], "take a take.sceneId", drop["a"]["take"]["sceneId"])
        joins.same(f"take {key} snapshot.projectId", at(drop[key]["snapshot"], "projectId"), "take a snapshot.projectId", at(drop["a"]["snapshot"], "projectId"))
    if drop["b"]["take"]["id"] == drop["a"]["take"]["id"]:
        joins.fails.append(f"identity_mismatch: take b take.id: {drop['b']['take']['id']!r} is take a's id")
    # Three exports, three packages. (a and its second export keep the earlier message above.)
    for key, other in (("b", "a"), ("b", "again")):
        if drop[key]["packageId"] == drop[other]["packageId"]:
            joins.fails.append(f"identity_mismatch: take {key} packageId: {drop[key]['packageId']!r} is take {other}'s package")
    if not joins.fails:
        print("identity: each take's package, links, snapshot and engine manifest name that take and scene"
              + ("; the receipt, the manifest source and both reply ids name take a, its scene, project, owner and the archive's publication" if "published" in drop else ""))
    fails += joins.fails
    if fails:
        for f in fails:
            print("FAIL " + f)
        return 1

    for key, files in unpacked.items():
        t = drop[key]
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
    for path, data in published_files.items():
        q = out / "published" / "drop" / path
        q.parent.mkdir(parents=True, exist_ok=True)
        q.write_bytes(data)
    return 0


if __name__ == "__main__":
    sys.exit(main())
