"""Installs the built extension in a real Blender (the bpy package) and takes synthetic takes through it.

    python integrations/blender/tests/run_blender.py FIXTURES OUT

FIXTURES is what scripts/receiving/importer-fixture.ts wrote. OUT gets the return file, the comparison
made by script/compare-external-return.ts, and record.json. Blender starts offline, and the scene list is
refused for that reason. One part goes online, to a stub on this computer that stands in for Scenographist.
"""
import hashlib
import http.server
import json
import os
import ssl
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
fixtures, out = (Path(p).resolve() for p in sys.argv[1:3])
out.mkdir(parents=True, exist_ok=True)
home = tempfile.TemporaryDirectory(prefix="scenographist-blender-")
os.environ["BLENDER_USER_RESOURCES"] = home.name  # Never the person's own Blender settings.

import bpy  # noqa: E402

# The licence is not chosen (#1311). This one exists for this run only, because Blender installs nothing without it.
subprocess.run([sys.executable, str(ROOT / "integrations/build.py"), str(out / "build"), "--blender-license", "SPDX:LicenseRef-TestOnly"], check=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.extensions.package_install_files(repo="user_default", filepath=str(out / "build/scenographist-blender.zip"), enable_on_install=True)
name = "bl_ext.user_default.scenographist"
assert name in bpy.context.preferences.addons, "Blender did not enable the extension"
addon = sys.modules[name]
core_plan = sys.modules[f"{name}.scenographist_core.plan"]
checks = []


def check(label, passed, detail=""):
    print("ok  " if passed else "FAIL", label, detail)
    checks.append({"check": label, "passed": bool(passed)})


def mine():
    bpy.context.view_layer.update()
    return {o["scenographist_id"]: o for o in bpy.context.scene.objects if "scenographist_id" in o}


def refused(call):
    try:
        call()
    except RuntimeError as error:
        return str(error)
    return ""


def rows():
    return {r["id"]: r for r in addon.opened["plan"]["rows"]}


def actions():
    return {k: r["action"] for k, r in rows().items()}


def choose(key, choice):
    next(r for r in bpy.context.window_manager.scenographist_rows if r.name == key).choice = choice


take = {label: str(fixtures / f"take-{label}.zip") for label in "ABC"}
scene = {label: json.loads((fixtures / f"current-{label}.json").read_text()) for label in "ABC"}
for data in scene.values():
    data["objects"] = [o for o in data["objects"] if o["visible"]]  # A hidden object is not in a take.
ops = bpy.ops.scenographist

check("offline Blender does not list scenes or takes", all("offline" in refused(op) for op in (ops.list_scenes, ops.list_takes)))
damaged = out / "damaged.zip"
damaged.write_bytes(Path(take["A"]).read_bytes()[:-400])
check("a cut-off ZIP is refused and brings nothing", refused(lambda: ops.open_take(filepath=str(damaged))) and not bpy.data.objects)

ops.open_take(filepath=take["A"])
check("opening a take changes nothing", not bpy.data.objects and set(actions().values()) == {"add"})
ops.import_take()
ids = {o["id"] for o in scene["A"]["objects"]}
first = mine()
check("every object id is there once", set(first) == ids and len(bpy.context.scene.objects) == len(ids), sorted(first))
digest = addon.opened["package"].digest
check("every object carries the take's digest", all(o["scenographist_take"] == digest for o in first.values()))
frames = sys.modules[f"{name}.scenographist_core.frames"]
wrong = [o["id"] for o in scene["A"]["objects"] for got in [frames.from_blender(first[o["id"]].matrix_world)]
         if not all(core_plan.same(f, got[f], w) for f, w in (("position_m", o["position"]), ("rotation_deg", o["rotation"]), ("size_m", o["size"])))]
check("positions, rotations and sizes match the scene", not wrong, wrong)
wall = first["wall"]
corners = [wall.matrix_world @ v.co for v in wall.data.vertices]
check("Blender's own corners put the wall where the scene has it",
      all(abs(a - b) < 1e-5 for a, b in zip([min(c[i] for c in corners) for i in range(3)] + [max(c[i] for c in corners) for i in range(3)], [-3, 4.9, 0, 3, 5.1, 3])))
check("the door is an opening, not a box", first["door"].type == "EMPTY" and len(wall.data.polygons) > 12)
check("the take again changes nothing", set(actions().values()) == {"unchanged"})


def studio(entries):
    """Answers like /api/mcp and its download links, over HTTPS on this computer only."""
    seen = []

    class Stub(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            call = json.loads(self.rfile.read(int(self.headers["Content-Length"])))["params"]
            seen.append((call["name"], self.headers["Authorization"]))
            rows = [{"takeId": k, "sceneId": "s", "takeNumber": 1, "takeName": f"Take {k}", "sceneRevision": 1, "publicationId": "p",
                     "digest": digest, "publishedAt": "2026-12-26T00:00:00.000Z"} for k, (digest, _) in entries.items()]
            answer = {"publications": rows} if call["name"] == "list_publications" else {"download": {"url": f"{address}/api/package-downloads/{call['arguments']['takeId']}"}}
            self.answer(json.dumps({"result": {"structuredContent": answer}}).encode())

        def do_GET(self):
            seen.append((self.path, self.headers["Authorization"]))
            self.answer(entries[self.path.rsplit("/", 1)[1]][1])

        def answer(self, data):
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *_):
            pass

    key, cert = f"{home.name}/key.pem", f"{home.name}/cert.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2",
                    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], check=True, capture_output=True)
    server = http.server.HTTPServer(("127.0.0.1", 0), Stub)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(cert, key)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    os.environ["SSL_CERT_FILE"] = cert
    address = f"https://localhost:{server.server_port}"
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, address, seen


