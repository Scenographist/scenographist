"""Write and independently reopen the synthetic nested USDZ used by worker/test/portable-usdz.test.ts.

  python -I scripts/receiving/check_usdz.py write OUT.usdz   # base64 of this is tests/fixtures/exports/nested-usdz.ts
  python -I scripts/receiving/check_usdz.py read RELOCATED.usdz

OpenUSD does both jobs. `read` prints what it composed from the package alone.
"""
import json, struct, sys, tempfile, zlib
from pathlib import Path
from pxr import Ar, Sdf, Usd, UsdGeom, UsdShade, UsdUtils

def png(rgb):
    chunk = lambda tag, data: struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">2I5B", 1, 1, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(b"\0" + bytes(rgb))) + chunk(b"IEND", b"")

def write(target):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        for side, rgb in (("a", (200, 40, 40)), ("b", (40, 40, 200))):
            (root / side).mkdir()
            (root / side / "albedo.png").write_bytes(png(rgb))
        look = Usd.Stage.CreateNew(str(root / "look.usda"))
        for side in "ab":
            material = UsdShade.Material.Define(look, f"/Scene/{side}_look")
            surface = UsdShade.Shader.Define(look, f"/Scene/{side}_look/Preview")
            surface.CreateIdAttr("UsdPreviewSurface")
            texture = UsdShade.Shader.Define(look, f"/Scene/{side}_look/Texture")
            texture.CreateIdAttr("UsdUVTexture")
            texture.CreateInput("file", Sdf.ValueTypeNames.Asset).Set(f"./{side}/albedo.png")
            surface.CreateInput("diffuseColor", Sdf.ValueTypeNames.Color3f).ConnectToSource(
                texture.CreateOutput("rgb", Sdf.ValueTypeNames.Float3))
            material.CreateSurfaceOutput().ConnectToSource(surface.ConnectableAPI(), "surface")
        look.GetRootLayer().Save()
        stage = Usd.Stage.CreateNew(str(root / "scene.usda"))
        stage.GetRootLayer().subLayerPaths.append("./look.usda")
        UsdGeom.SetStageMetersPerUnit(stage, 1)
        UsdGeom.SetStageUpAxis(stage, "Y")
        stage.SetDefaultPrim(UsdGeom.Xform.Define(stage, "/Scene").GetPrim())
        for side in "ab":
            cube = UsdGeom.Cube.Define(stage, f"/Scene/{side}")
            UsdShade.MaterialBindingAPI.Apply(cube.GetPrim()).Bind(UsdShade.Material(stage.GetPrimAtPath(f"/Scene/{side}_look")))
        stage.GetRootLayer().Save()
        assert UsdUtils.CreateNewUsdzPackage(Sdf.AssetPath(str(root / "scene.usda")), str(target))

def read(path):
    stage = Usd.Stage.Open(str(path))
    textures = {}
    for side in "ab":
        prim = stage.GetPrimAtPath(f"/Scene/{side}")
        bound = UsdShade.MaterialBindingAPI(prim).ComputeBoundMaterial()[0].GetPrim()
        resolved = stage.GetPrimAtPath(f"{bound.GetPath()}/Texture").GetAttribute("inputs:file").Get().resolvedPath
        assert resolved.startswith(str(path) + "["), resolved
        data = bytes(Ar.GetResolver().OpenAsset(Ar.ResolvedPath(resolved)).GetBuffer())
        textures[side] = {"path": resolved[len(str(path)):], "crc32": f"{zlib.crc32(data):08x}"}
    assert textures["a"]["crc32"] != textures["b"]["crc32"]
    print(json.dumps({"openusd": ".".join(map(str, Usd.GetVersion())), "layers": sorted(
        layer.identifier.removeprefix(str(path)) for layer in stage.GetUsedLayers() if not layer.anonymous), "textures": textures}, indent=2))

if __name__ == "__main__":
    {"write": write, "read": read}[sys.argv[1]](Path(sys.argv[2]).resolve())
