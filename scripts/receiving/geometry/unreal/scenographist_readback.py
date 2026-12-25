"""Editor Python for the Unreal run in docs/geometry-qualification.md. Not yet run in Unreal.

Run it with Tools > Execute Python Script. It reads the static mesh actors in the outliner folders `scene`
and `collision` and writes readback.json next to itself. It saves nothing in the project.
"""
import hashlib, json, pathlib
import unreal

here = pathlib.Path(__file__).parent
actors = [a for a in unreal.get_editor_subsystem(unreal.EditorActorSubsystem).get_all_level_actors() if isinstance(a, unreal.StaticMeshActor)]
inside = lambda folder: [a for a in actors if str(a.get_folder_path()).split("/")[0] == folder]

def world_bounds(actor):
    mesh, place = actor.static_mesh_component.static_mesh, actor.static_mesh_component.get_world_transform()
    points = []
    for section in range(mesh.get_num_sections(0)):
        points += [place.transform_location(v) for v in unreal.ProceduralMeshLibrary.get_section_from_static_mesh(mesh, 0, section)[0]]
    axes = [[getattr(p, k) for p in points] for k in "xyz"]
    return [min(a) for a in axes], [max(a) for a in axes]

visual = []
for actor in inside("scene"):
    low, high = world_bounds(actor)
    visual.append({"node": actor.get_actor_label(), "min": low, "max": high})

collision, world = inside("collision"), unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
# In Unreal these pieces arrive as simple collision on static meshes. A short overlap at each point finds them.
probes = []
for p in json.loads((here / "probes.json").read_text())["points"]:
    hits = unreal.SystemLibrary.sphere_overlap_actors(world, unreal.Vector(p["x"], p["y"], p["z"]), 0.1, [unreal.ObjectTypeQuery.OBJECT_TYPE_QUERY1], unreal.StaticMeshActor, [])
    probes.append(any(a in collision for a in hits or []))

(here / "readback.json").write_text(json.dumps({
    "engine": "Unreal Engine", "version": unreal.SystemLibrary.get_engine_version(), "importer": "Interchange glTF, engine version",
    "files": {f"engine/{p.name}": hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted((here / "engine").iterdir())},
    "visual": visual, "collisionPieces": len(collision), "probes": probes}))
unreal.log("Wrote readback.json")
