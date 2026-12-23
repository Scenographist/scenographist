"""Audit pinned public source signatures using AST; never imports model code."""

import argparse
import ast
import json
from pathlib import Path
import subprocess


def function(root, filename, name):
    tree = ast.parse((root / filename).read_text())
    return next(
        n
        for n in ast.walk(tree)
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name == name
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--sam3", type=Path, required=True)
    p.add_argument("--sam3d", type=Path, required=True)
    a = p.parse_args()
    pins = json.loads(Path(__file__).with_name("pins.json").read_text())
    for name in ["sam3", "sam3d"]:
        actual = subprocess.check_output(
            ["git", "-C", str(getattr(a, name)), "rev-parse", "HEAD"], text=True
        ).strip()
        if actual != pins[name]["commit"]:
            raise SystemExit("Upstream source revision mismatch")
    expected = [
        (
            a.sam3,
            "sam3/model_builder.py",
            "build_sam3_image_model",
            {"checkpoint_path", "load_from_HF", "device", "eval_mode"},
        ),
        (a.sam3, "sam3/model/sam3_image_processor.py", "set_image", {"image"}),
        (a.sam3, "sam3/model/sam3_image_processor.py", "reset_all_prompts", {"state"}),
        (a.sam3, "sam3/model/sam3_image_processor.py", "set_text_prompt", {"state", "prompt"}),
        (a.sam3d, "notebook/inference.py", "__call__", {"image", "mask", "seed"}),
        (
            a.sam3d,
            "sam3d_objects/model/backbone/tdfy_dit/representations/gaussian/gaussian_model.py",
            "save_ply",
            {"path"},
        ),
    ]
    for root, file, name, required in expected:
        args = {arg.arg for arg in function(root, file, name).args.args}
        if not required.issubset(args):
            raise SystemExit("Upstream inference interface changed")
    print(
        json.dumps(
            {
                "source_interfaces": "verified",
                "sam3": pins["sam3"]["commit"],
                "sam3d": pins["sam3d"]["commit"],
                "gpu_inference": "not run",
            },
            sort_keys=True,
        )
    )
