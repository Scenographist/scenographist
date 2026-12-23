"""Independent JSON Schema, CPython CSV and pypdf geometry/content checks."""
import csv
from io import StringIO, BytesIO
import json
import math
from pathlib import Path, PurePosixPath
import re
from jsonschema import Draft202012Validator
from pypdf import PdfReader
from core import load, require, near

SCHEMA = load(Path(__file__).with_name("scene.schema.json"))
Draft202012Validator.check_schema(SCHEMA)


def snapshot(scene):
    errors = list(Draft202012Validator(SCHEMA).iter_errors(scene))
    require(not errors, str(errors[0]) if errors else "")
    objects = {o["id"]: o for o in scene["objects"]}
    require(len(objects) == len(scene["objects"]), "duplicate scene object ID")
    palette = scene["settings"].get("parts-materials", {}).get("materials", [])
    materials = {m["id"]: m for m in palette}
    require(len(materials) == len(palette), "duplicate material ID")
    for obj in objects.values():
        require(obj["material"] is None or obj["material"] in materials, "missing palette reference in reference scene")
        visited = {obj["id"]}
        parent = obj["parentId"]
        while parent is not None:
            require(parent in objects, f"missing parent {parent}")
            require(parent not in visited, "hierarchy cycle")
            visited.add(parent)
            parent = objects[parent]["parentId"]
    for shot in scene["settings"].get("lens-film", {}).get("shots", []):
        require(shot["cameraId"] in objects and objects[shot["cameraId"]]["kind"] == "camera", "missing shot camera")
    near([objects["deck"]["size"][k] for k in ["width", "depth", "height"]], [8, 4, .4])
    near([objects["flat"]["rotation"][k] for k in "xyz"], [20, -35, 15])
    require(objects["flat"]["parentId"] == "deck", "organizational hierarchy lost")
    return {"objects": len(objects), "materials": len(materials), "geometryUnit": "metres"}


def manifests(root, scene, manifest=None):
    manifest = manifest if manifest is not None else load(root / "engine/manifest.json")
    require(manifest["units"] == "metres" and manifest["upAxis"] == "Y" and manifest["handedness"] == "right", "engine axes/units")
    require(manifest["scene"]["id"] == scene["id"] and manifest["scene"]["revision"] == scene["revision"], "stale scene metadata")
    files = load(root / "files.json")
    paths = {f["path"] for f in files}
    require(len(files) == len(paths), "duplicate package paths")
    for file in files:
        path = PurePosixPath(file["path"])
        require(not path.is_absolute() and ".." not in path.parts, "unsafe package path")
        size = (root / path).stat().st_size
        require(size == file["bytes"] == file["estimatedBytes"], f"planned byte count differs: {path}")
    def reference(path):
        require(path in paths and (root / path).is_file(), f"missing package reference {path}")
    reference(manifest["layout"])
    if manifest["collision"]:
        reference(manifest["collision"])
    objects = {o["id"]: o for o in scene["objects"] if o["visible"] and o["kind"] not in ["part", "world"]}
    require({o["id"] for o in manifest["objects"]} == objects.keys(), "manifest object set")
    for obj in manifest["objects"]:
        source = objects[obj["id"]]
        require(obj["position_m"] == source["position"] and obj["rotation_deg"] == source["rotation"] and obj["size_m"] == source["size"], "manifest transform differs from input")
        require(obj["fidelity"] == ("exact" if source["provenance"] == "exact" else "visual_only"), "provenance changed")
        for ref in [obj["mesh"], obj["fbx"], *obj["lods"]]:
            if ref:
                reference(ref)
    materials = load(root / "materials.json")
    require(materials["schemaVersion"] == 1 and materials["palette"] == scene["settings"]["parts-materials"]["materials"], "material palette round trip")
    assignments = {a["objectId"]: a for a in materials["assignments"]}
    require(assignments.keys() == {o["id"] for o in scene["objects"]}, "material assignment set includes hidden/organizational members")
    require(assignments["deck"]["effective"] == "oak" and assignments["chair"]["effective"] == "steel", "material identities")
    require(assignments["flat"]["parentId"] == "deck" and assignments["flat"]["effective"] is None, "non-part material assignments are independent")
    require(bool(materials["warnings"]), "material limitations missing")
    return {"files": len(files), "objects": len(objects), "materialAssignments": len(assignments)}


