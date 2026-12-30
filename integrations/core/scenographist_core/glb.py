"""Reads what the importers need from the layout and collision GLB files, and writes the copy an editor imports."""
import copy
import json
import struct

from . import Refused
from .canonical import read_json, sha256

WIDTH = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
PARTS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT2": 4, "MAT3": 9, "MAT4": 16}


def read_glb(data, path):
    """The JSON document and the binary chunk of a self-contained GLB 2 file."""
    try:
        magic, version, length, size, kind = struct.unpack_from("<IIIII", data)
        if (magic, version, length, kind) != (0x46546C67, 2, len(data), 0x4E4F534A) or 20 + size > length:
            raise ValueError
        doc, rest = read_json(data[20:20 + size], path), data[20 + size:]
        binary = b""
        if rest:
            size, kind = struct.unpack_from("<II", rest)
            if kind != 0x004E4942 or 8 + size != len(rest):
                raise ValueError
            binary = rest[8:]
    except (ValueError, struct.error):
        raise Refused(f"{path} is not a complete GLB 2 file.") from None
    if not isinstance(doc, dict):
        raise Refused(f"{path} is not a complete GLB 2 file.")
    # An importer would follow these out of the package.
    for part in ("buffers", "images"):
        for item in _list(doc, part, path):
            if item.get("uri") is not None:
                raise Refused(f"{path} points to a file outside itself.")
    return doc, binary


def write_glb(doc, binary):
    text = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    text += b" " * (-len(text) % 4)
    binary += b"\0" * (-len(binary) % 4)
    body = struct.pack("<II", len(text), 0x4E4F534A) + text + struct.pack("<II", len(binary), 0x004E4942) + binary
    return struct.pack("<III", 0x46546C67, 2, 12 + len(body)) + body


def _list(doc, name, path):
    value = doc.get(name, [])
    if not isinstance(value, list) or not all(isinstance(v, dict) for v in value):
        raise Refused(f"{path} has a {name} list that cannot be read.")
    return value


def nodes_by_id(doc, path, key="id"):
    """Object id to the indexes of its nodes, in file order."""
    out = {}
    for index, node in enumerate(_list(doc, "nodes", path)):
        extras = node.get("extras")
        owner = extras.get(key) if isinstance(extras, dict) else None
        if isinstance(owner, str):
            out.setdefault(owner, []).append(index)
    return out


def material_of(doc, node):
    """The glTF material a layout node is drawn with, or None when it draws nothing."""
    if "mesh" not in node:
        return None
    return doc["materials"][doc["meshes"][node["mesh"]]["primitives"][0]["material"]]


def geometry_digest(doc, binary, node, path):
    """SHA-256 over the node's corners and faces, so a cut wall is a change and a moved box is not."""
    if "mesh" not in node:
        return None
    parts = []
    try:
        for primitive in doc["meshes"][node["mesh"]]["primitives"]:
            for index in (primitive["attributes"]["POSITION"], primitive.get("indices")):
                if index is None:
                    parts.append(b"-")
                    continue
                accessor = doc["accessors"][index]
                view = doc["bufferViews"][accessor["bufferView"]]
                start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
                size = accessor["count"] * WIDTH[accessor["componentType"]] * PARTS[accessor["type"]]
                if "byteStride" in view or "sparse" in accessor or start < 0 or size <= 0 or start + size > len(binary):
                    raise ValueError
                parts.append(f"{accessor['componentType']} {accessor['type']} {size};".encode() + binary[start:start + size])
    except (KeyError, IndexError, TypeError, ValueError):
        raise Refused(f"{path} has a mesh that cannot be read.") from None
    return sha256(b"".join(parts))


def import_copy(data, path, names):
    """A copy of the file for the editor's importer, holding only the named nodes.

    `names` is node index to name. Every node keeps its own place, becomes a root and gets a mesh of its
    own. The importer then cannot rename, merge or share anything between two objects, and a name such as
    UCX_floor has no special meaning. Corners and materials are the file's own.
    """
    doc, binary = read_glb(data, path)
    doc = copy.deepcopy(doc)
    nodes, meshes = [], []
    for index, name in names.items():
        node = {k: v for k, v in doc["nodes"][index].items() if k != "children"}
        node["name"] = name
        if "mesh" in node:
            meshes.append({**doc["meshes"][node["mesh"]], "name": name})
            node["mesh"] = len(meshes) - 1
        nodes.append(node)
    doc["nodes"], doc["meshes"] = nodes, meshes
    doc["scene"], doc["scenes"] = 0, [{"name": "Scenographist", "nodes": list(range(len(nodes)))}]
    if not meshes:
        del doc["meshes"]
    return write_glb(doc, binary)
