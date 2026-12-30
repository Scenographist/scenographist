"""Runs the Unreal adapter against a stand-in for the `unreal` module, written here from Epic's documentation.

This shows that the Python runs and hands the core's answers on. It says NOTHING about Unreal: no editor, no
importer and no engine call was used. The plugin has not yet been opened in Unreal.
"""
import json
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

import support
from scenographist_core import Refused, frames, glb

PLUGIN = support.INTEGRATIONS / "unreal/Scenographist/Content/Python"


class Bag:
    def __init__(self, **values):
        self.__dict__.update(values)

    def get_editor_property(self, name):
        return getattr(self, name)

    def set_editor_property(self, name, value):
        setattr(self, name, value)


class Vector:
    def __init__(self, x=0, y=0, z=0):
        self.x, self.y, self.z = x, y, z


class Quat(Vector):
    def __init__(self, x, y, z, w):
        super().__init__(x, y, z)
        self.w, self.roll, self.pitch, self.yaw = w, x, y, z

    def rotator(self):
        return self

    quaternion = rotator


class Transform:
    def __init__(self, translation, rotation, scale3d):
        self.translation, self.rotation, self.scale3d = translation, rotation, scale3d


class Mesh(Bag):
    lods = 1

    def get_path_name(self):
        return self.path

    def get_num_lods(self):
        return self.lods

    def get_bounding_box(self):
        return Bag(min=Vector(0, 0, 0), max=Vector(100, 200, 50))


class Actor:
    def __init__(self, world, label, mesh):
        self.world, self.label, self.tags, self.parent, self.hidden = world, label, [], None, False
        self.place = Transform(Vector(), Quat(0, 0, 0, 1), Vector(1, 1, 1))
        component = self.static_mesh_component = Bag(static_mesh=mesh, materials=["Oak"], visible=True, collision=None)
        component.get_materials = lambda: [Bag(get_path_name=lambda m=m: m) for m in component.materials]
        component.set_material = lambda i, m: component.materials.__setitem__(i, m.get_path_name())
        component.set_static_mesh = lambda m: setattr(component, "static_mesh", m)
        component.set_visibility = lambda v: setattr(component, "visible", v)
        component.set_collision_enabled = component.set_collision_profile_name = lambda v: setattr(component, "collision", v)
        world.append(self)

    root_component = property(lambda self: Bag(relative_location=self.place.translation, relative_rotation=self.place.rotation,
                                               relative_scale3d=self.place.scale3d, set_mobility=lambda _: None))
    get_actor_label = lambda self: self.label
    set_actor_label = lambda self, label: setattr(self, "label", label)
    get_actor_transform = lambda self: self.place
    get_attached_actors = lambda self: [a for a in self.world if a.parent is self]
    attach_to_actor = lambda self, parent, *_: setattr(self, "parent", parent)
    set_actor_hidden_in_game = lambda self, value: setattr(self, "hidden", value)
    set_folder_path = set_is_temporarily_hidden_in_editor = lambda self, _: None
    detach_from_actor = modify = lambda self: None

    def set_actor_transform(self, place, *_):
        self.place = place

    set_actor_relative_transform = set_actor_transform