data = Path(take["A"]).read_bytes()
server, address, seen = studio({"good": (digest, data), "other": ("0" * 64, data)})
bpy.context.preferences.system.use_online_access = True
settings = bpy.context.preferences.addons[name].preferences
settings.address, settings.token = address, "scn_made_up_token"
ops.list_takes()
check("published takes are listed", [t.take_id for t in bpy.context.window_manager.scenographist_takes] == ["good", "other"])
ops.download_take(take_id="good")
check("a listed take is downloaded and checked", addon.opened["package"].digest == digest and set(actions().values()) == {"unchanged"}, actions())
check("the token is not sent with the download", seen[-1] == ("/api/package-downloads/good", None) and seen[0][1] == "Bearer scn_made_up_token")
check("a take that is not the one listed is refused", "does not match the digest" in refused(lambda: ops.download_take(take_id="other")) and not addon.opened)
server.shutdown()
server.server_close()
del os.environ["SSL_CERT_FILE"]
settings.token = ""
bpy.context.preferences.system.use_online_access = False
ops.open_take(filepath=take["A"])

pointers = {k: o.as_pointer() for k, o in first.items()}
ops.open_take(filepath=take["B"])
check("the second take lists only what changed", {k: v for k, v in actions().items() if v != "unchanged"} ==
      {"obj_chair": "update", "obj_plinth": "update", "door": "update", "wall": "update", "lamp": "add", "obj_statue": "removed_upstream"}, actions())
check("and names the changed parts", rows()["obj_chair"]["apply"] == ["position_m"] and rows()["wall"]["apply"] == ["geometry"], (rows()["obj_chair"]["apply"], rows()["wall"]["apply"]))
ops.import_take()
second = mine()
check("the re-import makes no duplicates", len(bpy.context.scene.objects) == len(second) == len(ids) + 1)
check("objects are updated, not replaced", all(second[k].as_pointer() == p for k, p in pointers.items()))
check("an object that left the take is kept", "obj_statue" in second and actions()["obj_statue"] == "removed_upstream")
plinth = {s.material.get("materialId") for s in second["obj_plinth"].material_slots}
check("a changed material arrives, and no spare copies stay", plinth == {"mat_oak"} and sorted(m.name for m in bpy.data.materials) == ["Brushed steel", "Oak veneer", "exact"], sorted(m.name for m in bpy.data.materials))
next(r for r in bpy.context.window_manager.scenographist_rows if r.name == "obj_statue").remove = True
ops.import_take()
check("it is deleted only when a person says so", "obj_statue" not in mine())

