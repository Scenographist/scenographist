"""Regenerate our original MIT test asset with OpenUSD, never a provider export."""
from pathlib import Path
import tempfile
from pxr import Usd, UsdGeom, UsdShade, UsdUtils, Sdf, Gf

target = Path(__file__).resolve().parents[2] / "tests/fixtures/exports/copied-source.usdz"
target.parent.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory() as tmp:
    layer = Path(tmp) / "reference.usda"
    stage = Usd.Stage.CreateNew(str(layer))
    UsdGeom.SetStageMetersPerUnit(stage, 1)
    UsdGeom.SetStageUpAxis(stage, "Y")
    root = UsdGeom.Xform.Define(stage, "/Reference")
    stage.SetDefaultPrim(root.GetPrim())
    cube = UsdGeom.Cube.Define(stage, "/Reference/Box")
    cube.CreateSizeAttr(1)
    cube.AddScaleOp().Set(Gf.Vec3f(2, 1, 3))
    material = UsdShade.Material.Define(stage, "/Reference/Material")
    shader = UsdShade.Shader.Define(stage, "/Reference/Material/Preview")
    shader.CreateIdAttr("UsdPreviewSurface")
    shader.CreateInput("diffuseColor", Sdf.ValueTypeNames.Color3f).Set(Gf.Vec3f(.2, .4, .6))
    material.CreateSurfaceOutput().ConnectToSource(shader.ConnectableAPI(), "surface")
    UsdShade.MaterialBindingAPI.Apply(cube.GetPrim()).Bind(material)
    stage.GetRootLayer().Save()
    assert UsdUtils.CreateNewUsdzPackage(Sdf.AssetPath(str(layer)), str(target))
print(target)
