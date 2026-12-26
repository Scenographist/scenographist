# Godot 4 headless readback of engine packages (#377). Run from a project whose
# res:// holds <case>/<target>/engine/*.glb, after `godot --headless --import`:
#   godot --headless --path <project> -s godot_readback.gd -- <out.json> <res path>...
# For each scene it records every node (path, class, name, glTF extras as
# metadata) and, for each CollisionShape3D, its shape class and the world-space
# corners of its convex hull, so a checker can compare them to the manifest.
extends SceneTree

func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	var out := {"godot": Engine.get_version_info().string, "files": {}}
	for path in args.slice(1):
		out["files"][path] = _read(path)
	var f := FileAccess.open(args[0], FileAccess.WRITE)
	f.store_string(JSON.stringify(out, "  ", true))
	f.close()
	quit()

func _read(path: String) -> Dictionary:
	var packed = load(path)
	if packed == null:
		return {"loaded": false}
	# Not added to the tree: node transforms are composed up to the scene root.
	var scene: Node = packed.instantiate()
	var nodes := []
	var meshes := []
	for n in scene.find_children("*", "", true, false):
		var row := {"path": str(scene.get_path_to(n)), "class": n.get_class(), "name": str(n.name)}
		if n.has_meta("extras"):
			row["extras"] = n.get_meta("extras")
		if n is Node3D:
			var origin := _to_scene(n, scene).origin
			row["position"] = [origin.x, origin.y, origin.z]
		# An opening that is cut out of its wall is a node with a size and no mesh.
		if n is Node3D and not n is MeshInstance3D and row.get("extras", {}).get("opensWall") != null:
			var hole := _to_scene(n, scene)
			row["basisX"] = [hole.basis.x.x, hole.basis.x.y, hole.basis.x.z]
		if n is MeshInstance3D and n.mesh != null:
			row["visible"] = _shown(n, scene)
			var pose := _to_scene(n, scene)
			row["basisX"] = [pose.basis.x.x, pose.basis.x.y, pose.basis.x.z]
			row["lods"] = n.mesh.surface_get_lod_count(0) if n.mesh is ArrayMesh and n.mesh.get_surface_count() > 0 and n.mesh.has_method("surface_get_lod_count") else -1
			if not meshes.has(n.mesh):
				meshes.append(n.mesh)
			row["mesh"] = meshes.find(n.mesh)
			# Six times the signed volume of the faces as drawn, in scene metres; a box gives 6·w·h·d.
			var faces: PackedVector3Array = n.mesh.get_faces()
			var six := 0.0
			for k in range(0, faces.size(), 3):
				six += (pose * faces[k]).dot((pose * faces[k + 1]).cross(pose * faces[k + 2]))
			row["volume"] = six / 6.0
			var mat: Material = n.mesh.surface_get_material(0) if n.mesh.get_surface_count() > 0 else null
			if mat != null:
				row["material"] = mat.resource_name
				if mat.has_meta("extras"):
					row["materialExtras"] = mat.get_meta("extras")
		if n is CollisionShape3D and n.shape != null:
			row["shape"] = n.shape.get_class()
			var t := _to_scene(n, scene)
			var pts := []
			if n.shape is ConvexPolygonShape3D:
				for p in n.shape.points:
					var w: Vector3 = t * p
					pts.append([w.x, w.y, w.z])
			elif n.shape is ConcavePolygonShape3D:
				for p in n.shape.get_faces():
					var w: Vector3 = t * p
					pts.append([w.x, w.y, w.z])
			row["points"] = pts
		nodes.append(row)
	var result := {
		"loaded": true,
		"bodies": scene.find_children("*", "StaticBody3D", true, false).size(),
		"shapes": scene.find_children("*", "CollisionShape3D", true, false).size(),
		"meshes": scene.find_children("*", "MeshInstance3D", true, false).size(),
		"meshResources": meshes.size(),
		"nodes": nodes,
	}
	scene.free()
	return result

func _to_scene(n: Node, scene: Node) -> Transform3D:
	var t := Transform3D.IDENTITY
	var at := n
	while at != scene and at is Node3D:
		t = (at as Node3D).transform * t
		at = at.get_parent()
	return t

func _shown(n: Node, scene: Node) -> bool:
	var at := n
	while at != null and at is Node3D:
		if not (at as Node3D).visible:
			return false
		if at == scene:
			break
		at = at.get_parent()
	return true
