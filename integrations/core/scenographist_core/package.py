"""Reads a published take or an engine pack, and refuses it unless every byte is accounted for.

A published take (the ZIP from Publish) lists its own files with their digests. An engine pack does not:
its package receipt does, so an engine pack is read together with its receipt.
"""
import os
import re
import stat
import unicodedata
import zipfile

from . import Refused, frames
from .canonical import digest_of, read_json, sha256
from .glb import geometry_digest, material_of, nodes_by_id, read_glb

MAX_FILES = 512
MAX_BYTES = 256 * 1024 * 1024
MAX_JSON = 8 * 1024 * 1024
MAX_OBJECTS = 10000
PUBLICATION, RECEIPT = "publication.json", "receipt.json"
LAYOUT, COLLISION, ENGINE = "engine/scene.glb", "engine/collision.glb", "engine/manifest.json"
FRAME = {"units": "metres", "upAxis": "Y", "handedness": "right", "rotation": {"units": "degrees", "order": "XYZ"}, "size": "extents"}
_DEVICE = re.compile(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)", re.I)
_HEX = re.compile(r"[a-f0-9]{64}")


def safe_path(path):
    """A plain relative path that names the same file on every system."""
    return (isinstance(path, str) and 0 < len(path) <= 300 and path == unicodedata.normalize("NFC", path)
            and not re.search(r'[\\:%?#*"<>|\x00-\x1f\x7f]', path)
            and all(part and part[0] != "." and part[-1] not in ". " and not _DEVICE.match(part) for part in path.split("/")))


def _check_paths(paths):
    seen = set()
    for path in paths:
        if not safe_path(path):
            raise Refused(f"The package names an unsafe path: {str(path)[:80]!r}.")
        if path.casefold() in seen:
            raise Refused(f"The package names {path} twice.")
        seen.add(path.casefold())


class _Zip:
    def __init__(self, path):
        try:
            self.archive = zipfile.ZipFile(path)
            entries = self.archive.infolist()
        except (zipfile.BadZipFile, OSError, ValueError, NotImplementedError):
            raise Refused("This is not a readable ZIP file.") from None
        self.entries = {}
        if len(entries) > MAX_FILES:
            raise Refused(f"The package holds more than {MAX_FILES} files.")
        _check_paths(e.filename.rstrip("/") if e.is_dir() else e.filename for e in entries)
        for entry in entries:
            if entry.is_dir():
                continue
            if entry.flag_bits & 1 or stat.S_ISLNK(entry.external_attr >> 16):
                raise Refused(f"{entry.filename} is locked or is a link.")
            self.entries[entry.filename] = entry
        self.sizes = {name: entry.file_size for name, entry in self.entries.items()}

    def read(self, name, limit):
        try:
            with self.archive.open(self.entries[name]) as file:
                return file.read(limit + 1)
        except (zipfile.BadZipFile, OSError, EOFError, NotImplementedError, ValueError, RuntimeError) as error:
            raise Refused(f"{name} could not be read from the ZIP file: {error}.") from None
        except Exception as error:  # zlib.error and its relatives have no common base
            raise Refused(f"{name} is damaged in the ZIP file: {error}.") from None

    def close(self):
        self.archive.close()


class _Folder:
    def __init__(self, path):
        self.root, self.sizes = path, {}
        for folder, folders, files in os.walk(path):
            for name in folders + files:
                full = os.path.join(folder, name)
                relative = os.path.relpath(full, path).replace(os.sep, "/")
                if os.path.islink(full):
                    raise Refused(f"{relative} is a link.")
                if name in files:
                    self.sizes[relative] = os.path.getsize(full)
            if len(self.sizes) > MAX_FILES:
                raise Refused(f"The package holds more than {MAX_FILES} files.")
        _check_paths(self.sizes)

    def read(self, name, limit):
        with open(os.path.join(self.root, *name.split("/")), "rb") as file:
            return file.read(limit + 1)

    def close(self):
        pass


def _json(source, name):
    if name not in source.sizes:
        raise Refused(f"The package has no {name}.")
    data = source.read(name, MAX_JSON)
    if len(data) > MAX_JSON:
        raise Refused(f"{name} is too large.")
    return read_json(data, name)


