"""Show the masters of a display proof (#568) through OpenColorIO, and compare with what the proof shows.

Reads the masters with OpenEXR and applies the exposure and the sRGB display of a
published OCIO configuration. Nothing here comes from the renderer's own code.

    python -I scripts/receiving/check_display_proof.py FOLDER [--self-test]

Tested with opencolorio 2.6.0 and OpenEXR 3.5.5 from PyPI.
"""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import OpenEXR
import PyOpenColorIO as ocio

CONFIG = "cg-config-v2.1.0_aces-v1.3_ocio-v2.3"
WORKING, DISPLAY, VIEW = "Linear Rec.709 (sRGB)", "sRGB - Display", "Un-tone-mapped"
TEXTURE, DATA = "sRGB - Texture", "Raw"


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def read_master(path):
    with OpenEXR.File(str(path)) as file:
        pixels = file.channels()["RGB"].pixels
    assert pixels.dtype == np.float16, "a master is a 16-bit float image"
    return pixels.astype(np.float32)


def apply(processor, pixels):
    out = np.ascontiguousarray(pixels, dtype=np.float32).copy()
    # The default processor trades accuracy for speed: it gives 0.215856 for the code 128 below. This one does not.
    processor.getOptimizedCPUProcessor(ocio.OPTIMIZATION_LOSSLESS).applyRGB(out)
    return out


def show(config, linear, stops, view=VIEW, display=DISPLAY):
    """8-bit codes through OCIO. The clamp to what a screen can show comes last, as in any 8-bit output."""
    group = ocio.GroupTransform()
    group.appendTransform(ocio.ExposureContrastTransform(exposure=stops, style=ocio.EXPOSURE_CONTRAST_LINEAR))
    group.appendTransform(ocio.DisplayViewTransform(src=WORKING, display=display, view=view))
    encoded = apply(config.getProcessor(group), linear)
    return np.rint(np.clip(encoded, 0, 1) * 255).astype(np.uint8)


def difference(expected, shown):
    gap = np.abs(expected.astype(int) - shown.astype(int))
    return {"values": int(gap.size), "largestCodeDifference": int(gap.max()), "valuesOneCodeApart": int((gap == 1).sum()), "valuesFurtherApart": int((gap > 1).sum())}


def main(folder, self_test):
    config = ocio.Config.CreateFromBuiltinConfig(CONFIG)
    case = json.loads((folder / "case.json").read_text())
    result = {
        "reader": "OpenColorIO", "version": ocio.__version__, "masterReader": f"OpenEXR {OpenEXR.__version__}",
        "configuration": {"name": CONFIG, "sha256": sha256(config.serialize().encode()), "working": WORKING, "display": DISPLAY, "view": VIEW},
        "rendererColorConfigSha256": case["colorConfigSha256"], "tolerance": "one 8-bit code", "proofs": [],
    }
    masters = {}
    for stops in case["stops"]:
        proof = json.loads((folder / f"proof{stops}.json").read_text())
        assert proof["transform"]["exposureStops"] == stops
        frames = []
        for frame in proof["frames"]:
            index = frame["index"]
            path, shown = folder / f"master-{index}.exr", (folder / f"shown{stops}-{index}.rgb").read_bytes()
            assert sha256(path.read_bytes()) == frame["masterSha256"], f"master {index} is not the proof's"
            assert sha256(shown) == frame["displaySha256"], f"frame {index} is not the picture the proof names"
            linear = masters.setdefault(index, read_master(path))
            gap = difference(show(config, linear, stops), np.frombuffer(shown, np.uint8).reshape(linear.shape))
            assert gap["largestCodeDifference"] <= 1, f"frame {index} at {stops} stops: {gap}"
            frames.append({"index": index, "masterSha256": frame["masterSha256"], "displaySha256": frame["displaySha256"], **gap})
        result["proofs"].append({"exposureStops": stops, "transformSha256": proof["transformDigest"], "frames": frames})

    # Acceptance: code 128 is 0.501961 as data, such as a normal or roughness map, and 0.215861 as a colour.
    code = np.full((1, 1, 3), 128 / 255, np.float32)
    data = float(apply(config.getProcessor(DATA, WORKING), code)[0, 0, 0])
    colour = float(apply(config.getProcessor(TEXTURE, WORKING), code)[0, 0, 0])
    assert abs(data - 0.501961) < 1e-6 and abs(colour - 0.215861) < 1e-6, (data, colour)
    result["code128"] = {"asData": round(data, 7), "asColour": round(colour, 7)}

    if self_test:
        # Each of these is a mistake the comparison has to notice.
        linear, stops = masters[0], case["stops"][0]
        shown = np.frombuffer((folder / f"shown{stops}-0.rgb").read_bytes(), np.uint8).reshape(linear.shape)
        wrong = {
            "exposure one third of a stop off": show(config, linear, stops + 1 / 3),
            "tone-mapped view": show(config, linear, stops, view="ACES 1.0 - SDR Video"),
            "another display curve": show(config, linear, stops, display="Rec.1886 Rec.709 - Display"),
            "display curve applied twice": show(config, show(config, linear, stops) / np.float32(255), 0),
            "no display curve": np.rint(np.clip(linear, 0, 1) * 255).astype(np.uint8),
            "red and blue swapped": show(config, linear[..., ::-1], stops),
        }
        for name, codes in wrong.items():
            assert difference(codes, shown)["largestCodeDifference"] > 1, f"not noticed: {name}"
        result["negativeControls"] = list(wrong)
    result["notShown"] = "A calibrated screen, a viewing room and measured light. This compares numbers."
    result["status"] = "pass"
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), "--self-test" in sys.argv[2:])
