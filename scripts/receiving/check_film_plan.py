"""Check camera prims in OpenUSD and the dashed focus line in the exported PDF."""
import json
import math
import sys
from pathlib import Path

from pxr import Usd, UsdGeom
from pypdf import PdfReader
from pypdf.generic import ContentStream

folder = Path(sys.argv[1])
stage = Usd.Stage.Open(str(folder / "cameras.usda"))
cams = [p for p in stage.Traverse() if p.IsA(UsdGeom.Camera)]
assert [p.GetName() for p in cams] == ["Cam", "Cam_3", "Cam_2"]
assert [p.GetAttribute("scenographist:id").Get() for p in cams] == ["cam-0", "cam-1", "cam-2"]
assert [p.GetAttribute("scenographist:name").Get() for p in cams] == ["Cam", "Cam", "Cam_2"]
pdf = PdfReader(folder / "plan.pdf")
focus = []
dashed = False
start = None
for args, operator in ContentStream(pdf.pages[0]["/Contents"], pdf).operations:
    if operator == b"d":
        dashed = len(args[0]) == 2 and all(math.isclose(mm * 72 / 25.4, float(n), abs_tol=1e-6) for mm, n in zip([1.5, 1.0], args[0]))
    if operator == b"m":
        start = tuple(float(v) for v in args)
    if operator == b"l" and dashed and start is not None:
        focus.append(math.dist(start, tuple(float(v) for v in args)) * 25.4 / 72)
assert len(focus) == 3
assert all(math.isclose(s, 10, abs_tol=0.0001) for s in focus), focus
print(json.dumps({"usd": ".".join(map(str, Usd.GetVersion())), "cameras": [p.GetName() for p in cams],
                  "focus_on_paper_mm": focus, "expected_mm": 10}, indent=2))
