"""Search rendered copy with independent MuPDF and check trim/bleed and visible ink."""
import hashlib
import json
import math
import sys
from pathlib import Path

import pymupdf


def mm(value):
    return value * 25.4 / 72


def check(path):
    with pymupdf.open(path) as document:
        assert len(document) == 1
        page = document[0]
        boxes = {"media_mm": [mm(page.mediabox.width), mm(page.mediabox.height)],
                 "trim_mm": [mm(page.trimbox.width), mm(page.trimbox.height)],
                 "bleed_mm": [mm(page.bleedbox.width), mm(page.bleedbox.height)]}
        for name, expected in (("media_mm", [2010, 1010]), ("trim_mm", [2000, 1000]), ("bleed_mm", [2010, 1010])):
            assert all(math.isclose(a, b, abs_tol=1e-4) for a, b in zip(boxes[name], expected)), (name, boxes[name])
        found = {}
        for text in ("Ağ-04", "Aş-04", "مخطط المسرح", "舞台断面図"):
            hits = page.search_for(text)
            assert hits, f"Could not find literal text {text!r}"
            bounds = pymupdf.Rect(hits[0])
            for rect in hits[1:]:
                bounds |= rect
            assert bounds in page.trimbox and not bounds.is_empty
            clip = page.get_pixmap(clip=bounds, matrix=pymupdf.Matrix(2, 2), colorspace=pymupdf.csGRAY)
            assert any(p < 160 for p in clip.samples), f"No visible ink around {text!r}"
            assert text in page.get_text(), f"Logical copy did not contain {text!r}"
            found[text] = {"searchRegions": len(hits), "bounds_pt": list(bounds), "visibleInk": True}
        return {"reader": f"MuPDF {pymupdf.VersionBind}", "labels": found, "boxes": boxes,
                "pdfSha256": hashlib.sha256(path.read_bytes()).hexdigest()}


if __name__ == "__main__":
    released = Path(sys.argv[1])
    receipt = check(released)
    if len(sys.argv) > 2:
        reprint = Path(sys.argv[2])
        assert receipt["pdfSha256"] == hashlib.sha256(reprint.read_bytes()).hexdigest(), "Reprint changed bytes"
        receipt["reprintPreservedBytes"] = True
    print(json.dumps(receipt, ensure_ascii=False, indent=2))
