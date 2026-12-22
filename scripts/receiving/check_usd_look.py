"""Read the relocated look-v1 fixture using the pinned OpenUSD Python toolchain."""
import hashlib
import json
import math
import shutil
import sys
from tempfile import TemporaryDirectory
from pathlib import Path

from pxr import Gf, Usd, UsdGeom, UsdLux, UsdShade

def validate(root):
    stage = Usd.Stage.Open(str(root / "previs/scene.usda"))
    assert stage
    assert UsdGeom.GetStageMetersPerUnit(stage) == 0.01
    assert UsdGeom.GetStageUpAxis(stage) == "Y"
    sources = sorted(Path(layer.realPath).resolve() for layer in stage.GetUsedLayers()
                     if not layer.anonymous)
    assert [p.name for p in sources] == ["layout.usda", "lights.usda", "looks.usda", "scene.usda"]
    assert all(p.is_relative_to(root) for p in sources)

    objects = {}
    for prim in stage.Traverse():
        identity = prim.GetAttribute("scenographist:id").Get()
        if identity:
            assert identity not in objects
            objects[identity] = prim
    assert set(objects) == {"frame-a", "frame_a", "fixture-a"}
    parent, child = objects["frame-a"], objects["frame_a"]
    assert parent.GetParent() == child.GetParent()
    assert child.GetParent().GetAttribute("scenographist:groupFor").Get() == "frame-a"
    assert child.GetAttribute("scenographist:parentId").Get() == "frame-a"

    actual = {}
    expected = {
        "frame-a": ((150.0, 45.0, -200.0), "mat_oak", 0.2158605001, 0.6, 0.0),
        "frame_a": ((-300.0, 25.0, 100.0), "mat_steel", 0.3231432091, 0.35, 1.0),
    }
    for identity, (position, material_id, red, roughness, metallic) in expected.items():
        prim = objects[identity]
        world = UsdGeom.Xformable(prim).ComputeLocalToWorldTransform(Usd.TimeCode.Default())
        assert Gf.IsClose(world.ExtractTranslation(), Gf.Vec3d(*position), 1e-7)
        material, _ = UsdShade.MaterialBindingAPI(prim).ComputeBoundMaterial()
        assert material.GetPrim().GetAttribute("scenographist:materialId").Get() == material_id
        shade, _, _ = material.ComputeSurfaceSource()
        assert shade.GetIdAttr().Get() == "UsdPreviewSurface"
        color = shade.GetInput("diffuseColor").Get()
        assert math.isclose(color[0], red, abs_tol=1e-7)
        assert math.isclose(shade.GetInput("roughness").Get(), roughness, abs_tol=1e-7)
        assert math.isclose(shade.GetInput("metallic").Get(), metallic, abs_tol=1e-7)
        actual[identity] = {"world_cm": list(world.ExtractTranslation()), "materialId": material_id,
                            "linearColor": list(color), "roughness": shade.GetInput("roughness").Get()}
    light = objects["fixture-a"]
    lux = UsdLux.SphereLight(light)
    assert lux
    assert light.GetAttribute("scenographist:photometry").Get() == "preview_approximation"
    assert math.isclose(lux.GetColorAttr().Get()[0], 0.2158605001, abs_tol=1e-7)
    assert UsdLux.ShapingAPI(light).GetShapingConeAngleAttr().Get() == 13

    return {
        "reader": "OpenUSD", "version": ".".join(str(v) for v in Usd.GetVersion()),
        "purpose": "layout preview and material/lighting intent",
        "sourceRevision": 9, "profile": "look-v1", "units": "centimetres", "up": "Y",
        "layers": {str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest() for p in sources},
        "objects": actual, "previewLight": {"beamHalfAngle_deg": 13, "physicalEvidence": False},
        "tolerances": {"position_cm": 1e-7, "linearChannel": 1e-7}, "status": "pass",
    }

def negative_controls(root):
    mutations = [
        ("wrong_material", "layout.usda", "rel material:binding = </Scene/Looks/material_mat_steel>",
         "rel material:binding = </Scene/Looks/material_mat_oak>"),
        ("changed_child_position", "layout.usda", "(-300, 25, 100)", "(-280, 25, 100)"),
        ("srgb_read_as_data", "looks.usda", "(0.2158605, 0.2158605, 0.2158605)",
         "(0.5019608, 0.5019608, 0.5019608)"),
        ("missing_look_layer", "scene.usda", "        @./looks.usda@", ""),
    ]
    rejected = []
    with TemporaryDirectory() as directory:
        for name, filename, before, after in mutations:
            altered = Path(directory) / name
            shutil.copytree(root, altered)
            path = altered / "previs" / filename
            content = path.read_text()
            assert before in content, name
            path.write_text(content.replace(before, after))
            try:
                validate(altered)
            except AssertionError:
                rejected.append(name)
            else:
                raise AssertionError(f"Readback accepted mutation: {name}")
    return rejected


if __name__ == "__main__":
    package = Path(sys.argv[1]).resolve()
    result = validate(package)
    if "--self-test" in sys.argv[2:]:
        result["negativeControls"] = negative_controls(package)
    print(json.dumps(result, indent=2))