def stand_in(project):
    """The names the adapter uses. mock answers for the enums."""
    world, assets, loses = [], {}, set()
    unreal = mock.MagicMock()
    unreal.Vector, unreal.Quat, unreal.Transform, unreal.StaticMeshActor, unreal.StaticMesh = Vector, Quat, Transform, Actor, Mesh

    def destroy(actors):
        for actor in actors:
            world.remove(actor)

    def import_scene(folder, path, _settings):
        for node in glb.read_glb(Path(path).read_bytes(), path)[0]["nodes"]:
            if node["name"] not in loses:
                Actor(world, node["name"], Mesh(path=f"{folder}/{node['name']}", body_setup=Bag()))
        return True

    def import_tasks(tasks):
        for task in tasks:
            assets[task.destination_path] = Mesh(path=task.destination_path)
            task.imported_object_paths = [task.destination_path]

    def set_lod(target, level, _mesh, *_):
        target.lods = level + 1
        return level

    actors = Bag(get_all_level_actors=lambda: list(world), destroy_actors=destroy, destroy_actor=lambda a: destroy([a]),
                 spawn_actor_from_object=lambda mesh, _: Actor(world, "new", mesh))
    editor = Bag(get_editor_world=lambda: Bag(get_path_name=lambda: "/Game/Maps/Stage.Stage"))
    systems = {unreal.EditorActorSubsystem: actors, unreal.UnrealEditorSubsystem: editor, unreal.StaticMeshEditorSubsystem: Bag(set_lod_from_static_mesh=set_lod)}
    unreal.get_editor_subsystem = systems.__getitem__
    unreal.Paths.convert_relative_path_to_full.return_value = project
    unreal.EditorAssetLibrary.does_directory_exist.return_value = False
    unreal.InterchangeManager.create_source_data = lambda path: path
    unreal.InterchangeManager.get_interchange_manager_scripted.return_value = Bag(import_scene=import_scene)
    unreal.AssetImportTask = Bag
    unreal.AssetToolsHelpers.get_asset_tools.return_value = Bag(import_asset_tasks=import_tasks)
    unreal.load_asset = assets.get
    return unreal, world, loses


class StandIn(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        unreal, self.world, self.loses = stand_in(folder.name)
        patches = mock.patch.dict(sys.modules, {"unreal": unreal}), mock.patch.object(sys, "path", [str(PLUGIN), *sys.path])
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)
        for name in [n for n in sys.modules if n.startswith("scenographist_unreal")]:
            del sys.modules[name]
        from scenographist_unreal import session
        self.assertIsInstance(session, types.ModuleType)
        self.session = session

    def open(self, *args, **options):
        files, receipt = support.engine(*args, **options)
        (self.folder / "receipt.json").write_text(json.dumps(receipt))
        return self.session.open_pack(support.write_zip(self.folder / "pack.zip", files), str(self.folder / "receipt.json"))

    def named(self, label):
        return [a for a in self.world if a.label == label]

    def test_import_collision_model_and_reimport(self):
        run = self.open(models=("b",))
        run.apply()
        box, model = self.named("Box a")[0], self.named("Box b model")[0]
        self.assertEqual(len(self.world), 5)  # Two objects, a collision piece for each, one model.
        self.assertEqual({a.parent.label for a in self.world if a.label.endswith("collision")}, {"Box a", "Box b"})
        self.assertTrue(all(a.hidden for a in self.world if a.label.endswith("collision")))
        self.assertEqual((model.static_mesh_component.static_mesh.lods, model.parent.static_mesh_component.visible), (2, False))
        want = frames.to_unreal(run.package.objects["a"])
        self.assertEqual([box.place.translation.x, box.place.translation.y, box.place.translation.z], want["location"])
        self.assertEqual([r["action"] for r in run.plan["rows"]], ["unchanged", "unchanged"])
        self.assertIn("Not carried: lights, cameras", run.report())

        box.label = "Mine"
        later = self.open(revision=2, models=("b",), a={"position_m": {"x": 7, "y": 0, "z": 0}, "name": "Box a"})
        self.assertEqual({r["id"]: (r["action"], r["apply"]) for r in later.rows()}, {"a": ("update", ["position_m"])})
        later.apply()
        self.assertEqual((len(self.world), box.label, box.place.translation.x), (5, "Mine", 700))

    def test_an_object_the_importer_loses_leaves_the_level_as_it_was(self):
        self.open(("a",)).apply()
        before = list(self.world)
        self.loses.add("scncol_0_0")
        with self.assertRaises(Refused):
            self.open(("a", "b"), 2).apply()
        self.assertEqual(self.world, before)

    def test_a_pack_for_another_engine(self):
        with self.assertRaisesRegex(Refused, "another engine"):
            self.open(target="unity6")


if __name__ == "__main__":
    unittest.main()