def _listed(source, rows, prefix, also):
    """Every listed file with its size and digest right, and nothing else beside them."""
    want = {}
    if not isinstance(rows, list) or not 0 < len(rows) <= MAX_FILES:
        raise Refused("The list of files cannot be read.")
    for row in rows:
        size, digest = (row.get("bytes"), row.get("sha256")) if isinstance(row, dict) else (None, None)
        if type(size) is not int or size < 0 or not isinstance(digest, str) or not _HEX.fullmatch(digest):
            raise Refused("The list of files cannot be read.")
        if not safe_path(row.get("path")):
            raise Refused(f"The package names an unsafe path: {str(row.get('path'))[:80]!r}.")
        if prefix + row["path"] in want:
            raise Refused(f"The package names {row['path']} twice.")
        want[prefix + row["path"]] = row
    if sum(row["bytes"] for row in rows) > MAX_BYTES:
        raise Refused(f"The package is larger than {MAX_BYTES // 1024 // 1024} MB.")
    missing, extra = sorted(set(want) - set(source.sizes)), sorted(set(source.sizes) - set(want) - set(also))
    if missing:
        raise Refused(f"The package is missing {', '.join(missing[:5])}.")
    if extra:
        raise Refused(f"The package holds files it does not list: {', '.join(extra[:5])}.")
    files = {}
    for name, row in want.items():
        data = source.read(name, row["bytes"]) if source.sizes[name] == row["bytes"] else b""
        if len(data) != row["bytes"] or sha256(data) != row["sha256"]:
            raise Refused(f"{row['path']} is not the file the package lists. Download it again.")
        files[row["path"]] = data
    return files


class Package:
    """A checked package. `objects` is object id to content, the part a re-import compares."""

    def __init__(self, kind, digest, source, files, manifest, target=None, notes=()):
        self.kind, self.digest, self.source, self.files, self.manifest = kind, digest, source, files, manifest
        self.target, self.notes = target, list(notes)
        self.layout, self.binary = read_glb(files[LAYOUT], LAYOUT)
        self.collision = read_glb(files[COLLISION], COLLISION)[0] if COLLISION in files else None
        self.nodes, self.pieces, self.objects = {}, {}, {}
        self._content()

    def _content(self):
        rows = self.manifest.get("objects")
        if not isinstance(rows, list) or not 0 < len(rows) <= MAX_OBJECTS or not all(isinstance(r, dict) for r in rows):
            raise Refused("The list of objects cannot be read.")
        found = nodes_by_id(self.layout, LAYOUT)
        solid = nodes_by_id(self.collision, COLLISION, "objectId") if self.collision else {}
        for row in rows:
            key = row.get("id")
            if not isinstance(key, str) or not 0 < len(key) <= 200 or key in self.objects:
                raise Refused("The package has an object with no id, or two with one id.")
            if len(found.get(key, [])) != 1:
                raise Refused(f"{LAYOUT} does not hold {key} exactly once.")
            self.nodes[key] = found[key][0]
            self.pieces[key] = solid.get(key, [])
            self._collision_agrees(key, row)
            self.objects[key] = self._object(key, row)
        if set(found) != set(self.objects) or not set(solid) <= set(self.objects):
            raise Refused("The package's files name objects its list does not.")

    def _collision_agrees(self, key, row):
        """An engine manifest names every collision node of an object. Both must say the same."""
        if self.kind != "engine":
            return
        listed = row.get("collision")
        names = [] if not listed else listed.get("nodes") or [listed.get("node")]
        if names != [self.collision["nodes"][i].get("name") for i in self.pieces[key]]:
            raise Refused(f"{COLLISION} and {ENGINE} disagree about {key}.")

    def _object(self, key, row):
        node = self.layout["nodes"][self.nodes[key]]
        try:
            pose = {"position_m": {k: _finite(row["position_m"][k]) for k in "xyz"},
                    "rotation_deg": {k: _finite(row["rotation_deg"][k]) for k in "xyz"},
                    "size_m": {k: _finite(row["size_m"][k]) for k in ("width", "height", "depth")}}
            name, material = row["name"], material_of(self.layout, node)
            if not isinstance(name, str) or not name or min(pose["size_m"].values()) <= 0:
                raise ValueError
            paint = (material or {}).get("pbrMetallicRoughness", {})
            pieces = [{"shape": self.collision["nodes"][i]["extras"]["shape"], **frames.piece_in_box(pose, self.collision["nodes"][i])}
                      for i in self.pieces[key]]
            lods = row.get("lods") or []
            model = row.get("mesh")
            for path in [*lods, *([model] if model in self.files else [])]:
                read_glb(self.files[path], path)
        except (KeyError, IndexError, TypeError, ValueError, AttributeError):
            raise Refused(f"The package's entry for {key} cannot be read.") from None
        return {"name": name, **pose,
                "material": {"id": node["extras"].get("materialId") if material else None,
                             "look": [paint.get("baseColorFactor"), paint.get("roughnessFactor"), paint.get("metallicFactor")] if material else None},
                "geometry": geometry_digest(self.layout, self.binary, node, LAYOUT),
                # The model, its detail levels and the box it is fitted into: a change to one places it again.
                "model": {"files": [sha256(self.files[path]) for path in (model, *lods)], "box": pose["size_m"]} if model in self.files else None,
                "collision": pieces}

    def row(self, key):
        return next(r for r in self.manifest["objects"] if r["id"] == key)