# Work in Blender, then the return file and Studio's own comparison.
chair = mine()["obj_chair"]
chair.location.x += 0.5
mine()["obj_plinth"].name = "Plinth from Blender"
mine()["ramp"].data.materials[0] = next(m for m in bpy.data.materials if m.get("materialId") == "mat_steel")
ops.open_take(filepath=take["C"])
check("edits Studio accepted come back as no change", set(actions().values()) == {"unchanged"}, actions())
chair.rotation_euler.z += 0.25
mine()["lamp"].scale.x *= 2
returned = out / "returned.json"
returned.unlink(missing_ok=True)
ops.export_return(filepath=str(returned))
publication = json.loads(__import__("zipfile").ZipFile(take["B"]).read("publication.json"))
(out / "sent.json").write_text(json.dumps(publication["manifest"]))
done = subprocess.run(["node", "--import", "tsx", "script/compare-external-return.ts", str(out / "sent.json"), publication["digest"],
                       str(fixtures / "current-B.json"), str(returned)], cwd=ROOT, capture_output=True, text=True)
(out / "comparison.json").write_text(done.stdout)
check("the #561 comparison accepts the return file", done.returncode == 0, done.stderr[-500:])
findings = json.loads(done.stdout or '{"findings": []}')["findings"]
ready = sorted((f["occurrenceId"], f["field"]) for f in findings if f["state"] == "ready")
check("it offers exactly the four edits", ready == [("obj_chair", "position_m"), ("obj_chair", "rotation_deg"), ("obj_plinth", "name"), ("ramp", "materialId")], ready)
others = {f["state"] for f in findings} - {"ready", "unchanged"}
check("and holds nothing", not others, others)
moved = next((f["returned"] for f in findings if (f["occurrenceId"], f.get("field")) == ("obj_chair", "position_m")), {})
check("half a metre in Blender is half a metre in Studio", abs(moved.get("x", 0) - 3.0) < 1e-6 and moved.get("y") == 0.45, moved)

# Back to take A: older, and different where Blender was edited.
ops.open_take(filepath=take["A"])
check("an older take is refused at first", "older" in refused(ops.import_take))
check("the chair is a conflict", actions()["obj_chair"] == "conflict", rows()["obj_chair"])
before = mine()["obj_chair"].matrix_world.copy()
ops.import_take(accept_status=True)
check("a conflict with no answer leaves the object alone", mine()["obj_chair"].matrix_world == before)
check("a kept edit is still there", mine()["obj_plinth"].name == "Plinth from Blender")
check("no return file while a choice is open", "wait for a choice" in refused(lambda: ops.export_return(filepath=str(returned))))
choose("obj_chair", "theirs")
ops.import_take()
place = frames.from_blender(mine()["obj_chair"].matrix_world)
check("Use the take's puts it back", core_plan.same("position_m", place["position_m"], scene["A"]["objects"][0]["position"]), place)

copy = mine()["obj_chair"].copy()
bpy.context.scene.collection.objects.link(copy)
ops.open_take(filepath=take["A"])
check("a copy with the same id is held", rows()["obj_chair"]["reason"] == "duplicate_id")
bpy.data.objects.remove(copy)
bpy.data.objects.remove(mine()["ramp"])
ops.open_take(filepath=take["B"])
ops.import_take()
check("an object deleted here does not come back by itself", "ramp" not in mine())
bpy.ops.wm.save_as_mainfile(filepath=str(out / "saved.blend"))
bpy.ops.wm.open_mainfile(filepath=str(out / "saved.blend"))
ops.open_take(filepath=take["B"])
check("the record survives saving and opening the file", addon.opened["plan"]["status"] == "same" and "add" not in actions().values(), actions())
bpy.ops.preferences.addon_disable(module=name)
check("the extension turns off cleanly", not hasattr(bpy.types.WindowManager, "scenographist_rows"))

failed = [c["check"] for c in checks if not c["passed"]]
(out / "record.json").write_text(json.dumps({
    "tool": "Blender", "version": bpy.app.version_string, "build": bpy.app.build_hash.decode(), "extension": addon.api.__package__.split(".")[-2],
    "extensionVersion": sys.modules[f"{name}.scenographist_core"].VERSION, "data": "synthetic",
    "files": {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in map(Path, take.values())}, "checks": checks}, indent=1) + "\n")
print(f"{len(checks) - len(failed)} of {len(checks)} checks passed in Blender {bpy.app.version_string}")
sys.exit(bool(failed))
