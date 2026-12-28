"""Scenographist for Blender: import a published take, see what changed, and return your changes."""
import json
import os
import tempfile

import bpy
from bpy.props import BoolProperty, CollectionProperty, EnumProperty, StringProperty
from bpy_extras.io_utils import ExportHelper, ImportHelper

from .adapter import Adapter
from .scenographist_core import Refused, api, apply, package as packages, returned

ACTIONS = {"add": "New", "update": "Changed in the take", "edited_locally": "Changed here", "conflict": "Needs a choice",
           "removed_upstream": "Not in this take", "unchanged": "Same"}
REASONS = {"changed_on_both_sides": "changed here and in the take", "deleted_here": "deleted here", "duplicate_id": "two objects have this id",
           "no_import_record": "no record of its import", "edited_here": "and changed here"}
STATUS = {"first": "First import", "newer": "A newer revision", "same": "The take already imported",
          "older": "Older than the take already imported", "same_revision_differs": "Same revision, different contents"}
LABELS = {"name": "name", "position_m": "position", "rotation_deg": "rotation", "size_m": "size", "material": "material",
          "geometry": "shape", "model": "model", "collision": "collision"}
opened = {}  # The checked package and its plan, for this session only.


class ScenographistPreferences(bpy.types.AddonPreferences):
    bl_idname = __package__
    address: StringProperty(name="Address", description="Where you open Scenographist, starting with https://")
    token: StringProperty(name="Token", description="From Settings in Scenographist. To download takes it needs the permission to make export packages", subtype="PASSWORD")

    def draw(self, _context):
        self.layout.prop(self, "address")
        self.layout.prop(self, "token")
        self.layout.label(text="Blender keeps the token in its own preferences file on this computer.")
        self.layout.operator(ListScenes.bl_idname)
        self.layout.operator(ListTakes.bl_idname)


class ScenographistScene(bpy.types.PropertyGroup):
    revision: StringProperty()


class ScenographistTake(bpy.types.PropertyGroup):
    take_id: StringProperty()
    digest: StringProperty()
    detail: StringProperty()


class ScenographistRow(bpy.types.PropertyGroup):
    action: StringProperty()
    detail: StringProperty()
    title: StringProperty()
    choice: EnumProperty(name="Choice", items=[("none", "Decide later", "Leave this object as it is"), ("mine", "Keep mine", "Keep what is here"),
                                               ("theirs", "Use the take's", "Replace what was changed here")])
    remove: BoolProperty(name="Delete here", description="Delete this object from the Blender scene")


class _Operator:
    """Turns a refusal into Blender's own message instead of a traceback."""

    @classmethod
    def poll(cls, context):
        return context.mode == "OBJECT"

    def execute(self, context):
        try:
            self.run(context)
        except Refused as refused:
            self.report({"ERROR"}, str(refused))
            return {"CANCELLED"}
        return {"FINISHED"}


def _account(context):
    if not bpy.app.online_access:
        raise Refused("Blender is set to work offline. Allow online access in Preferences, System.")
    preferences = context.preferences.addons[__package__].preferences
    return preferences.address, preferences.token


class ListScenes(_Operator, bpy.types.Operator):
    bl_idname = "scenographist.list_scenes"
    bl_label = "List my scenes"
    bl_description = "Ask Scenographist which scenes your token can read"

    def run(self, context):
        scenes = api.list_scenes(*_account(context))
        rows = context.window_manager.scenographist_scenes
        rows.clear()
        for scene in scenes:
            row = rows.add()
            row.name, row.revision = scene["title"], str(scene["revision"])


class ListTakes(_Operator, bpy.types.Operator):
    bl_idname = "scenographist.list_takes"
    bl_label = "List my published takes"
    bl_description = "Ask Scenographist which published takes your token can download"

    def run(self, context):
        takes = api.list_takes(*_account(context))
        rows = context.window_manager.scenographist_takes
        rows.clear()
        for take in takes:
            row = rows.add()
            row.name, row.take_id, row.digest = take["name"], take["takeId"], take["digest"]
            row.detail = f"revision {take['revision']}, {take['publishedAt'][:10]}"


def _show(context):
    rows = context.window_manager.scenographist_rows
    rows.clear()
    package = opened["package"]
    for item in opened["plan"]["rows"]:
        if item["action"] == "unchanged":
            continue
        row = rows.add()
        row.name, row.action = item["id"], item["action"]
        row.title = package.objects[item["id"]]["name"] if item["id"] in package.objects else item["id"]
        fields = item["conflicts"] or (item["local"] if item["action"] == "edited_locally" else item["apply"] if item["action"] == "update" else [])
        row.detail = ", ".join(filter(None, [REASONS.get(item["reason"])] + ([LABELS[f] for f in fields] if item["reason"] != "no_import_record" else [])))


def _open(context, path, digest):
    """Checks a take and lists what importing it would change. Nothing in the scene changes."""
    opened.clear()
    context.window_manager.scenographist_rows.clear()
    package = packages.read_take(path, digest)
    adapter = Adapter(context, package.source["sceneId"])
    opened.update(package=package, plan=apply.plan_for(package, adapter, adapter.ledger()))
    _show(context)


class DownloadTake(_Operator, bpy.types.Operator):
    bl_idname = "scenographist.download_take"
    bl_label = "Open"
    bl_description = "Download this take, check it and show what importing it would change"
    take_id: StringProperty(options={"HIDDEN", "SKIP_SAVE"})

    def run(self, context):
        listed = next((t for t in context.window_manager.scenographist_takes if t.take_id == self.take_id), None)
        if listed is None:
            raise Refused("List your published takes again.")
        address, token = _account(context)
        with tempfile.TemporaryDirectory(prefix="scenographist-") as folder:
            path = os.path.join(folder, "take.zip")
            api.download_take(address, token, listed.take_id, path)
            _open(context, path, listed.digest)


