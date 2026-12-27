"""The Blender side of an import: thin calls that core/apply.py makes. The rules are in the core."""
import hashlib
import json
import os
import tempfile

import bpy
import mathutils

from .scenographist_core import Refused, frames, glb, package as packages
from .scenographist_core.plan import LEDGER

ID, SCENE, TAKE, RECORD = "scenographist_id", "scenographist_scene", "scenographist_take", "scenographist_ledger"
DEFAULT, LOOK = "scenographist_default", "scenographist_look"
POSE = ("position_m", "rotation_deg", "size_m")
UNREADABLE = "unreadable"


def _look(material):
    """The three values a take carries, as Blender holds them now."""
    shader = next((n for n in material.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None) if material.node_tree else None
    if shader is None:
        return "other"
    values = []
    for name in ("Base Color", "Roughness", "Metallic"):
        socket = shader.inputs[name]
        values.append("linked" if socket.is_linked else list(socket.default_value) if name == "Base Color" else socket.default_value)
    return values


def _shape(mesh):
    corners, faces = [0.0] * (3 * len(mesh.vertices)), [0] * len(mesh.loops)
    mesh.vertices.foreach_get("co", corners)
    mesh.loops.foreach_get("vertex_index", faces)
    return hashlib.sha256(repr((corners, faces, [p.loop_total for p in mesh.polygons])).encode()).hexdigest()


def _materials(obj):
    """The materials its faces really use. A slot may belong to the object or to its mesh."""
    slots = [s.material for s in obj.material_slots]
    used = {p.material_index for p in obj.data.polygons}
    return {slots[i] if i < len(slots) else None for i in used}


def _drop(objects):
    meshes = {o.data for o in objects if o.type == "MESH"}
    for obj in objects:
        bpy.data.objects.remove(obj, do_unlink=True)
    for mesh in meshes:
        if not mesh.users:
            bpy.data.meshes.remove(mesh)


class Adapter:
    def __init__(self, context, scene_id):
        self.context, self.scene_id = context, scene_id

    def _collection(self):
        found = [c for c in self.context.scene.collection.children_recursive if c.get(SCENE) == self.scene_id]
        if len(found) > 1:
            raise Refused("Two collections here hold the record of this scene. Delete the copy and try again.")
        return found[0] if found else None

    def ledger(self):
        collection = self._collection()
        if collection is None or RECORD not in collection:
            return None
        try:
            ledger = json.loads(collection[RECORD])
            if ledger["format"] != LEDGER or ledger["sceneId"] != self.scene_id:
                raise ValueError
            return ledger
        except (KeyError, TypeError, ValueError):
            raise Refused("The record of the last import cannot be read.") from None

    def save(self, ledger):
        self._collection()[RECORD] = json.dumps(ledger, separators=(",", ":"))

    def _mine(self):
        return [o for o in self.context.scene.objects if o.get(SCENE) == self.scene_id and isinstance(o.get(ID), str)]

    def _find(self, key):
        return next(o for o in self._mine() if o[ID] == key)

    def observe(self):
        self.context.view_layer.update()
        out = []
        for obj in self._mine():
            fields = {"name": obj.name, **(frames.from_blender(obj.matrix_world) or dict.fromkeys(POSE, UNREADABLE))}
            if obj.type == "MESH":
                fields["geometry"], used = _shape(obj.data), _materials(obj)
                material = next(iter(used)) if len(used) == 1 else None
                key = {"local": "several"} if len(used) > 1 else None if material is None or DEFAULT in material else material.get("materialId", {"local": material.name})
                fields["material"] = {"id": key, "look": _look(material) if material else None}
            out.append({"id": obj[ID], "fields": fields})
        return out

    def bring(self, package, ids):
        names = {package.nodes[key]: f"scn_{i}" for i, key in enumerate(ids)}
        data = glb.import_copy(package.files[packages.LAYOUT], packages.LAYOUT, names)
        objects, materials = set(bpy.data.objects), set(bpy.data.materials)
        with tempfile.TemporaryDirectory(prefix="scenographist-") as folder:
            path = os.path.join(folder, "scene.glb")
            with open(path, "wb") as file:
                file.write(data)
            try:
                bpy.ops.import_scene.gltf(filepath=path)
            except RuntimeError:
                _drop(set(bpy.data.objects) - objects)
                raise Refused("Blender could not import the take. Nothing was changed.") from None
        brought = set(bpy.data.objects) - objects
        handles = {o["id"]: o for o in brought if o.get("id") in ids}
        _drop(brought - set(handles.values()))
        self._share_materials(set(bpy.data.materials) - materials)
        return handles

    def _share_materials(self, fresh):
        """One Blender material for each of the take's. An earlier one is reused only while nobody has changed it."""
        for material in fresh:
            key, look = material.get("materialId"), json.dumps(_look(material))
            if key is None:
                material[DEFAULT] = True
            twin = next((m for m in bpy.data.materials if m not in fresh and m.get(SCENE) == self.scene_id
                         and m.get("materialId") == key and m.get(LOOK) == look and json.dumps(_look(m)) == look), None)
            if twin:
                material.user_remap(twin)
                bpy.data.materials.remove(material)
            else:
                material[SCENE], material[LOOK] = self.scene_id, look

    def discard(self, handles):
        _drop(handles)

    def _adopt(self, key, obj):
        collection = self._collection()
        if collection is None:
            collection = bpy.data.collections.new("Scenographist")
            collection[SCENE] = self.scene_id
            self.context.scene.collection.children.link(collection)
        for old in list(obj.users_collection):
            old.objects.unlink(obj)
        collection.objects.link(obj)
        obj[ID], obj[SCENE] = key, self.scene_id
        obj.rotation_mode = "XYZ"

    def add(self, key, handle, content):
        self._adopt(key, handle)
        handle.name = content["name"]
        handle.matrix_world = mathutils.Matrix(frames.to_blender(content))

    def update(self, key, handle, content, fields):
        obj = self._find(key)
        if handle and handle.type != obj.type:  # A wall opening draws nothing, so it is an empty, not a mesh.
            self._adopt(key, handle)
            handle.matrix_world = obj.matrix_world
            for child in obj.children:
                place = child.matrix_world.copy()
                child.parent = handle
                child.matrix_world = place
            name = obj.name
            _drop([obj])
            handle.name, obj, handle = name, handle, None
        if set(fields) & set(POSE):
            pose = frames.from_blender(obj.matrix_world) or content
            obj.matrix_world = mathutils.Matrix(frames.to_blender({k: content[k] if k in fields else pose[k] for k in POSE}))
        if "name" in fields:
            obj.name = content["name"]
        if not handle:
            return
        if obj.type == "MESH":
            theirs = next(iter(_materials(handle)), None)
            ours = next(iter(_materials(obj)), None)
            if "geometry" in fields:
                old, obj.data = obj.data, handle.data
                if not old.users:
                    bpy.data.meshes.remove(old)
            if set(fields) & {"geometry", "material"}:
                obj.data.materials.clear()
                obj.data.materials.append(theirs if "material" in fields else ours)
                obj.data.polygons.foreach_set("material_index", [0] * len(obj.data.polygons))
        _drop([handle])

    def remove(self, key):
        _drop([self._find(key)])

    def stamp(self, key, digest):
        self._find(key)[TAKE] = digest