def csv_checks(root, schedule_text=None):
    text = schedule_text
    if text is None:
        with (root / "bim/schedule.csv").open(newline="") as stream:
            text = stream.read()
    rows = list(csv.DictReader(StringIO(text, newline=""), strict=True))
    chair = [r for r in rows if r["Item"] == 'Chair, "café"\rrow']
    require(len(chair) == 1 and chair[0]["Quantity"] == "2", "CSV grouping/name escaping")
    row = chair[0]
    require(row["Finish ID"] == "steel" and row["Finish"] == "Steel café 🔧", "CSV palette ID/full Unicode name")
    require(row["Notes"] == 'Line one\rLine two', "CSV carriage return lost or split into another record")
    near([float(row[k]) for k in ["Width (m)", "Depth (m)", "Height (m)"]], [.5, .5, .9])
    require(row["Provenance"] == "visual only", "CSV provenance lost")
    with (root / "cutlist-escaping.csv").open(newline="") as stream:
        cuts = list(csv.reader(stream, strict=True))
    require(len(cuts) == 4 and len(cuts[3]) == 8, "cut-list records/columns")
    require(cuts[0][1] == "UTF-8 café 🔧" and "UNCHECKED" in cuts[1][1], "cut-list warnings/Unicode")
    require(cuts[3] == ["1", 'Panel, "A"\rB', "3", "25.4", "1", "0.5", "Café 🔧", 'line1\rline2\n"quoted"'], "cut-list mm conversion/escaping")
    with (root / "build/platform.csv").open(newline="") as stream:
        platform = list(csv.reader(stream, strict=True))
    near([float(x) for x in platform[3][3:6]], [2400, 1200, 100])
    require(platform[3][2] == "1" and "UNCHECKED" in platform[1][1], "template quantities/unchecked dimensions")
    return {"scheduleRows": len(rows), "lengthUnits": {"schedule": "metres", "cutList": "mm"}}


def pdf(path, expected_pages=None):
    reader = PdfReader(path, strict=True)
    require(not reader.is_encrypted, "encrypted export")
    if expected_pages is not None:
        require(len(reader.pages) == expected_pages, f"PDF page count {len(reader.pages)} != {expected_pages}")
    texts = []
    for page in reader.pages:
        require(float(page.mediabox.width) > 0 and float(page.mediabox.height) > 0, "invalid MediaBox")
        require(int(page.get("/Rotate", 0)) == 0, "unexpected PDF page rotation")
        require(float(page.get("/UserUnit", 1)) == 1, "PDF scale UserUnit changed")
        resources = page["/Resources"]
        require(bool(resources.get("/Font")), "PDF font resources missing")
        text = page.extract_text()
        require(bool(text) and ("EXACT" in text or "VISUAL ONLY" in text), "PDF provenance absent")
        texts.append(text)
    return reader, texts


def scale_pdf(path, units, evidence=None):
    reader, texts = pdf(path, 1)
    page = reader.pages[0]
    near([float(page.mediabox.width), float(page.mediabox.height)], [297*72/25.4, 210*72/25.4])
    require("Scale 1:50" in texts[0] and "Analytic 2m x 1m" in texts[0], "PDF scale/title")
    require("provenance:exact" in reader.metadata.keywords, "PDF metadata provenance")
    segments = []
    current = None
    def visit(operator, operands, cm, tm):
        nonlocal current
        if operator in [b"m", b"l"]:
            x, y = map(float, operands)
            point = (cm[0]*x + cm[2]*y + cm[4], cm[1]*x + cm[3]*y + cm[5])
            if operator == b"l" and current:
                segments.append(math.dist(current, point)*25.4/72)
            current = point
    page.extract_text(visitor_operand_before=visit)
    require(sum(abs(v-40) < 1e-5 for v in segments) == 2 and sum(abs(v-20) < 1e-5 for v in segments) == 2, "2m x 1m physical geometry is not 40mm x 20mm at 1:50")
    bar = 100 if units == "metric" else 30.48
    require(any(abs(v-bar) < 1e-5 for v in segments), f"incorrect {units} scale bar")
    if evidence is not None:
        major, minor = map(int, reader.pdf_header.removeprefix("%PDF-").split("."))
        evidence.update({
            "format.major": [1, major], "format.minor": [7, minor],
            "paper.width": [297, float(page.mediabox.width)*25.4/72],
            "paper.height": [210, float(page.mediabox.height)*25.4/72],
            "drawing.long-edge-count": [2, sum(abs(v-40) < 1e-5 for v in segments)],
            "drawing.short-edge-count": [2, sum(abs(v-20) < 1e-5 for v in segments)],
            "drawing.long-edge": [40, min(segments, key=lambda v: abs(v-40))],
            "drawing.short-edge": [20, min(segments, key=lambda v: abs(v-20))],
            "drawing.scale-bar": [bar, min(segments, key=lambda v: abs(v-bar))],
        })
    return {"pageMm": [297,210], "rectangleMm": [40,20], "barMm": bar}


def all_pdfs(root):
    counts = {}
    for path in sorted(root.rglob("*.pdf")):
        reader, texts = pdf(path)
        counts[str(path.relative_to(root))] = len(texts)
        if path.parent.name == "build":
            require(len(texts) >= 3 and "Build sheet:" in texts[0] and "Exploded view:" in texts[1] and "Cut list:" in texts[2], "build-sheet views/pages missing")
            require("1 unchecked dimension(s)" in texts[0] and "unchecked:1" in reader.metadata.keywords, "unchecked dimension warning lost")
        if path.name == "table.pdf":
            require(len(texts) >= 4 and all("ID" in t and "Value" in t for t in texts), "table pagination/repeated headers")
            ids = re.findall(r"\bR\d{3}\b", "\n".join(texts))
            require(ids == [f"R{i:03}" for i in range(75)], "table records missing/reordered/duplicated")
        if path.name == "shot-list.pdf":
            require(len(texts) > 1 and "45 shots" in texts[0] and "Shot 45" in texts[-1], "shot list pagination/content")
    require(len(counts) == 11, f"missing PDF writers: {counts}")
    return counts