class OpenTake(_Operator, bpy.types.Operator, ImportHelper):
    bl_idname = "scenographist.open_take"
    bl_label = "Open a published take"
    bl_description = "Check a downloaded take and show what importing it would change"
    filename_ext = ".zip"
    filter_glob: StringProperty(default="*.zip", options={"HIDDEN"})
    digest: StringProperty(name="Digest", description="Optional. The take's digest, if you were given one separately")

    def run(self, context):
        _open(context, self.filepath, self.digest)


class ImportTake(_Operator, bpy.types.Operator):
    bl_idname = "scenographist.import_take"
    bl_label = "Import"
    bl_description = "Add and update objects. Your own changes are kept unless you choose otherwise"
    bl_options = {"REGISTER", "UNDO"}
    accept_status: BoolProperty(name="Import it anyway", options={"SKIP_SAVE"})

    @classmethod
    def poll(cls, context):
        return super().poll(context) and bool(opened)

    def run(self, context):
        package, adapter = opened["package"], Adapter(context, opened["package"].source["sceneId"])
        rows = context.window_manager.scenographist_rows
        choices = {r.name: r.choice for r in rows if r.choice != "none"}
        apply.apply_plan(package, adapter, adapter.ledger(), opened["plan"], choices, [r.name for r in rows if r.remove], self.accept_status)
        opened["plan"] = apply.plan_for(package, adapter, adapter.ledger())
        _show(context)


class ExportReturn(_Operator, bpy.types.Operator, ExportHelper):
    bl_idname = "scenographist.export_return"
    bl_label = "Save a return file"
    bl_description = "Write names, positions, rotations and materials for Review return in Studio"
    filename_ext = ".json"
    filter_glob: StringProperty(default="*.json", options={"HIDDEN"})
    scene_id: StringProperty(options={"HIDDEN", "SKIP_SAVE"})

    def run(self, context):
        ids = {c.get("scenographist_scene") for c in context.scene.collection.children_recursive} - {None}
        if self.scene_id:
            ids &= {self.scene_id}
        elif opened and opened["package"].source["sceneId"] in ids:
            ids = {opened["package"].source["sceneId"]}
        if len(ids) != 1:
            raise Refused("Import a published take first." if not ids else "This file holds several scenes. Open the take you want to return first.")
        adapter = Adapter(context, ids.pop())
        ledger = adapter.ledger()
        if ledger is None:
            raise Refused("There is no record of an import in this file.")
        document, left_out = returned.build_return(ledger, adapter.observe())
        with open(self.filepath, "w", encoding="utf-8") as file:
            json.dump(document, file, indent=2)
        for line in left_out:
            self.report({"WARNING"}, f"Not in the return file. {line}")
        self.report({"INFO"}, f"Saved {len(document['objects'])} objects. Open Review return in Studio to compare them.")


class ScenographistPanel(bpy.types.Panel):
    bl_idname = "VIEW3D_PT_scenographist"
    bl_label = "Scenographist"
    bl_space_type, bl_region_type, bl_category = "VIEW_3D", "UI", "Scenographist"

    def draw(self, context):
        layout, manager = self.layout, context.window_manager
        layout.operator(OpenTake.bl_idname)
        if opened:
            source, plan = opened["package"].source, opened["plan"]
            layout.label(text=f"{source['take']}, revision {source['revision']}")
            layout.label(text=STATUS[plan["status"]])
            for row in manager.scenographist_rows:
                box = layout.box()
                box.label(text=f"{row.title}: {ACTIONS[row.action]}")
                if row.detail:
                    box.label(text=row.detail)
                if row.action in ("conflict", "edited_locally"):
                    box.prop(row, "choice", text="")
                elif row.action == "removed_upstream":
                    box.prop(row, "remove")
            if not manager.scenographist_rows:
                layout.label(text="Nothing to change")
            ask = plan["status"] in ("older", "same_revision_differs")
            layout.operator(ImportTake.bl_idname, text="Import it anyway" if ask else "Import").accept_status = ask
        layout.operator(ExportReturn.bl_idname)
        layout.separator()
        layout.operator(ListScenes.bl_idname)
        for row in manager.scenographist_scenes:
            layout.label(text=f"{row.name}, revision {row.revision}")
        layout.operator(ListTakes.bl_idname)
        for row in manager.scenographist_takes:
            line = layout.row()
            line.label(text=f"{row.name}, {row.detail}")
            line.operator(DownloadTake.bl_idname).take_id = row.take_id
        if manager.scenographist_scenes and not manager.scenographist_takes:
            layout.label(text="A scene's take must be published in Studio before it can be imported.")


CLASSES = (ScenographistPreferences, ScenographistScene, ScenographistTake, ScenographistRow, ListScenes, ListTakes, DownloadTake, OpenTake, ImportTake, ExportReturn, ScenographistPanel)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.WindowManager.scenographist_scenes = CollectionProperty(type=ScenographistScene)
    bpy.types.WindowManager.scenographist_takes = CollectionProperty(type=ScenographistTake)
    bpy.types.WindowManager.scenographist_rows = CollectionProperty(type=ScenographistRow)


def unregister():
    opened.clear()
    del bpy.types.WindowManager.scenographist_rows, bpy.types.WindowManager.scenographist_takes, bpy.types.WindowManager.scenographist_scenes
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
