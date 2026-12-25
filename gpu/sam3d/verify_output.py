"""Checks reconstructed GLB files away from the machine that made them (#479).

The GPU node must not grade its own output. This reads files only, with
Python's standard library and none of the handler's code: the digest is the
one the control plane stored, the file is self-contained, and its triangles use
real, finite corners. It says nothing about whether the shape looks right.

    python gpu/sam3d/verify_output.py chair-1.glb --sha256 <stored digest>
"""

import argparse
import hashlib
import json
import math
from pathlib import Path
import struct

MAX_BYTES = 100 * 1024 * 1024
MAX_JSON = 4 * 1024 * 1024
MAX_CORNERS = 5_000_000
SIZES = {5121: ("B", 1), 5123: ("H", 2), 5125: ("I", 4), 5126: ("f", 4)}


class Refused(ValueError):
    pass


def need(ok, message):
    if not ok:
        raise Refused(message)


def whole(value, low=0):
    return isinstance(value, int) and not isinstance(value, bool) and value >= low


def chunks(data):
    need(20 <= len(data) <= MAX_BYTES, "size is not between 20 bytes and 100 MiB")
    need(data[:4] == b"glTF" and struct.unpack_from("<II", data, 4) == (2, len(data)), "not a GLB 2 file of this length")
    at, found = 12, []
    while at < len(data):
        need(at + 8 <= len(data), "a chunk is cut off")
        length, kind = struct.unpack_from("<I4s", data, at)
        need(length % 4 == 0 and at + 8 + length <= len(data), "a chunk is cut off")
        found.append((kind, data[at + 8 : at + 8 + length]))
        at += 8 + length
    need([k for k, _ in found] == [b"JSON", b"BIN\0"], "expected one JSON and one binary chunk")
    need(len(found[0][1]) <= MAX_JSON, "the description is too large")
    return found[0][1], found[1][1]


def item(doc, kind, index):
    """An entry by number. A negative or missing number is refused, not read from the end."""
    values = doc.get(kind)
    need(isinstance(values, list) and whole(index) and index < len(values) and isinstance(values[index], dict), f"{kind}: no entry {index}")
    return values[index]


def read(doc, binary, index, width, kinds):
    """The numbers of one accessor, in rows of `width`."""
    a = item(doc, "accessors", index)
    need(a.get("type") == {1: "SCALAR", 3: "VEC3"}[width] and a.get("componentType") in kinds and "sparse" not in a, "an accessor has an unexpected type")
    need(whole(a.get("count"), 1) and a["count"] <= MAX_CORNERS, "an accessor is empty or too long")
    view = item(doc, "bufferViews", a.get("bufferView"))
    need(view.get("buffer") == 0, "data outside the file's own buffer")
    letter, size = SIZES[a["componentType"]]
    row = width * size
    step, start, length, offset = view.get("byteStride", row), view.get("byteOffset", 0), view.get("byteLength"), a.get("byteOffset", 0)
    need(whole(step, row) and whole(start) and whole(length, 1) and whole(offset), "a buffer view has a bad size")
    need(start + length <= len(binary) and offset + step * (a["count"] - 1) + row <= length, "data runs past the end of the buffer")
    form = struct.Struct(f"<{width}{letter}")
    return [form.unpack_from(binary, start + offset + step * i) for i in range(a["count"])]


def verify(data, sha256):
    """Facts about one file, or Refused with the reason."""
    digest = hashlib.sha256(data).hexdigest()
    need(digest == sha256, "the digest is not the stored one")
    text, binary = chunks(data)
    try:
        doc = json.loads(text, parse_constant=lambda name: need(False, f"{name} in the description"))
    except (ValueError, RecursionError) as error:
        raise error if isinstance(error, Refused) else Refused("the description is not JSON") from None
    need(isinstance(doc, dict) and isinstance(doc.get("asset"), dict) and doc["asset"].get("version") == "2.0", "not glTF 2.0")
    need(not doc.get("extensionsRequired"), "needs an extension to be read")
    buffers = doc.get("buffers")
    need(isinstance(buffers, list) and len(buffers) == 1 and isinstance(buffers[0], dict) and "uri" not in buffers[0], "expected one buffer, inside the file")
    images = doc.get("images", [])
    need(isinstance(images, list) and all(isinstance(i, dict) and "uri" not in i for i in images), "an image is outside the file")
    meshes = doc.get("meshes")
    need(isinstance(meshes, list) and meshes, "no mesh")
    corners = triangles = 0
    low, high = [math.inf] * 3, [-math.inf] * 3
    for mesh in meshes:
        primitives = mesh.get("primitives") if isinstance(mesh, dict) else None
        need(isinstance(primitives, list) and primitives, "a mesh without triangles")
        for p in primitives:
            need(isinstance(p, dict) and p.get("mode", 4) == 4 and isinstance(p.get("attributes"), dict), "not made of triangles")
            points = read(doc, binary, p["attributes"].get("POSITION"), 3, {5126})
            need(all(math.isfinite(x) for point in points for x in point), "a corner is not a finite number")
            order = [i for (i,) in read(doc, binary, p["indices"], 1, {5121, 5123, 5125})] if "indices" in p else range(len(points))
            need(len(order) % 3 == 0 and max(order) < len(points), "a triangle uses a corner that does not exist")
            corners += len(points)
            triangles += len(order) // 3
            need(corners <= MAX_CORNERS and triangles <= MAX_CORNERS, "too many corners or triangles")
            for k in range(3):
                low[k] = min(low[k], min(point[k] for point in points))
                high[k] = max(high[k], max(point[k] for point in points))
    size = [b - a for a, b in zip(low, high)]
    need(sum(s > 0 for s in size) >= 2, "the shape has no extent")
    return {"sha256": digest, "bytes": len(data), "meshes": len(meshes), "corners": corners, "triangles": triangles, "size": size}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description="Check one reconstructed GLB file away from the GPU node")
    p.add_argument("file", type=Path)
    p.add_argument("--sha256", required=True, help="the digest the control plane stored")
    args = p.parse_args()
    try:
        need(args.file.stat().st_size <= MAX_BYTES, "larger than 100 MiB")
        print(json.dumps({"state": "well-formed", **verify(args.file.read_bytes(), args.sha256)}, indent=2))
    except Refused as error:
        print(json.dumps({"state": "refused", "reason": str(error)}))
        raise SystemExit(1)
