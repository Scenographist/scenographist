extends SceneTree
# Point queries in Godot's physics world, compared by the caller with the analytic wall.
func _initialize() -> void:
	var a := OS.get_cmdline_user_args()
	var cases = JSON.parse_string(FileAccess.get_file_as_string(a[0]))
	var out := {}
	for c in cases:
		var s: Node = load("res://%s/collision.glb" % c["name"]).instantiate()
		root.add_child(s)
		await physics_frame
		await physics_frame
		var space := root.get_world_3d().direct_space_state
		var hits := []
		for p in c["points"]:
			var q := PhysicsPointQueryParameters3D.new()
			q.position = Vector3(p[0], p[1], p[2])
			var hit := false
			for r in space.intersect_point(q, 32):
				if str(r["collider"].name).begins_with("wall"): hit = true
			hits.append(hit)
		out[c["name"]] = hits
		root.remove_child(s); s.free()
	var f := FileAccess.open(a[1], FileAccess.WRITE); f.store_string(JSON.stringify(out)); f.close(); quit()
