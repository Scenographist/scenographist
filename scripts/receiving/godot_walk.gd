# Godot 4 headless walk on an imported collision.glb (#377):
#   godot --headless --path <project> -s godot_walk.gd -- <out.json> <res://…/collision.glb>
# A CharacterBody3D capsule (radius 0.3 m, height 1.8 m, feet at the body
# origin) walks at 1.5 m/s under gravity with move_and_slide, one walk at a
# time, until it has covered the walk's distance from its start (then it stands)
# or the fixed number of physics frames ends. The checker decides pass/fail from
# the recorded end positions; this script only measures.
extends SceneTree

const SPEED := 1.5
const FRAMES := 240 # 4 s at 60 Hz
const WALKS := [
	{"name": "ramp", "start": Vector3(0, 0.05, 0), "dir": Vector3(0, 0, 1), "distance": 5.0},
	{"name": "solid-wall", "start": Vector3(1.5, 0.05, 0), "dir": Vector3(1, 0, 0), "distance": 3.0},
	{"name": "gap", "start": Vector3(-1.5, 0.05, 0), "dir": Vector3(-1, 0, 0), "distance": 3.0},
	{"name": "hosted-door", "start": Vector3(0, 0.05, -2.5), "dir": Vector3(0, 0, -1), "distance": 3.0},
	# The same door from the other side: that wall face is z = -4.1.
	{"name": "hosted-door-back", "start": Vector3(0, 0.05, -5.5), "dir": Vector3(0, 0, 1), "distance": 3.0},
	# The door is x -0.5 … 0.5. Centred at x 0.7 the capsule overlaps its jamb by 0.1 m.
	{"name": "door-jamb", "start": Vector3(0.7, 0.05, -2.5), "dir": Vector3(0, 0, -1), "distance": 3.0},
	# The gap at x = -3 is z -0.5 … 0.5. Capsule centred at z 0.7 spans 0.4 … 1.0:
	# 0.1 m into the right jamb. Centred at z 0.15 it spans -0.15 … 0.45: 0.05 m clear.
	{"name": "jamb", "start": Vector3(-1.5, 0.05, 0.7), "dir": Vector3(-1, 0, 0), "distance": 3.0},
	{"name": "jamb-clear", "start": Vector3(-1.5, 0.05, 0.15), "dir": Vector3(-1, 0, 0), "distance": 3.0},
	# Dropped from 1 m above the floor top (y 0); no horizontal movement.
	{"name": "drop", "start": Vector3(4, 1.0, 3), "dir": Vector3(0, 0, 0), "distance": 0.0},
]

var _out := {}
var _walk := -1
var _frame := 0
var _body: CharacterBody3D
var _min_y := INF
var _max_y := -INF
var _level: Node

func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	_out = {"godot": Engine.get_version_info().string, "file": args[1], "physicsHz": Engine.physics_ticks_per_second,
		"capsule": {"radius": 0.3, "height": 1.8}, "speed": SPEED, "frames": FRAMES, "walks": []}
	var packed = load(args[1])
	_level = packed.instantiate()
	root.add_child(_level)
	_out["shapes"] = _level.find_children("*", "CollisionShape3D", true, false).size()
	_body = CharacterBody3D.new()
	var shape := CollisionShape3D.new()
	var capsule := CapsuleShape3D.new()
	capsule.radius = 0.3
	capsule.height = 1.8
	shape.shape = capsule
	shape.position = Vector3(0, 0.9, 0)
	_body.add_child(shape)
	_body.floor_snap_length = 0.3
	root.add_child(_body)
	_next()

func _next() -> void:
	_walk += 1
	_frame = 0
	_min_y = INF
	_max_y = -INF
	if _walk < WALKS.size():
		_body.position = WALKS[_walk]["start"]
		_body.velocity = Vector3.ZERO

func _physics_process(delta: float) -> bool:
	if _walk >= WALKS.size():
		var f := FileAccess.open(OS.get_cmdline_user_args()[0], FileAccess.WRITE)
		f.store_string(JSON.stringify(_out, "  ", true))
		f.close()
		return true
	var w: Dictionary = WALKS[_walk]
	var covered: float = (_body.global_position - w["start"]).dot(w["dir"])
	var v: Vector3 = w["dir"] * SPEED if covered < w["distance"] else Vector3.ZERO
	_max_y = max(_max_y, _body.global_position.y)
	v.y = _body.velocity.y - 9.8 * delta
	_body.velocity = v
	_body.move_and_slide()
	_min_y = min(_min_y, _body.global_position.y)
	_frame += 1
	if _frame >= FRAMES:
		var p := _body.global_position
		_out["walks"].append({"name": w["name"], "start": [w["start"].x, w["start"].y, w["start"].z],
			"distance": w["distance"], "end": [p.x, p.y, p.z], "minY": _min_y, "maxY": _max_y, "onFloor": _body.is_on_floor()})
		_next()
	return false
