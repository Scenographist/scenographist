"""The Unreal side of an import. NOT YET OPENED IN UNREAL: every call to `unreal` here follows Epic's
documentation and has never run in an editor. The rules, the axes and the checks are in the tested core.

An object is a StaticMeshActor with the object's own place and size. Its collision pieces and, for a
generated object, its model are child actors, so they move with it.
"""
import json
import os
import re
import tempfile

import unreal

from scenographist_core import Refused, frames, glb, package as packages, tags
from scenographist_core.plan import LEDGER

FOLDER = "Scenographist"


def _actors():
    return unreal.get_editor_subsystem(unreal.EditorActorSubsystem)


def _short(text):
    return re.sub(r"[^A-Za-z0-9_]", "_", text)[:60]


def _numbers(v):
    return [round(float(n), 4) for n in v]


def _transform(location, quaternion, scale):
    return unreal.Transform(unreal.Vector(*location), unreal.Quat(*quaternion).rotator(), unreal.Vector(*scale))


class Adapter:
    def __init__(self, scene_id):
        self.scene_id, self.scene_tag = scene_id, tags.write("scene", scene_id)

    # The record sits beside the project, one file for each level and scene, so it can be kept with the project.
    def _record(self):
        level = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world().get_path_name()
        if level.startswith("/Temp/"):
            raise Refused("Save the level first. The record of an import belongs to a saved level.")
        folder = os.path.join(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir()), FOLDER)
        return os.path.join(folder, f"{_short(level.split('.')[0])}-{packages.sha256((level + self.scene_id).encode())[:12]}.json")

    def ledger(self):
        path = self._record()
        if not os.path.exists(path):
            return None
        try:
            with open(path, encoding="utf-8") as file:
                ledger = json.load(file)
            if ledger["format"] != LEDGER or ledger["sceneId"] != self.scene_id:
                raise ValueError
            return ledger
        except (OSError, KeyError, TypeError, ValueError):
            raise Refused("The record of the last import cannot be read.") from None

    def save(self, ledger):
        path = self._record()
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path + ".new", "w", encoding="utf-8") as file:
            json.dump(ledger, file)
        os.replace(path + ".new", path)

    def _mine(self):
        """[(object id, actor)] in the open level."""
        found = []
        for actor in _actors().get_all_level_actors():
            key = tags.read("id", actor.tags)
            if key is not None and self.scene_tag in {str(t).lower() for t in actor.tags}:
                found.append((key, actor))
        return found

    def _find(self, key):
        return next(actor for k, actor in self._mine() if k == key)

    @staticmethod
    def _children(actor, kind):
        return [a for a in actor.get_attached_actors() if tags.read("part", a.tags) == kind]

    def observe(self):
        out = []
        for key, actor in self._mine():
            place, component = actor.get_actor_transform(), actor.static_mesh_component
            turn = place.rotation if isinstance(place.rotation, unreal.Quat) else place.rotation.quaternion()
            fields = {"name": actor.get_actor_label(), **frames.from_unreal(
                [place.translation.x, place.translation.y, place.translation.z], [turn.x, turn.y, turn.z, turn.w],
                [place.scale3d.x, place.scale3d.y, place.scale3d.z])}
            fields["geometry"] = component.static_mesh.get_path_name() if component.static_mesh else None
            fields["material"] = {"id": {"local": [m.get_path_name() if m else None for m in component.get_materials()]}, "look": None}
            fields["model"] = [[*self._part(a), a.static_mesh_component.static_mesh.get_num_lods()]
                               for a in self._children(actor, "model") if a.static_mesh_component.static_mesh]
            fields["collision"] = sorted((self._part(a) for a in self._children(actor, "collision")), key=str)
            out.append({"id": key, "fields": fields})
        return out

    @staticmethod
    def _part(actor):
        root, mesh = actor.root_component, actor.static_mesh_component.static_mesh
        at, size = root.get_editor_property("relative_location"), root.get_editor_property("relative_scale3d")
        turn = root.get_editor_property("relative_rotation")
        return [mesh.get_path_name() if mesh else None, _numbers([at.x, at.y, at.z]), _numbers([turn.roll, turn.pitch, turn.yaw]), _numbers([size.x, size.y, size.z])]

    def bring(self, package, ids):
        # A folder of its own for every import: nothing already in the project is replaced.
        root = f"/Game/{FOLDER}/{_short(self.scene_id)}/r{package.source['revision']}_{package.digest[:8]}"
        count = 1
        while unreal.EditorAssetLibrary.does_directory_exist(f"{root}_{count}"):
            count += 1
        root, before = f"{root}_{count}", set(_actors().get_all_level_actors())
        try:
            with tempfile.TemporaryDirectory(prefix="scenographist-") as folder:
                looks = self._scene(package, packages.LAYOUT, {package.nodes[k]: f"scn_{i}" for i, k in enumerate(ids)}, folder, root)
                names = {n: f"scncol_{i}_{j}" for i, k in enumerate(ids) for j, n in enumerate(package.pieces[k])}
                solids = self._scene(package, packages.COLLISION, names, folder, root) if names else {}
                out = {}
                for i, key in enumerate(ids):
                    pieces = [solids.get(names[n]) for n in package.pieces[key]]
                    if f"scn_{i}" in looks and None not in pieces:
                        out[key] = {"actor": looks[f"scn_{i}"], "pieces": pieces, "model": self._model(package, key, folder, f"{root}/model_{i}")}
        except Exception:
            _actors().destroy_actors([a for a in _actors().get_all_level_actors() if a not in before])
            raise
        kept = {a for h in out.values() for a in (h["actor"], *h["pieces"])}
        _actors().destroy_actors([a for a in _actors().get_all_level_actors() if a not in before and a not in kept])
        return out

    @staticmethod
    def _scene(package, name, names, folder, root):
        """Imports a copy of one file into the level. Returns the static mesh actors by node name."""
        path = os.path.join(folder, name.split("/")[-1])
        with open(path, "wb") as file:
            file.write(glb.import_copy(package.files[name], name, names))
        before = set(_actors().get_all_level_actors())
        settings = unreal.ImportAssetParameters()
        settings.is_automated = True
        source = unreal.InterchangeManager.create_source_data(path)
        if not unreal.InterchangeManager.get_interchange_manager_scripted().import_scene(f"{root}/{name.split('/')[-1][:-4]}", source, settings):
            raise Refused(f"Unreal could not import {name}. Nothing in the level was changed.")
        found, wanted = {}, set(names.values())
        for actor in _actors().get_all_level_actors():
            label = actor.get_actor_label()
            if actor not in before and isinstance(actor, unreal.StaticMeshActor) and label in wanted:
                if label in found:
                    raise Refused(f"Unreal made two actors for one object of {name}. Nothing in the level was changed.")
                found[label] = actor
        return found

    def _model(self, package, key, folder, root):
        """The generated model with its detail levels, as one static mesh, or None."""
        row = package.row(key)
        if not package.objects[key]["model"]:
            return None
        meshes = [self._mesh(package.files[path], folder, f"{root}_lod{level}") for level, path in enumerate([row["mesh"], *row["lods"]])]
        editor = unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem)
        for level, mesh in enumerate(meshes[1:], 1):
            if editor.set_lod_from_static_mesh(meshes[0], level, mesh, 0, True) != level:
                raise Refused(f"Unreal could not add detail level {level} of {key}. Nothing in the level was changed.")
        return meshes[0]

    @staticmethod
    def _mesh(data, folder, root):
        path = os.path.join(folder, "model.glb")
        with open(path, "wb") as file:
            file.write(data)
        task = unreal.AssetImportTask()
        task.filename, task.destination_path, task.automated, task.save, task.replace_existing = path, root, True, False, False
        unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
        meshes = [a for a in map(unreal.load_asset, task.imported_object_paths) if isinstance(a, unreal.StaticMesh)]
        if len(meshes) != 1:
            raise Refused(f"A generated model arrived as {len(meshes)} meshes, and one is needed. Turn on Combine Static Meshes in the "
                          "project's Interchange settings. Nothing in the level was changed.")
        return meshes[0]

    def discard(self, handles):
        _actors().destroy_actors([a for h in handles for a in (h["actor"], *h["pieces"])])

    def _attach(self, actor, part, kind, position, scale):
        part.tags = [tags.write("part", kind)]
        part.set_actor_label(f"{actor.get_actor_label()} {kind}")
        part.root_component.set_mobility(unreal.ComponentMobility.STATIC)
        rule = unreal.AttachmentRule.KEEP_RELATIVE
        part.attach_to_actor(actor, "", rule, rule, rule, False)
        part.set_actor_relative_transform(_transform([100 * v for v in frames.swap_up(position)], [0, 0, 0, 1], frames.swap_up(scale)), False, False)

    def _solids(self, actor, handle, content):
        _actors().destroy_actors(self._children(actor, "collision"))
        actor.static_mesh_component.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION)
        for part, piece in zip(handle["pieces"], content["collision"]):
            mesh = part.static_mesh_component.static_mesh
            # The piece's own faces are the solid. A ramp's slope would be lost in a generated box.
            mesh.get_editor_property("body_setup").set_editor_property("collision_trace_flag", unreal.CollisionTraceFlag.CTF_USE_COMPLEX_AS_SIMPLE)
            part.static_mesh_component.set_collision_profile_name("BlockAll")
            part.set_actor_hidden_in_game(True)
            part.set_is_temporarily_hidden_in_editor(True)
            self._attach(actor, part, "collision", piece["position"], piece["scale"])

    def _show_model(self, actor, mesh, content):
        """Puts a model in its object's box as Studio does. With a model, the box itself is not drawn."""
        _actors().destroy_actors(self._children(actor, "model"))
        actor.static_mesh_component.set_visibility(mesh is None)
        if mesh is None:
            return
        box = mesh.get_bounding_box()
        fit = frames.fit_in_box(content["size_m"], *([v / 100 for v in frames.swap_up([c.x, c.y, c.z])] for c in (box.min, box.max)))
        part = _actors().spawn_actor_from_object(mesh, unreal.Vector(0, 0, 0))
        part.static_mesh_component.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION)
        self._attach(actor, part, "model", fit["position"], fit["scale"])

    def _place(self, actor, pose):
        at = frames.to_unreal(pose)
        actor.set_actor_transform(_transform(at["location"], at["rotation"], at["scale"]), False, False)

    def add(self, key, handle, content):
        actor = handle["actor"]
        actor.detach_from_actor()
        actor.tags = [tags.write("id", key), self.scene_tag]
        actor.set_actor_label(content["name"])
        actor.set_folder_path(FOLDER)
        self._place(actor, content)
        self._solids(actor, handle, content)
        self._show_model(actor, handle["model"], content)

    def update(self, key, handle, content, fields):
        actor, fields = self._find(key), set(fields)
        actor.modify()
        if "name" in fields:
            actor.set_actor_label(content["name"])
        pose = {"position_m", "rotation_deg", "size_m"}
        if fields & pose:
            now = next(o["fields"] for o in self.observe() if o["id"] == key)
            self._place(actor, {k: (content if k in fields else now)[k] for k in pose})
        if handle:
            new = handle["actor"].static_mesh_component
            if "geometry" in fields:
                actor.static_mesh_component.set_static_mesh(new.static_mesh)
            if fields & {"geometry", "material"}:
                keep = [] if "material" in fields else actor.static_mesh_component.get_materials()
                for slot, material in enumerate(keep or new.get_materials()):
                    actor.static_mesh_component.set_material(slot, material)
            if "collision" in fields:
                self._solids(actor, handle, content)
            else:
                _actors().destroy_actors(handle["pieces"])
            _actors().destroy_actor(handle["actor"])
            if "model" in fields:
                self._show_model(actor, handle["model"], content)

    def remove(self, key):
        actor = self._find(key)
        _actors().destroy_actors([*self._children(actor, "collision"), *self._children(actor, "model"), actor])

    def stamp(self, key, digest):
        actor = self._find(key)
        actor.tags = [t for t in actor.tags if not str(t).lower().startswith("scenographist.take=")] + [tags.write("take", digest)]
