"""A made-up published take and engine pack, built here without the production writers. Synthetic data only."""
import json
import math
import struct
import sys
import zipfile
from pathlib import Path

INTEGRATIONS = Path(__file__).resolve().parents[2]
ROOT = INTEGRATIONS.parent
sys.path.insert(0, str(INTEGRATIONS / "core"))

from scenographist_core import glb  # noqa: E402
from scenographist_core.canonical import digest_of, sha256  # noqa: E402

FRAME = {"units": "metres", "upAxis": "Y", "handedness": "right", "rotation": {"units": "degrees", "order": "XYZ"}, "size": "extents"}


TURN = [0, math.sin(math.radians(15)), 0, math.cos(math.radians(15))]  # 30 degrees about Y, as objects() has it.


def layout(ids, key="id", at=None, **extras):
    points = struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0)
    nodes = [{"name": f"UCX_{i}", "mesh": 0, "translation": list((at or {}).get(i, {"x": n, "y": 0.45, "z": 1e-7}).values()), "rotation": TURN, "scale": [1, 2, 3],
              "extras": {key: i, "materialId": "mat_oak", **extras}} for n, i in enumerate(ids)]
    return glb.write_glb({"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": list(range(len(nodes)))}], "nodes": nodes,
                          "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "material": 0}]}],
                          "materials": [{"name": "Oak", "extras": {"materialId": "mat_oak"}, "pbrMetallicRoughness": {"baseColorFactor": [1, 0, 0, 1], "roughnessFactor": 0.5, "metallicFactor": 0}}],
                          "buffers": [{"byteLength": 36}], "bufferViews": [{"buffer": 0, "byteLength": 36}],
                          "accessors": [{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"}]}, points)


def objects(ids, **over):
    return [{"id": i, "name": f"Box {i}", "position_m": {"x": n, "y": 0.45, "z": 1e-7}, "rotation_deg": {"x": 0, "y": 30, "z": 0},
             "size_m": {"width": 1, "height": 2, "depth": 3}, "materialId": "mat_oak", **over.get(i, {})} for n, i in enumerate(ids)]


def listed(files):
    return [{"path": p, "bytes": len(d), "sha256": sha256(d)} for p, d in files.items()]


def take(ids=("a", "b"), revision=1, change=None, **over):
    """The entries of a published take's ZIP. `change` edits the manifest before it is sealed."""
    files = {"engine/scene.glb": layout(ids), "materials.json": b"{}"}
    manifest = {"contract": "scenographist.take-publication/v1", "source": {"sceneId": "scn", "sceneRevision": revision, "takeName": f"Take {revision}"},
                "frame": FRAME, "objects": objects(ids, **over), "files": listed(files)}
    if change:
        change(manifest)
    digest = digest_of(manifest)
    sealed = {"publicationId": f"pub_{digest[:24]}", "digest": digest, "manifest": manifest}
    return {"publication.json": json.dumps(sealed).encode(), "receipt.json": b"{}", **{f"files/{p}": d for p, d in files.items()}}


def engine(ids=("a", "b"), revision=1, target="ue5", models=(), **over):
    """The entries of an engine pack's ZIP, and its receipt."""
    at = {o["id"]: o["position_m"] for o in objects(ids, **over)}
    solid = layout(ids, "objectId", at, shape="box")
    rows = [{**o, "mesh": f"models/{o['id']}.glb" if o["id"] in models else None, "lods": [f"engine/lods/{o['id']}_lod1.glb"] if o["id"] in models else [],
             "collision": {"node": f"UCX_{o['id']}"}} for o in objects(ids, **over)]
    manifest = {"scene": {"id": "scn", "revision": revision}, "engine": target, "units": "metres", "upAxis": "Y", "handedness": "right",
                "collision": "engine/collision.glb", "objects": rows}
    files = {"engine/scene.glb": layout(ids, at=at), "engine/collision.glb": solid, "engine/manifest.json": json.dumps(manifest).encode()}
    files |= {path: layout(["model"]) for row in rows if row["mesh"] for path in (row["mesh"], *row["lods"])}
    receipt = {"format": "scenographist.package-receipt/1", "pack": "engine", "source": {"sceneId": "scn", "revision": revision, "take": {"name": "Take"}},
               "files": listed(files), "limitations": ["Lights are left out."]}
    return files, receipt


def write_zip(path, entries):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in entries.items() if isinstance(entries, dict) else entries:
            archive.writestr(name, data)
    return str(path)


class FakeEditor:
    """An adapter over a plain list. It behaves like an editor that numbers repeated names."""

    def __init__(self, brings=lambda ids: ids):
        self.items, self.saved, self.brings, self.calls = [], None, brings, []

    def observe(self):
        return [{"id": o["id"], "fields": dict(o["fields"])} for o in self.items]

    def bring(self, _package, ids):
        self.calls.append(("bring", sorted(ids)))
        return {key: object() for key in self.brings(ids)}

    def discard(self, handles):
        self.calls.append(("discard", len(handles)))

    def add(self, key, _handle, content):
        fields = {f: content[f] for f in ("name", "position_m", "rotation_deg", "size_m", "material", "geometry")}
        if any(o["fields"]["name"] == fields["name"] for o in self.items):
            fields["name"] += ".001"
        self.items.append({"id": key, "fields": fields, "take": None})

    def update(self, key, handle, content, fields):
        self.calls.append(("update", key, tuple(fields), handle is not None))
        self.find(key)["fields"].update({f: content[f] for f in fields if f in self.find(key)["fields"]})

    def remove(self, key):
        self.items.remove(self.find(key))

    def stamp(self, key, digest):
        self.find(key)["take"] = digest

    def save(self, ledger):
        self.saved = json.loads(json.dumps(ledger))

    def find(self, key):
        return next(o for o in self.items if o["id"] == key)