def _finite(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value or abs(value) > 1e9:
        raise ValueError
    return value


def _open(path):
    return _Folder(path) if os.path.isdir(path) else _Zip(path)


def _expect(digest, expected):
    if expected and expected.strip().lower().removeprefix("sha256").strip(" :") != digest:
        raise Refused("The package does not match the digest it should have.")


def read_take(path, expected_digest=None):
    """A published take: the ZIP from Publish, or the folder it unpacks to."""
    source = _open(path)
    try:
        sealed = _json(source, PUBLICATION)
        manifest = sealed.get("manifest") if isinstance(sealed, dict) else None
        if not isinstance(manifest, dict) or manifest.get("contract") != "scenographist.take-publication/v1":
            raise Refused("This is not a published take that this version can read.")
        digest = digest_of(manifest)
        if sealed.get("digest") != digest or sealed.get("publicationId") != f"pub_{digest[:24]}":
            raise Refused("The published take's description was changed after it was sealed.")
        _expect(digest, expected_digest)
        if manifest.get("frame") != FRAME:
            raise Refused("The published take uses axes or units this version cannot read.")
        files = _listed(source, manifest.get("files"), "files/", (PUBLICATION, RECEIPT))
    finally:
        source.close()
    if LAYOUT not in files:
        raise Refused(f"The package has no {LAYOUT}.")
    take = manifest.get("source")
    return Package("take", digest, _source(take, "sceneRevision", "takeName"), files, manifest)


def read_engine_pack(path, receipt_path, expected_digest=None):
    """An engine pack with its receipt: the receipt itself, or the answer of its address in Studio."""
    try:
        with open(receipt_path, "rb") as file:
            data = file.read(MAX_JSON + 1)
    except OSError:
        raise Refused("Choose the pack's receipt. An engine pack does not list its own digests.") from None
    if len(data) > MAX_JSON:
        raise Refused("The receipt is too large.")
    receipt, stated = read_json(data, "The receipt"), None
    if isinstance(receipt, dict) and "receipt" in receipt:
        if receipt.get("revoked"):
            raise Refused("This receipt was revoked. Ask for the current package.")
        receipt, stated = receipt["receipt"], receipt.get("digest")
    if not isinstance(receipt, dict) or receipt.get("format") != "scenographist.package-receipt/1" or receipt.get("pack") != "engine":
        raise Refused("This is not the receipt of an engine pack.")
    digest = digest_of(receipt)
    if stated is not None and stated != digest:
        raise Refused("The receipt was changed after it was issued.")
    _expect(digest, expected_digest)
    source = _open(path)
    try:
        files = _listed(source, receipt.get("files"), "", ())
    finally:
        source.close()
    for name in (LAYOUT, ENGINE):
        if name not in files:
            raise Refused(f"The package has no {name}.")
    manifest = read_json(files[ENGINE], ENGINE)
    if not isinstance(manifest, dict) or (manifest.get("units"), manifest.get("upAxis"), manifest.get("handedness")) != ("metres", "Y", "right"):
        raise Refused("The engine pack uses axes or units this version cannot read.")
    if manifest.get("collision") != (COLLISION if COLLISION in files else None):
        raise Refused(f"{ENGINE} and the files disagree about collision.")
    at, scene = _source(receipt.get("source"), "revision", None), manifest.get("scene")
    if not isinstance(scene, dict) or (scene.get("id"), scene.get("revision")) != (at["sceneId"], at["revision"]):
        raise Refused("The receipt is for another scene or revision.")
    # A second receipt for the same files is the same content.
    content = digest_of(sorted([name, sha256(data)] for name, data in files.items()))
    notes = [n for n in receipt.get("limitations") or [] if isinstance(n, str)]
    return Package("engine", content, at, files, manifest, manifest.get("engine"), notes)


def _source(raw, revision, name):
    try:
        out = {"sceneId": raw["sceneId"], "revision": raw[revision], "take": raw[name] if name else raw["take"]["name"]}
    except (KeyError, TypeError):
        out = {}
    if not (out and isinstance(out["sceneId"], str) and out["sceneId"] and type(out["revision"]) is int
            and out["revision"] >= 0 and isinstance(out["take"], str)):
        raise Refused("The package does not say which scene and take it came from.")
    return out
