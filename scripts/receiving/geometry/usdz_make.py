"""A small two-layer USDZ written by OpenUSD, for tamper.ts. Usage: usdz_make.py DIR"""
import os, sys
from pxr import Sdf, Usd, UsdGeom, UsdUtils
os.chdir(sys.argv[1])
part = Usd.Stage.CreateNew("part.usda"); UsdGeom.Cube.Define(part, "/P"); part.SetDefaultPrim(part.GetPrimAtPath("/P")); part.Save()
root = Usd.Stage.CreateNew("root.usda"); UsdGeom.SetStageMetersPerUnit(root, 1); prim = UsdGeom.Xform.Define(root, "/R").GetPrim()
prim.GetReferences().AddReference("./part.usda"); root.SetDefaultPrim(prim); root.Save()
sys.exit(not UsdUtils.CreateNewUsdzPackage(Sdf.AssetPath("root.usda"), "package.usdz"))
